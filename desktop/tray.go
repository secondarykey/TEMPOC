package main

import (
	_ "embed"
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// TrayLabels carries the tray menu's localized labels. Go resolves no locale
// (see the native-title note in the tempoc-i18n skill), so the main window's frontend
// emits these on tempoc:tray-labels whenever its UI language changes.
type TrayLabels struct {
	ShowHide string `json:"showHide"`
	Refresh  string `json:"refresh"`
	Settings string `json:"settings"`
	Quit     string `json:"quit"`
}

// appIconPNG is the tray icon on macOS and Linux. Windows leaves the icon
// unset so Wails takes the exe's own icon resource, which carries a proper
// small size instead of a scaled-down PNG.
//
//go:embed build/appicon.png
var appIconPNG []byte

// trayActions are what the tray icon and its menu do. They are the same
// actions as the main window's title bar buttons; main.go passes them in.
type trayActions struct {
	show     func() // left click / double click: bring the main window back
	toggle   func() // Show/Hide menu item
	refresh  func()
	settings func()
	quit     func()
}

// appTray is the system tray icon. It is the way back to the main window
// when that lives in the tray (settings.HideFromTaskbar: minimise and ✕ hide
// it), and offers the title bar's refresh, settings and quit without
// reaching the window.
type appTray struct {
	tray                              *application.SystemTray
	showHide, refresh, settings, quit *application.MenuItem
}

func newAppTray(app *application.App, act trayActions) *appTray {
	menu := application.NewMenu()
	t := &appTray{tray: app.SystemTray.New()}
	// English until the frontend reports its language (setLabels).
	t.showHide = menu.Add("Show/Hide").OnClick(func(*application.Context) { act.toggle() })
	menu.AddSeparator()
	t.refresh = menu.Add("Refresh").OnClick(func(*application.Context) { act.refresh() })
	t.settings = menu.Add("Settings").OnClick(func(*application.Context) { act.settings() })
	menu.AddSeparator()
	t.quit = menu.Add("Quit").OnClick(func(*application.Context) { act.quit() })

	t.tray.SetTooltip("TEMPOC")
	if runtime.GOOS != "windows" {
		t.tray.SetIcon(appIconPNG)
	}
	t.tray.SetMenu(menu)
	t.tray.OnClick(act.show)
	t.tray.OnDoubleClick(act.show)
	return t
}

// setLabels applies the frontend's localized labels. Empty values (a frontend
// that sent nothing for a key) leave the current label in place.
func (t *appTray) setLabels(l TrayLabels) {
	application.InvokeSync(func() {
		for _, p := range []struct {
			item  *application.MenuItem
			label string
		}{{t.showHide, l.ShowHide}, {t.refresh, l.Refresh}, {t.settings, l.Settings}, {t.quit, l.Quit}} {
			if p.label != "" {
				p.item.SetLabel(p.label)
			}
		}
	})
}
