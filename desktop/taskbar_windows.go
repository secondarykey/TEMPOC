//go:build windows

package main

import (
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
)

// setHiddenOnTaskbar switches a live window between a normal app window and a
// tool window, which Windows leaves off the taskbar and Alt+Tab.
//
// Wails exposes this only as a creation-time option (WindowsWindow.
// HiddenOnTaskbar, used for the startup state in main.go), so a change made
// in the settings window is applied here by rewriting the extended style the
// same way Wails sets it (WS_EX_TOOLWINDOW instead of WS_EX_APPWINDOW). The
// taskbar only re-reads the style when a window is shown, so a visible window
// is hidden and shown again around the change — without activating it, and
// keeping its topmost state.
func setHiddenOnTaskbar(win *application.WebviewWindow, hidden bool) {
	application.InvokeSync(func() {
		p := win.NativeWindow()
		if p == nil {
			return
		}
		hwnd := w32.HWND(uintptr(p))
		style := uint32(w32.GetWindowLong(hwnd, w32.GWL_EXSTYLE))
		next := style
		if hidden {
			next = next&^uint32(w32.WS_EX_APPWINDOW) | uint32(w32.WS_EX_TOOLWINDOW)
		} else {
			next = next&^uint32(w32.WS_EX_TOOLWINDOW) | uint32(w32.WS_EX_APPWINDOW)
		}
		if next == style {
			return
		}
		visible := w32.IsWindowVisible(hwnd)
		if visible {
			w32.ShowWindow(hwnd, w32.SW_HIDE)
		}
		w32.SetWindowLong(hwnd, w32.GWL_EXSTYLE, next)
		w32.SetWindowPos(hwnd, 0, 0, 0, 0, 0,
			w32.SWP_NOMOVE|w32.SWP_NOSIZE|w32.SWP_NOZORDER|w32.SWP_NOACTIVATE|w32.SWP_FRAMECHANGED)
		if visible {
			w32.ShowWindow(hwnd, w32.SW_SHOWNA)
		}
	})
}
