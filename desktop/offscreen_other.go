//go:build !windows

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// onDisplayChange and rescueOffscreen are Windows-only: they make up for
// Windows not moving a tool window off a lost display, and the main window is
// one only there. See offscreen_windows.go.
func onDisplayChange(func()) func(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool) {
	return nil
}

func rescueOffscreen(*application.WebviewWindow) {}
