# Installing TEMPOC Desktop

TEMPOC Desktop is distributed as one zip per OS on the [Releases page](https://github.com/secondarykey/TEMPOC/releases) (tagged `desktop-v*`). There is no installer: unzip it and run it from where you put it. Each release's notes link here.

| OS | Archive | Run |
|---|---|---|
| Windows | `tempoc-desktop-<version>_windows_amd64.zip` | `tempoc.exe` |
| macOS (Apple Silicon) | `tempoc-desktop-<version>_darwin_arm64.zip` | `tempoc.app` |
| Linux (x86_64) | `tempoc-desktop-<version>_linux_amd64.zip` | `./tempoc` |

None of the builds carry a code-signing certificate from the OS vendor (a Windows code-signing certificate, or — unless the release notes say otherwise — an Apple Developer ID and notarization), so the OS may stop the first launch. Allow it once as below and it starts normally from then on.

On first launch you will be asked to log in to claude.ai; see [Logging in](README.md#logging-in).

## Windows

Runs on Windows 10 / 11. The WebView2 runtime it draws with ships with Windows 11; if the app does not start on Windows 10, install the "Evergreen Bootstrapper" from [Microsoft's WebView2 page](https://developer.microsoft.com/microsoft-edge/webview2/).

### "Windows protected your PC" (SmartScreen)

The first launch may show this, because the exe is not signed. The file is not damaged.

1. Click **More info**
2. Click **Run anyway**

To avoid the warning, unblock the zip before extracting it: Properties → General → check **Unblock** → OK, or in PowerShell `Unblock-File .\tempoc-desktop-*.zip`.

With Windows 11's **Smart App Control** turned on, unsigned apps are blocked rather than warned about, and the steps above do not help.

## macOS

Runs on macOS 12 or later. The `.app` is Apple Silicon (arm64) only.

### "tempoc.app is damaged and can't be opened"

If macOS shows this on first launch, **the download is not corrupt.** A release built without the signing credentials is ad-hoc signed rather than signed with an Apple Developer ID (its release notes say so), and macOS attaches a `com.apple.quarantine` flag to anything downloaded from the web. Gatekeeper refuses that combination and reports it as damage.

Move the app to Applications, then remove the quarantine flag from it:

```bash
xattr -dr com.apple.quarantine /Applications/tempoc.app
```

(Adjust the path if you keep it somewhere other than `/Applications`.) Then open it normally.

Right-click → **Open** does *not* help here: macOS 15 removed that bypass, and the "damaged" dialog offers no override at all — the command above is the only way in. This step goes away once releases are signed with a Developer ID and notarized; the release workflow already does that automatically when the signing credentials are configured.

## Linux

Runs on x86_64 Ubuntu 24.04 / Debian 13 or later. It is built on Ubuntu 24.04, so it will not start against an older glibc.

### Runtime libraries

The Linux build does **not** bundle its libraries; install them from your distro:

| Distro family | Install |
|---|---|
| Ubuntu 24.04+ / Debian 13+ | `sudo apt install libgtk-4-1 libwebkitgtk-6.0-4` |
| Fedora / RHEL / AlmaLinux | `sudo dnf install gtk4 webkitgtk6.0` |
| Arch | `sudo pacman -S gtk4 webkitgtk-6.0` |

The authoritative dependency list lives in [`build/linux/nfpm/nfpm.yaml`](build/linux/nfpm/nfpm.yaml) (used for future `.deb`/`.rpm` packaging); `ldd ./tempoc` shows the exact shared objects.

### Known problems

- **Ubuntu 24.04+ crashes on launch** (`bwrap: setting up uid map: Permission denied`) because it restricts unprivileged user namespaces, which WebKitGTK's sandbox needs. Enable them: `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` (persist via `/etc/sysctl.d/`).
- **Blank window on older GPUs** — try `WEBKIT_DISABLE_DMABUF_RENDERER=1` first. WebKitGTK's DMABUF compositing fails on some legacy drivers, and the giveaway is that it fails *intermittently* — the same binary draws fine on one launch and stays blank on the next. Confirmed on Intel Haswell integrated graphics, where Mesa has no Vulkan driver and the legacy `crocus` GL driver is what's left. The app's UI is a handful of progress bars, so losing that acceleration path costs nothing perceptible.

  If that doesn't help, `GSK_RENDERER=gl` switches GTK's own renderer, which was needed on that same machine at one point (it no longer is, so try it second, not first).

  Both are set on the command line (`WEBKIT_DISABLE_DMABUF_RENDERER=1 ./tempoc`) or, for a desktop entry, via `Exec=env WEBKIT_DISABLE_DMABUF_RENDERER=1 …`. See [`multios.md`](multios.md) for the full story.
