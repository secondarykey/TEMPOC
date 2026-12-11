//go:build windows

package main

import (
	"log/slog"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
)

// resyncWebviewBounds re-applies the window's real client size to its WebView.
//
// Wails sizes the WebView from the size carried by each WM_SIZE. The main
// window has been seen (under `wails3 dev`, with hideFromTaskbar on) to end
// up with a zero-size WebView inside a normal-size window: the page keeps
// running and rendering its DOM, but nothing reaches the screen, and only the
// bare window frame shows (for a tool window: an empty box with a lone ×).
// Nothing resizes it again on its own, and reloading doesn't help. A WM_SIZE
// with the actual client size restores it.
//
// The page cannot see the collapse in its own size (innerWidth/innerHeight
// keep their last values), but Chromium does mark it hidden, so the frontend
// asks for this on every switch to document.visibilityState "hidden"
// (tempoc:resync-webview). The page is also hidden for ordinary reasons: the
// window was hidden or minimised (left alone here), or it is fully covered by
// other windows, where re-applying the size it already has changes nothing.
//
// Posted rather than sent, so Wails handles it on its own message loop.
func resyncWebviewBounds(win *application.WebviewWindow) {
	p := win.NativeWindow()
	if p == nil {
		return
	}
	hwnd := w32.HWND(uintptr(p))
	if !w32.IsWindowVisible(hwnd) || win.IsMinimised() {
		return
	}
	rc := w32.GetClientRect(hwnd)
	if rc == nil {
		return
	}
	width, height := rc.Right-rc.Left, rc.Bottom-rc.Top
	if width <= 0 || height <= 0 {
		return
	}
	slog.Info("page hidden while the window is shown, re-applying window size to the webview", "width", width, "height", height)
	w32.PostMessage(hwnd, w32.WM_SIZE, w32.SIZE_RESTORED, uintptr(uint32(height)<<16|uint32(width)&0xFFFF))
}
