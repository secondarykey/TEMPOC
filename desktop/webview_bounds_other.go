//go:build !windows

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// resyncWebviewBounds is a no-op off Windows: the zero-size WebView it repairs
// has only been seen with WebView2 (see webview_bounds_windows.go).
func resyncWebviewBounds(*application.WebviewWindow) {}
