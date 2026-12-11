// Package settings defines the TEMPOC configuration model shared between the
// Go backend and the frontend. It has no dependency on Wails so it can be
// unit tested and reused independently of the desktop application shell.
package settings

// Settings mirrors the configuration options exposed by the original TEMPOC
// Chrome extension (see src/options.js / src/content.js in the extension
// source), ported 1:1 so the desktop app supports the same knobs.
type Settings struct {
	ShowDay7          bool `json:"showDay7"`
	ShowHour5         bool `json:"showHour5"`
	Day7Danger        int  `json:"day7Danger"`
	Day7Warning       int  `json:"day7Warning"`
	Day7ColorEnabled  bool `json:"day7ColorEnabled"`
	Hour5Danger       int  `json:"hour5Danger"`
	Hour5Warning      int  `json:"hour5Warning"`
	Hour5ColorEnabled bool `json:"hour5ColorEnabled"`
	ShowRemainDay7    bool `json:"showRemainDay7"`
	ShowRemainHour5   bool `json:"showRemainHour5"`
	// weekly_scoped is an additional window that may or may not exist in the
	// API response. Its bar/settings only take effect when the data is present.
	ShowWeeklyScoped         bool `json:"showWeeklyScoped"`
	WeeklyScopedDanger       int  `json:"weeklyScopedDanger"`
	WeeklyScopedWarning      int  `json:"weeklyScopedWarning"`
	WeeklyScopedColorEnabled bool `json:"weeklyScopedColorEnabled"`
	ShowRemainWeeklyScoped   bool `json:"showRemainWeeklyScoped"`
	// WeeklyScopedLabel overrides the sub-bar's label. Empty means "use the
	// UI language's default label" (i18n.ts's weeklyScopedFallback), so the
	// label follows the selected language unless the user typed their own.
	WeeklyScopedLabel string `json:"weeklyScopedLabel"`
	// Usage credits (the API's extra_usage): pay-as-you-go spending against a
	// monthly limit. Off by default — most users never enable credits, and the
	// bar is about money rather than plan usage. Its bar/settings only take
	// effect when the data is present, like weekly_scoped above.
	ShowCredits bool `json:"showCredits"`
	// CreditsOnlyWhenNeeded holds the bar back until credits can actually be
	// spent — that is, until the 5-hour or 7-day limit has reached 100%, the
	// point from which Claude starts drawing on credits. Only meaningful
	// together with ShowCredits.
	CreditsOnlyWhenNeeded bool   `json:"creditsOnlyWhenNeeded"`
	CreditsDanger         int    `json:"creditsDanger"`
	CreditsWarning        int    `json:"creditsWarning"`
	CreditsColorEnabled   bool   `json:"creditsColorEnabled"`
	ShowRemainCredits     bool   `json:"showRemainCredits"`
	DecimalPlaces         int    `json:"decimalPlaces"`
	DurationStyle         string `json:"durationStyle"`
	PercentFormat         string `json:"percentFormat"`
	RefreshInterval       int    `json:"refreshInterval"`
	UtilizationWarning    int    `json:"utilizationWarning"`
	UtilizationDanger     int    `json:"utilizationDanger"`
	// Locale selects the UI language and the locale for date/time and duration
	// formatting. Values are Claude's official locale codes, which always carry
	// a region subtag ("en-US", "ja-JP"; the supported list lives in
	// frontend/src/i18n.ts and may later grow to the full official set). Empty
	// means "auto": the frontend resolves navigator.language to the nearest
	// supported code.
	Locale string `json:"locale"`
	// Transparent makes the window background fully see-through (default off).
	Transparent bool `json:"transparent"`
	// AlwaysOnTop keeps the main window above other windows (default off). The
	// title-bar pin toggles it; persisting it here restores the state on restart.
	AlwaysOnTop bool `json:"alwaysOnTop"`
	// HideFromTaskbar keeps the main window off the taskbar and Alt+Tab
	// (Windows only; default off). The tray icon is then the way back to it,
	// and the title bar's minimise hides the window instead of minimising.
	HideFromTaskbar bool `json:"hideFromTaskbar"`
	// SizeMode is a desktop-only display density: "normal" | "small" | "compact".
	// It scales bar/text/padding sizing and, in "compact", collapses each usage
	// window to a single line. Selected via the General section select.
	SizeMode string `json:"sizeMode"`
	// Theme selects the UI color theme: "system" | "light" | "dark".
	// "system" follows the OS light/dark preference (resolved in the frontend
	// via prefers-color-scheme, tracking OS changes live).
	Theme string `json:"theme"`
}

// Default returns the same default values as the Chrome extension
// (src/options.js `defaults` / src/content.js module-level vars), except
// RefreshInterval: the extension rides the visible usage page's own polling,
// but the desktop interceptor window is hidden, so claude.ai stops polling on
// its own and the app must re-fetch itself — auto-refresh defaults to on.
func Default() Settings {
	return Settings{
		ShowDay7:          true,
		ShowHour5:         true,
		Day7Danger:        10,
		Day7Warning:       0,
		Day7ColorEnabled:  true,
		Hour5Danger:       10,
		Hour5Warning:      0,
		Hour5ColorEnabled: true,
		ShowRemainDay7:    true,
		ShowRemainHour5:   false,

		ShowWeeklyScoped:         true,
		WeeklyScopedDanger:       10,
		WeeklyScopedWarning:      0,
		WeeklyScopedColorEnabled: true,
		ShowRemainWeeklyScoped:   true,
		WeeklyScopedLabel:        "",

		ShowCredits: false,
		// Off, so that turning the bar on shows it immediately rather than
		// leaving the user wondering why nothing appeared.
		CreditsOnlyWhenNeeded: false,
		CreditsDanger:         10,
		CreditsWarning:        0,
		CreditsColorEnabled:   true,
		ShowRemainCredits:     true,

		DecimalPlaces:      2,
		DurationStyle:      "short",
		PercentFormat:      "{}%",
		RefreshInterval:    5,
		UtilizationWarning: 98,
		UtilizationDanger:  100,
		SizeMode:           "normal",
		Theme:              "system",
	}
}
