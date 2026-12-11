//go:build !windows

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// setHiddenOnTaskbar is a no-op off Windows: Wails' HiddenOnTaskbar is a
// Windows-only option, and macOS's equivalent (hiding the Dock icon) applies
// to the whole app rather than one window. The settings window offers the
// option on Windows only (System.IsWindows()). See taskbar_windows.go.
func setHiddenOnTaskbar(*application.WebviewWindow, bool) {}
