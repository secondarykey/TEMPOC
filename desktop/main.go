package main

import (
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"changeme/settings"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// appQuitting is set while the whole application is shutting down. The
// interceptor window's close hook consults it: normally it swallows a close
// (hiding the window instead of destroying it), but during shutdown it must let
// the real close through so the process can exit.
var appQuitting atomic.Bool

// Wails embeds the built frontend (frontend/dist) into the binary.
// See https://pkg.go.dev/embed for more information.

//go:embed all:frontend/dist
var assets embed.FS

// inject.js is registered as a document-created script on the Claude window. It
// monkeypatches window.fetch to intercept the usage API response and forwards
// the parsed values to Go via window.chrome.webview.postMessage.
//
//go:embed inject.js
var injectJS string

// version is the desktop app's version, and `version` the single source of
// truth for it. `go run ./_cmd/build.go versionup` writes that file and mirrors
// the value into build/config.yml and frontend/package.json; the exe metadata
// (ProductVersion etc.) comes from config.yml via `wails3 update build-assets`.
// The file must sit next to this main.go for go:embed to reach it.
//
//go:embed version
var version string

var (
	// Embedded with -ldflags -X by `_cmd/build.go ldflags` (build/<OS>/Taskfile.yml).
	// A release build leaves buildVersion and buildLabel empty.
	buildVersion string // the next version; empty means `version`
	buildLabel   string // appended after "+" (DEV / Local)
	buildCommit  string // the commit built from; only logged
)

// displayVersion is the version to show and log: 0.3.1+DEV (wails3 dev),
// 0.3.1+Local (build.go install) or 0.3.0 (a release).
func displayVersion() string {
	v := strings.TrimSpace(version)
	if buildVersion != "" {
		v = buildVersion
	}
	if buildLabel != "" {
		v += "+" + buildLabel
	}
	return v
}

// UsagePayload carries the seven_day / five_hour objects from claude.ai's usage
// API through to the frontend. Kept loose (json.RawMessage) as the frontend
// reads utilization / resets_at directly.
type UsagePayload struct {
	SevenDay     json.RawMessage `json:"seven_day"`
	FiveHour     json.RawMessage `json:"five_hour"`
	WeeklyScoped json.RawMessage `json:"weekly_scoped,omitempty"`
	// ExtraUsage is the "Usage credits" object (spend limit / amount spent).
	// Unlike the windows above it has no resets_at; see App.tsx's 'credits' kind.
	ExtraUsage json.RawMessage `json:"extra_usage,omitempty"`
}

// FetchErrorPayload reports that claude.ai could not be read (an HTTP error
// from the usage API, a non-JSON response, a network failure). Distinct from
// tempoc:auth-required, which means the session is gone and logging in fixes
// it: this one is Claude's problem, so the frontend keeps the last known
// figures and their timestamp on screen and just says the refresh failed.
// Msg is the technical reason (shown only as a tooltip; the visible text is
// localized in the frontend).
type FetchErrorPayload struct {
	Msg string `json:"msg"`
}

// clampToWorkArea moves (x, y) so a w×h window stays inside a screen work
// area. Right/bottom are clamped before left/top so that the top-left corner
// wins (stays reachable) when the window is larger than the area.
func clampToWorkArea(x, y, w, h int, area application.Rect) (int, int) {
	if x+w > area.X+area.Width {
		x = area.X + area.Width - w
	}
	if y+h > area.Y+area.Height {
		y = area.Y + area.Height - h
	}
	if x < area.X {
		x = area.X
	}
	if y < area.Y {
		y = area.Y
	}
	return x, y
}

// placeOnMainScreen positions win on the same screen as mainWin — offset a
// little from the main window and clamped to that screen's work area — so
// secondary windows open on the monitor the user is actually working on
// instead of wherever the OS defaults to. Callers invoke this only before a
// window's first Show(); after that the user's own placement is respected
// across hide/show cycles. Must run after app.Run() (ScreenNearestDipPoint
// returns nil earlier), which holds for all event-handler callers.
func placeOnMainScreen(mainWin, win *application.WebviewWindow) {
	mx, my := mainWin.Position()
	mw, mh := mainWin.Size()
	ww, wh := win.Size()
	x, y := mx+48, my+48
	if screen := application.ScreenNearestDipPoint(application.Point{X: mx + mw/2, Y: my + mh/2}); screen != nil {
		x, y = clampToWorkArea(x, y, ww, wh, screen.WorkArea)
	}
	win.SetPosition(x, y)
}

// claudeBootstrapHTML is the initial document for the Claude window. Booting in
// HTML mode is what makes Wails register injectJS as a document-created script;
// the page then redirects itself to the real usage URL.
const claudeBootstrapHTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Loading Claude…</title></head><body style="margin:0;background:#06070f"><script>location.replace("https://claude.ai/new#settings/usage");</script></body></html>`

// usageMessage is the shape of the JSON string posted from inject.js via
// window.chrome.webview.postMessage.
type usageMessage struct {
	Type         string          `json:"type"`
	Msg          string          `json:"msg"`
	SevenDay     json.RawMessage `json:"seven_day"`
	FiveHour     json.RawMessage `json:"five_hour"`
	WeeklyScoped json.RawMessage `json:"weekly_scoped"`
	ExtraUsage   json.RawMessage `json:"extra_usage"`
}

// claudeCtl controls the visibility of the interception window. It is hidden by
// default, shown when the user clicks the frontend's "Log in to Claude" button
// (offered after an auth-required notification), auto-hidden once usage data
// starts flowing, and can be pinned open by the user for debugging.
type claudeCtl struct {
	win    *application.WebviewWindow
	mu     sync.Mutex
	pinned bool // user explicitly opened it for debugging
}

// showForAuth reveals the window so the user can log in (triggered by the
// frontend's login button). Deliberately does not pin: once the login succeeds
// and usage data flows, autoHide tucks the window away again.
func (c *claudeCtl) showForAuth() { c.win.Show() }

// autoHide tucks the window away once usage data is flowing, unless the user
// has pinned it open for debugging.
func (c *claudeCtl) autoHide() {
	c.mu.Lock()
	pinned := c.pinned
	c.mu.Unlock()
	if !pinned {
		c.win.Hide()
	}
}

// hideOnClose is the close-button handler. Destroying the interceptor window
// would permanently stop usage interception — inject.js is installed only at
// window-creation time and cannot be re-injected into a fresh window (see the
// ExecJS caveat below). So instead of letting the X destroy it, we hide it (and
// drop the debug pin); the user can bring it back via the settings toggle.
func (c *claudeCtl) hideOnClose() {
	c.mu.Lock()
	c.pinned = false
	c.mu.Unlock()
	c.win.Hide()
}

// toggle flips visibility on user request (the debug button). Showing pins it
// open so incoming usage data won't auto-hide it out from under the user.
func (c *claudeCtl) toggle() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.win.IsVisible() {
		c.win.Hide()
		c.pinned = false
	} else {
		c.win.Show()
		c.pinned = true
	}
}

func init() {
	// Register the usage event so the frontend gets a typed JS/TS API for it.
	application.RegisterEvent[UsagePayload]("tempoc:usage")
	application.RegisterEvent[FetchErrorPayload]("tempoc:fetch-error")
	application.RegisterEvent[TrayLabels]("tempoc:tray-labels")
}

func main() {
	// All Go-side logging goes through this one slog logger, shared between
	// the app (slog.SetDefault) and Wails (Options.Logger below — left unset,
	// Wails logs where WE don't control: its own dev logger, or nowhere at
	// all in production builds). Without -log, output goes to stderr at
	// logLevel, which comes from the `production` build tag (dev.go /
	// production.go): Info in dev, Warn in release. `-log debug|info|warn`
	// redirects output to <YYYY-MM-DD>.log in the working directory at that
	// level instead — the only way to see logs from a release exe (windowsgui,
	// no console) and to see slog.Debug (the inject.js relay, Wails
	// per-request internals) without editing code.
	logFlag := flag.String("log", "", "write logs to <date>.log in the working directory at this level: debug, info or warn")
	flag.Parse()

	level := slog.Leveler(logLevel)
	out := io.Writer(os.Stderr)
	if *logFlag != "" {
		switch strings.ToLower(*logFlag) {
		case "debug":
			level = slog.LevelDebug
		case "info":
			level = slog.LevelInfo
		case "warn":
			level = slog.LevelWarn
		default:
			fmt.Fprintf(os.Stderr, "tempoc: invalid -log level %q (want debug, info or warn)\n", *logFlag)
			os.Exit(2)
		}
		// Append so several runs on the same day share one file. Held open
		// for the process lifetime; the OS closes it on exit.
		name := time.Now().Format("2006-01-02") + ".log"
		if f, err := os.OpenFile(name, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644); err != nil {
			// Logging must not take the app down — fall back to stderr.
			fmt.Fprintf(os.Stderr, "tempoc: cannot open log file %s: %v\n", name, err)
		} else {
			out = f
		}
	}
	logger := slog.New(slog.NewTextHandler(out, &slog.HandlerOptions{
		Level: level,
	}))
	slog.SetDefault(logger)

	slog.Info("starting", "version", displayVersion(), "commit", buildCommit)

	// claude holds the interception window; wired up after the window exists.
	claude := &claudeCtl{}

	settingsRepo, err := settings.NewRepository()
	if err != nil {
		slog.Error("failed to init settings repository", "err", err)
		os.Exit(1)
	}
	settingsSvc := NewSettingsService(settingsRepo)

	// Loaded once at startup to configure inject.js's auto-refresh interval.
	// Changing refreshInterval in the Settings UI takes effect on next app
	// launch: the interceptor script (inject.js) is only pushed into the
	// Claude window once, at window-creation time below, and cannot be
	// re-injected live (see the ExecJS caveat in the claude.win comment).
	cfg, err := settingsRepo.Load()
	if err != nil {
		slog.Warn("failed to load settings, using defaults", "err", err)
		cfg = settings.Default()
	}
	// Saved native window geometry (separate file from user settings — see
	// settings.WindowState). Restored in two phases: the coordinates go into
	// the window options here, and are clamped to the actual screens once the
	// window is up (WindowRuntimeReady below).
	winState := settings.LoadWindowState()

	refreshMs := cfg.RefreshInterval * 60000
	// ReplaceAll, not Replace(n=1): the placeholder must be substituted wherever
	// it appears — a single-occurrence replace once hit a mention of the token
	// in an inject.js comment instead of the code, leaving the real assignment
	// as an undefined identifier and silently killing auto-refresh.
	resolvedInjectJS := strings.ReplaceAll(injectJS, "__TEMPOC_REFRESH_MS__", strconv.Itoa(refreshMs))

	// Assigned below, once the app exists; the display-change callback needs it.
	var mainWin *application.WebviewWindow

	var app *application.App
	app = application.New(application.Options{
		Name:        "TEMPOC",
		Description: "Claude usage monitor",
		Logger:      logger,
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
		Services: []application.Service{
			application.NewService(settingsSvc),
		},
		// A display was plugged in, removed or rearranged: don't leave the main
		// window stranded where a display used to be (see offscreen_windows.go).
		// A hidden one is left where it is until it is shown (showMain below),
		// so a display that comes back meanwhile finds it in place.
		Windows: application.WindowsOptions{
			WndProcInterceptor: onDisplayChange(func() {
				if mainWin.IsVisible() {
					rescueOffscreen(mainWin)
				}
			}),
		},
		// RawMessageHandler receives every window.chrome.webview.postMessage
		// call whose payload does not start with "wails:" — including messages
		// posted from the claude.ai page by inject.js.
		RawMessageHandler: func(window application.Window, message string, originInfo *application.OriginInfo) {
			if originInfo == nil {
				return
			}

			var msg usageMessage
			if err := json.Unmarshal([]byte(message), &msg); err != nil {
				slog.Warn("failed to parse raw message", "err", err)
				return
			}

			// location is accepted from ANY origin (unlike everything else):
			// during OAuth the interceptor window legitimately sits on e.g.
			// accounts.google.com, and the title should say so rather than
			// keep the last claude.ai URL. Spoofing is prevented by requiring
			// the reported URL to start with the message's actual WebView2
			// origin — a page can only put its own URL in the title.
			if msg.Type == "location" {
				if msg.Msg != "" && strings.HasPrefix(msg.Msg, originInfo.Origin) {
					claude.win.SetTitle(msg.Msg + " — TEMPOC interceptor")
				}
				return
			}

			// An unreachable claude.ai is exactly what fetch-error exists to
			// report, and a failed navigation leaves the WebView on its own
			// error page, whose origin can be empty/opaque rather than
			// claude.ai — so that case is let through as well (inject.js only
			// posts it from claude.ai or such an error page; see
			// postFetchError). It can't fabricate figures: the frontend shows
			// a banner and keeps the last data it already had.
			if !strings.Contains(originInfo.Origin, "claude.ai") &&
				!(msg.Type == "fetch-error" && (originInfo.Origin == "" || originInfo.Origin == "null")) {
				return
			}
			switch msg.Type {
			case "debug":
				slog.Debug(msg.Msg, "source", "inject.js")
			case "auth-required":
				// Claude redirected to its login page. Don't pop the window up
				// on our own — tell the frontend, which shows a "Log in to
				// Claude" button; clicking it emits tempoc:login (handled
				// below) to reveal the window.
				slog.Info("login required, notifying frontend")
				app.Event.Emit("tempoc:auth-required", nil)
			case "fetch-error":
				// Claude 側の障害。ログインし直しても直らないので傍受
				// ウィンドウは出さず、フロントにだけ伝える（フロントは
				// 直前の値と更新時刻を保ったままエラーと再実行ボタンを出す）。
				slog.Warn("usage fetch failed", "reason", msg.Msg, "origin", originInfo.Origin)
				app.Event.Emit("tempoc:fetch-error", FetchErrorPayload{Msg: msg.Msg})
			case "usage":
				slog.Info("received usage payload", "origin", originInfo.Origin)
				app.Event.Emit("tempoc:usage", UsagePayload{
					SevenDay:     msg.SevenDay,
					FiveHour:     msg.FiveHour,
					WeeklyScoped: msg.WeeklyScoped,
					ExtraUsage:   msg.ExtraUsage,
				})
				// Data is flowing, so we're authenticated — hide the window
				// (unless the user pinned it open for debugging).
				claude.autoHide()
			}
		},
	})

	// Phase 1 of the main-window position restore. InitialPosition's zero
	// value is WindowCentered, which silently ignores X/Y — WindowXY must be
	// explicit for saved coordinates to apply. Coordinates that ended up
	// off-screen (monitor unplugged since last run) are corrected in phase 2
	// (WindowRuntimeReady below), where screen information is available.
	mainInitialPos := application.WindowCentered
	if winState.MainX != settings.UnsetPos || winState.MainY != settings.UnsetPos {
		mainInitialPos = application.WindowXY
	}

	// Restore the saved width (height always tracks content). Implausible
	// values — below the window's MinWidth or beyond any reasonable monitor —
	// fall back to the default rather than being clamped; a screen-aware check
	// in phase 2 does the same for widths wider than the actual work area.
	const defaultMainWidth = 520
	mainWidth := winState.MainW
	if mainWidth < 360 || mainWidth > 4000 {
		mainWidth = defaultMainWidth
	}

	// Restore the saved height too. Not a user preference — the frontend
	// re-measures and re-sizes as soon as it mounts — but starting at roughly
	// the settled height is what makes phase 2's off-screen check meaningful:
	// judging a bottom-anchored window against the much taller placeholder
	// height would push it up the work area on every launch.
	const defaultMainHeight = 340
	mainHeight := winState.MainH
	if mainHeight < 90 || mainHeight > 4000 {
		mainHeight = defaultMainHeight
	}

	// Main UI window: the TEMPOC usage bars (served from frontend/dist).
	// Frameless — the title bar and window controls are drawn in React.
	mainWin = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:           "TEMPOC",
		Frameless:       true,
		X:               winState.MainX,
		Y:               winState.MainY,
		InitialPosition: mainInitialPos,
		Width:           mainWidth,
		Height:          mainHeight,
		MinWidth:        360,
		// Low enough that the window can shrink to fit a single compact-mode usage
		// row; the frontend measures its content and sizes the window to match
		// (clamped to MIN_WINDOW_H in App.tsx, which mirrors this value).
		MinHeight: 90,
		// Restore the persisted always-on-top state natively at creation. The
		// frontend also applies it (for the runtime pin toggle), but its very
		// early startup call proved unreliable — the pin icon showed "on" while
		// the window wasn't actually topmost — so the native option is the
		// authoritative restore path.
		AlwaysOnTop: cfg.AlwaysOnTop,
		// Fully transparent window: the webview's clear areas are see-through to
		// whatever is behind the window. The on/off toggle is done in the
		// frontend by painting (or clearing) an opaque page background — the
		// native window stays transparent-capable at all times (see style.css
		// html.is-transparent and settings.transparent).
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGBA(6, 7, 15, 0),
		URL:              "/",
		// Startup state of "hide from taskbar". Later changes from the
		// settings window are applied live by setHiddenOnTaskbar (see the
		// tempoc:settings-applied listener below).
		Windows: application.WindowsWindow{
			HiddenOnTaskbar: cfg.HideFromTaskbar,
		},
	})

	// Second window: claude.ai's usage page, loaded hidden in the background
	// to intercept the usage API.
	//
	// injectJS is installed via WebView2's AddScriptToExecuteOnDocumentCreated,
	// which Wails only wires up (chromium.Init) when a window is created in HTML
	// mode. We therefore boot the window with a tiny HTML page that immediately
	// redirects to claude.ai. The registered script then runs at document-start
	// on EVERY subsequent document (persisting across cross-origin navigation and
	// SPA reloads), so window.fetch is monkeypatched before Claude's own scripts.
	//
	// (ExecJS after navigation does NOT work here: it is gated on
	// window.runtimeLoaded, which only becomes true when the @wailsio/runtime
	// handshake fires — that never happens on a third-party page like claude.ai,
	// so every ExecJS call would be queued forever and never execute.)
	//
	// Hidden by default: it only exists to intercept the usage API. When a
	// login is required it is shown via the frontend's "Log in to Claude"
	// button (tempoc:login), and it can be toggled for debugging.
	claude.win = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:           "Claude (TEMPOC interceptor)",
		Width:           900,
		Height:          700,
		Hidden:          true,
		HTML:            claudeBootstrapHTML,
		JS:              resolvedInjectJS,
		DevToolsEnabled: true,
	})

	// Third window: the settings screen, split out of the main window so
	// editing settings doesn't resize/reflow the usage view behind it. Like
	// the interceptor window, it's a separate JS context — the frontend can't
	// share React state with the main window, so it edits a local draft and
	// only calls SettingsService.Set (and notifies the main window) when the
	// user clicks Apply. Hidden at startup (nobody needs it until the gear is
	// clicked) and unpinned from any specific usage-data state, unlike
	// claude.win's auto-show-on-auth-required behaviour.
	settingsWin := app.Window.NewWithOptions(application.WebviewWindowOptions{
		// Pre-mount fallback only: SettingsWindow.tsx sets the native title
		// itself via Window.SetTitle() from the localized messages, so the
		// taskbar/Alt-Tab title follows the UI language without Go resolving a
		// locale. This English value shows only until React mounts.
		Title:     "TEMPOC Settings",
		Frameless: true,
		Width:     520,
		Height:    800, // same fixed height the old in-window settings view used
		MinWidth:  420,
		MinHeight: 400,
		Hidden:    true,
		// Deliberately opaque (unlike mainWin's transparent background): the
		// transparency toggle only ever applies to the usage view, and an
		// unconditionally solid background avoids a white flash while the
		// webview paints its first frame.
		BackgroundColour: application.NewRGBA(6, 7, 15, 255),
		URL:              "/?window=settings",
	})

	// Phase 2 of the main-window position restore: once this window's runtime
	// is up (screen information is unavailable before app.Run(), and
	// ApplicationStarted doesn't guarantee this window's readiness), clamp the
	// saved position into the nearest screen's work area so a monitor removed
	// since the last run can't strand the window off-screen.
	mainWin.OnWindowEvent(events.Common.WindowRuntimeReady, func(*application.WindowEvent) {
		w, h := mainWin.Size()
		x, y := mainWin.Position()
		screen := application.ScreenNearestDipPoint(application.Point{X: x + w/2, Y: y + h/2})
		if screen == nil {
			return
		}
		// A restored width wider than the actual work area falls back to the
		// default (same policy as the pre-Run sanity check above) instead of
		// being clamped to the edge.
		if w > screen.WorkArea.Width {
			w = defaultMainWidth
			mainWin.SetSize(w, h)
		}
		// Same policy for a restored height taller than the work area.
		if h > screen.WorkArea.Height {
			h = defaultMainHeight
			mainWin.SetSize(w, h)
		}
		if winState.MainX == settings.UnsetPos && winState.MainY == settings.UnsetPos {
			return
		}
		if cx, cy := clampToWorkArea(winState.MainX, winState.MainY, w, h, screen.WorkArea); cx != winState.MainX || cy != winState.MainY {
			mainWin.SetPosition(cx, cy)
		}
	})

	// Save the main window position and width exactly once per run, for
	// restore on next launch. A minimized window reports around -32000; don't
	// persist that.
	var savePosOnce sync.Once
	saveMainPos := func() {
		x, y := mainWin.Position()
		if x <= -30000 || y <= -30000 {
			return
		}
		w, h := mainWin.Size()
		if err := settings.SaveWindowState(settings.WindowState{MainX: x, MainY: y, MainW: w, MainH: h}); err != nil {
			slog.Error("failed to save window state", "err", err)
		}
	}

	// Quit from the titlebar ✕: the frontend emits this instead of calling
	// Window.Close() so the position can be captured while the window is still
	// fully alive — during WindowClosing a frameless window may already report
	// bogus coordinates.
	// The tray menu's Quit takes the same path.
	quitApp := func() {
		savePosOnce.Do(saveMainPos)
		appQuitting.Store(true)
		app.Quit()
	}
	app.Event.On("tempoc:quit", func(*application.CustomEvent) { quitApp() })

	// Closing the main window quits the whole app. Without this, the hidden
	// interceptor window would remain the only registered window, so the process
	// would keep running with no visible UI and never post its quit message.
	// Setting appQuitting first lets the interceptor's close hook (below) allow
	// its real close during the ensuing shutdown.
	// The position save here is best effort, for close paths that bypass
	// tempoc:quit (Alt+F4, OS shutdown) — see the frameless caveat above.
	mainWin.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		savePosOnce.Do(saveMainPos)
		appQuitting.Store(true)
		app.Quit()
	})

	// Intercept the interceptor window's close: hide it instead of destroying
	// it, so usage interception keeps working (unless the app is shutting down).
	// Registered as a hook (hooks run before listeners) so cancelling here
	// pre-empts Wails' default listener that would otherwise destroy the window.
	claude.win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if appQuitting.Load() {
			return
		}
		e.Cancel()
		claude.hideOnClose()
	})

	// Same hide-on-close treatment for the settings window: it has no
	// re-injection constraint like claude.win, but destroying it would still
	// tear down its React state (the in-progress draft) for no benefit —
	// hiding keeps a Show() cheap and lets the eventual reload-on-open handler
	// (tempoc:open-settings, front end) reset the draft instead.
	settingsWin.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if appQuitting.Load() {
			return
		}
		e.Cancel()
		settingsWin.Hide()
	})

	// Login request: the main UI's "Log in to Claude" button emits this after
	// an auth-required notification. Show the interceptor window (unpinned, so
	// the usual autoHide tucks it away again once the login completes and
	// usage data starts flowing). If the session died without a navigation
	// (external logout — auth-required came from a 401, not from landing on
	// /login), the window may still render a stale SPA page; reload it to the
	// usage URL so claude.ai bounces to its login page. The document-created
	// script survives the navigation, so interception keeps working.
	// Secondary windows open on the main window's monitor the first time they
	// are shown; afterwards the user's own placement survives hide/show.
	var placeClaudeOnce, placeSettingsOnce sync.Once

	app.Event.On("tempoc:login", func(*application.CustomEvent) {
		placeClaudeOnce.Do(func() { placeOnMainScreen(mainWin, claude.win) })
		claude.showForAuth()
		claude.win.ExecJS(`if (!/^\/login\b/.test(location.pathname)) { location.replace("https://claude.ai/new#settings/usage"); }`)
	})

	// Manual refresh: the main UI's refresh button emits this. Drive the
	// interceptor page to click claude.ai's own usage refresh button, which
	// re-requests the usage API; our patched fetch intercepts the fresh
	// response and pushes it back to the UI. Relies on inject.js having enabled
	// ExecJS via the faked wails:runtime:ready handshake.
	// The tray menu's Refresh takes the same path.
	refreshUsage := func() {
		claude.win.ExecJS("window.__tempocClickRefresh && window.__tempocClickRefresh();")
	}
	app.Event.On("tempoc:refresh", func(*application.CustomEvent) { refreshUsage() })

	// Debug toggle: the main UI emits this to show/hide the Claude window.
	app.Event.On("tempoc:toggle-claude", func(*application.CustomEvent) {
		if !claude.win.IsVisible() {
			placeClaudeOnce.Do(func() { placeOnMainScreen(mainWin, claude.win) })
		}
		claude.toggle()
	})

	// Open the settings window: the main UI's gear button emits this.
	// SetAlwaysOnTop is re-applied here (rather than relying on whatever it
	// was set to at window creation) so the settings window keeps up with the
	// main window's pin state — otherwise, if the user pins the main window
	// after startup, the settings window would still be a normal window and
	// could end up hidden behind the now-topmost main window.
	app.Event.On("tempoc:open-settings", func(*application.CustomEvent) {
		if cfgNow, err := settingsRepo.Load(); err == nil {
			settingsWin.SetAlwaysOnTop(cfgNow.AlwaysOnTop)
		}
		placeSettingsOnce.Do(func() { placeOnMainScreen(mainWin, settingsWin) })
		settingsWin.Show().Focus()
	})

	// Apply "hide from taskbar" as soon as the settings window commits it.
	// This event comes from the settings window's Apply; the main window's
	// frontend reloads the other settings on it by itself.
	app.Event.On("tempoc:settings-applied", func(*application.CustomEvent) {
		if cfgNow, err := settingsRepo.Load(); err == nil {
			setHiddenOnTaskbar(mainWin, cfgNow.HideFromTaskbar)
		}
	})

	// The main window's page went hidden: its WebView may have collapsed to
	// zero size inside a normal-size window. See webview_bounds_windows.go.
	app.Event.On("tempoc:resync-webview", func(*application.CustomEvent) {
		resyncWebviewBounds(mainWin)
	})

	// Bring the main window back: it may be hidden (the title bar's minimise
	// hides it while it is kept off the taskbar) or minimised, or its display
	// may have gone away while it was hidden.
	showMain := func() {
		if mainWin.IsMinimised() {
			mainWin.UnMinimise()
		}
		rescueOffscreen(mainWin)
		mainWin.Show().Focus()
	}

	// Tray icon: left click brings the main window back; the menu offers the
	// title bar's refresh, settings and quit. The settings item goes through
	// tempoc:open-settings (not a direct Show) so that the settings window's
	// frontend reloads its draft, exactly as for the gear button.
	// Show/Hide: a window on screen is hidden (to the tray), anything else —
	// hidden or minimised — is brought back.
	toggleMain := func() {
		if mainWin.IsVisible() && !mainWin.IsMinimised() {
			mainWin.Hide()
			return
		}
		showMain()
	}

	tray := newAppTray(app, trayActions{
		show:     showMain,
		toggle:   toggleMain,
		refresh:  refreshUsage,
		settings: func() { app.Event.Emit("tempoc:open-settings", nil) },
		quit:     quitApp,
	})
	app.Event.On("tempoc:tray-labels", func(e *application.CustomEvent) {
		if l, ok := e.Data.(TrayLabels); ok {
			tray.setLabels(l)
		}
	})

	// Give the webview a place to keep cookies (Linux only — see
	// cookies_linux.go; a no-op on Windows and macOS, whose webviews persist
	// cookies themselves). Must happen before Run creates the native webviews.
	enableCookiePersistence()

	// Run the application. This blocks until the application has been exited.
	if err := app.Run(); err != nil {
		slog.Error("application exited with error", "err", err)
		os.Exit(1)
	}
}
