//go:build windows

package main

import (
	"log/slog"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
)

// displayChangeSettle is how long the displays must have been quiet before a
// change is acted on. One plug or unplug sends WM_DISPLAYCHANGE to every
// window, possibly several times, and Windows moves ordinary windows off the
// lost display by itself in the meantime.
const displayChangeSettle = 500 * time.Millisecond

// onDisplayChange returns a WndProcInterceptor that calls fn (on its own
// goroutine) once the display configuration has changed and settled. It only
// watches: every message is passed on to Wails.
func onDisplayChange(fn func()) func(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool) {
	// Only touched from the window procedure, i.e. the main thread.
	var settle *time.Timer
	return func(_ uintptr, msg uint32, _, _ uintptr) (uintptr, bool) {
		if msg == w32.WM_DISPLAYCHANGE {
			if settle == nil {
				settle = time.AfterFunc(displayChangeSettle, fn)
			} else {
				settle.Reset(displayChangeSettle)
			}
		}
		return 0, false
	}
}

// rescueOffscreen moves win into the nearest display's work area if it is on
// no display at all; a window that is even partly on one is left alone.
//
// Windows does this itself for ordinary windows when their display goes away,
// but the main window was seen to stay behind, unreachable, while it is a tool
// window (settings.HideFromTaskbar). A minimised window is skipped: it is
// parked off-screen on purpose.
//
// Works in physical pixels straight from Win32, so it does not depend on Wails
// having refreshed its own screen list yet.
func rescueOffscreen(win *application.WebviewWindow) {
	application.InvokeSync(func() {
		p := win.NativeWindow()
		if p == nil {
			return
		}
		hwnd := w32.HWND(uintptr(p))
		if uint32(w32.GetWindowLong(hwnd, w32.GWL_STYLE))&uint32(w32.WS_MINIMIZE) != 0 {
			return
		}
		if w32.MonitorFromWindow(hwnd, w32.MONITOR_DEFAULTTONULL) != 0 {
			return
		}
		var mi w32.MONITORINFO
		mi.CbSize = uint32(unsafe.Sizeof(mi))
		if !w32.GetMonitorInfo(w32.MonitorFromWindow(hwnd, w32.MONITOR_DEFAULTTONEAREST), &mi) {
			return
		}
		work := application.Rect{
			X:      int(mi.RcWork.Left),
			Y:      int(mi.RcWork.Top),
			Width:  int(mi.RcWork.Right - mi.RcWork.Left),
			Height: int(mi.RcWork.Bottom - mi.RcWork.Top),
		}
		// Twice at most: arriving on a display with another scale resizes the
		// window (WM_DPICHANGED), which can push it over the edge again.
		for range 2 {
			r := w32.GetWindowRect(hwnd)
			left, top := int(r.Left), int(r.Top)
			x, y := clampToWorkArea(left, top, int(r.Right-r.Left), int(r.Bottom-r.Top), work)
			if x == left && y == top {
				return
			}
			slog.Info("window was on no display, moving it back", "fromX", left, "fromY", top, "toX", x, "toY", y)
			w32.SetWindowPos(hwnd, 0, x, y, 0, 0, w32.SWP_NOSIZE|w32.SWP_NOZORDER|w32.SWP_NOACTIVATE)
		}
	})
}
