# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

TEMPOC shows how far you are through Claude's usage windows. claude.ai reports how much of each window you have consumed, but not how much of the window's *time* has elapsed, nor exactly when it resets. The modules below answer those two questions from the same usage figures; they differ in where they read them and how they present the answer.

## Modules

This repository holds **independent modules**. They share no code and have separate versions and release pipelines — a change to one should not touch the other.

| Module | What it is | Guide |
|---|---|---|
| `chrome-extension/` | Manifest V3 Chrome extension that adds the exact reset time and elapsed % to the claude.ai usage page and colors its bars | [`chrome-extension/AGENTS.md`](chrome-extension/AGENTS.md) |
| `desktop/` | Standalone Wails v3 desktop app (Windows) that renders the same data in its own frameless React window, loading claude.ai in a hidden WebView | [`desktop/AGENTS.md`](desktop/AGENTS.md) |
| `claude-mods/` | Claude Code mods (plugins of function hooks) and the marketplace that distributes them. `usage-bar` draws the bars above the prompt from the rate-limit windows Claude Code itself receives. Not in the locale pipeline below; versioned like the others but released differently (see Versioning) | [`claude-mods/AGENTS.md`](claude-mods/AGENTS.md) |

**Read the module's own guide before working in it.** Each covers that module's architecture, settings, build commands, and constraints. This file covers only what spans both.

## Repo-wide layout

| Path | Role |
|---|---|
| `.claude-plugin/` | The Claude Code marketplace catalog of `claude-mods/` (`marketplace.json`). It belongs to that module but has to sit at the root: adding a marketplace by repository reads only the root. See [`claude-mods/AGENTS.md`](claude-mods/AGENTS.md) |
| `.github/workflows/` | CI for both modules. Each file is named `<job>-<module>.yml` and its tag pattern / `paths:` filter keeps it from firing for the other module |
| `.github/variables` | Pinned tool versions shared by workflows (`GO_VERSION`, `WAILS_VERSION`, `NODE_VERSION`, `WAILS_LINUX_DEPS`). `KEY=VALUE` lines only — **no comments**, because workflows load it with `cat .github/variables >> "$GITHUB_ENV"` (with `shell: bash` on Windows runners), which rejects anything else. Why each value is what it is lives in the [`tempoc-desktop-release`](docs/skills/tempoc-desktop-release/SKILL.md) skill |
| `docs/skills/` | Task procedures and references, one directory per skill (`<name>/SKILL.md` with `name` / `description` frontmatter). Read the matching skill before doing that task: `tempoc-i18n` (languages and message keys, both modules), `tempoc-desktop-release` (desktop versioning, build assets, release, signing), `tempoc-desktop-intercept` (how the desktop app reads usage from claude.ai), `tempoc-desktop-window` (desktop windows and tray), `tempoc-desktop-ui` (desktop bar display and settings), `tempoc-desktop-verify` (driving the built desktop exe over CDP). Agents that load skills from their own directory (e.g. `.claude/skills/`) can link it here locally; that link is not committed |
| `locales/` | **Master** of the locale JSON files shared by both modules (one file per locale, flat keys with `{token}` templates). Edit translations here only |
| `scripts/` | Repo-wide tooling. `sync_locales.py` validates `locales/` (key/placeholder parity across all files) and rewrites both modules' committed copies; `locale_impact.py` reports which modules a diff actually reaches, and gates the extension's versionup workflow (for the desktop it only advises whether to run `versionup`) |
| `README.md` | User-facing entry point: what TEMPOC is, the shared bar/color concept, and the privacy & disclaimer terms that cover both modules. Per-module install and settings docs live in each module's own `README.md`, which this one links to |

`README.md` and `LICENSE` stay at the root and cover both modules. Keep anything user-facing that is true of both — the concept, privacy, disclaimer, license — in the root `README.md` only, and anything install- or settings-specific in the module's `README.md` only, so the two never drift into contradicting each other.

## Shared locale resources

The i18n message JSON is the one asset both modules consume. The master is `locales/` at the root; `desktop/frontend/src/locales/` and `chrome-extension/src/locales/` are **committed copies** written by `python3 scripts/sync_locales.py` — committed because neither module can reach outside its own directory when packaged (the extension zip is just `src/`, with no build step). Never edit the copies directly; `.github/workflows/check-locales.yml` fails the build if a copy drifts from the master.

Consequences to keep in mind:

- A translation change is one commit that touches both modules, so a `paths: <module>/**` filter alone would release **both**. The extension's versionup workflow therefore runs `python3 scripts/locale_impact.py --module chrome-extension` first and releases only if the diff reaches code the extension actually runs. The desktop is released by hand (see Versioning), so for it the same command is advice: run `python3 scripts/locale_impact.py --module desktop` to decide whether a shared-string change is worth a `versionup`. The rule is the same for both:

  | What changed under the module | Released? |
  |---|---|
  | anything that is not a locale copy | yes |
  | a locale key the module's own source references | yes |
  | only locale keys it never reads | no |

  Run the same command locally to see the answer before pushing (`python3 scripts/locale_impact.py` reports both modules, `HEAD` vs `origin/main`). Which keys a module "reads" is derived from its own source: `RawMessages` in `desktop/frontend/src/i18n.ts` for the desktop, `data-i18n="…"` / `t.…` for the extension. **Neither module may declare the other's keys** — that is what makes the two answers independent.

  The check is a safe over-approximation (it matches key names as words, so a coincidence releases rather than skips), and it is not a judgement about whether a shared string is worth shipping. To override it for the automated modules, use a marker:

  | Marker | Effect |
  |---|---|
  | `[skip versionup:extension]` | holds off the extension |
  | `[skip versionup:mods]` | holds off the Claude Code mods (they read no locales, so only this marker or the one below stops them) |
  | `[skip versionup]` | holds off both (what the automated bump merges use) |

  The desktop takes no marker: nothing releases it until someone runs its `versionup`.

  **The markers are read from the head commit of the push**, which in the normal PR flow is the *merge commit* — put them in the merge subject (`gh pr merge --subject`). A marker on a branch commit is never seen. **Skipping defers, it does not drop**: the synced copy stays on `main` and goes out with that module's next release (for the desktop, likewise with its next `versionup`).
- Key completeness is enforced per module: `sync_locales.py` compares every locale against `en-US.json` (keys and `{token}` placeholders) *and* checks that every key the extension's options page references exists there; the desktop build checks its own keys via `RawMessages`. The extension's keys are deliberately **not** listed in `RawMessages` — borrowing the type check that way would make every shared wording change look like a desktop change to `locale_impact.py`.
- Adding a language or a key therefore spans both modules by design. The step-by-step procedure for both is in the [`tempoc-i18n`](docs/skills/tempoc-i18n/SKILL.md) skill.

## Versioning

The modules version independently, and **each release tag is namespaced by module** so that one module's tag can never trigger another's release workflow:

| Module | Tag | Source of truth | Release artifact |
|---|---|---|---|
| `chrome-extension/` | `extension-v*` | `chrome-extension/version` | zip of `src/` |
| `desktop/` | `desktop-v*` | `desktop/version` | per-OS zip: `tempoc.exe` (Windows), `.app` (macOS arm64), binary (Linux) |
| `claude-mods/` | `mods-v*` | `claude-mods/version` | none: users install from `main` through the marketplace (see below) |

Tags of the form `v*` are pre-split extension releases (up to `v1.2.6`). They are left in place but trigger nothing; only `chrome-extension/scripts/versionup.py` still reads them, so that the next version computed after `v1.2.6` is `1.2.7`. Do not add new `v*` tags.

**No tag is ever pushed by hand**, but the modules reach it two ways.

The extension releases automatically, through a pair of workflows:

1. `versionup-extension.yml` — on a push to `main` touching the module, computes the next version, commits the bump through a PR it merges itself, and pushes the tag.
2. `release-extension.yml` — on that tag, builds and attaches the artifact to a **draft** release.

The version file holds the *next* version: if its value is already tagged, the bump is a patch; if not, the value is used as-is. **Editing `chrome-extension/version` by hand is therefore how a minor or major release is started** — commit the new value and the pipeline releases exactly it. Its version lives in two files (`version`, `src/manifest.json`) and `versionup.py` writes both.

`claude-mods/` has only the first, `versionup-mods.yml`, filtered to what ships (the plugin directories under `claude-mods/` and `claude-mods/version`) and held off by `[skip versionup:mods]`. It has no release workflow and no artifact: Claude Code installs each plugin straight from `main`, and hands users a change only when the version in that plugin's `.claude-plugin/plugin.json` changes. So the bump reaching `main` *is* the release; the `mods-v*` tag only marks the version as taken. All the module's plugins share the one version: `claude-mods/scripts/versionup.py` writes it to `version` and every plugin's `plugin.json`.

The desktop follows the wails3 skill's standard instead: **the version is bumped locally, and merging the bump is what tags it.** `go run ./_cmd/build.go versionup` (from `desktop/`) writes `desktop/version` and the build info generated from it — the exe metadata is baked from `build/config.yml` into per-OS assets by `wails3 update build-assets` — and commits only those files. `release-desktop.yml` runs when a PR touching `desktop/` is merged: if the version has no `desktop-v*` tag yet, it checks the build info against `desktop/version` (`build.go check`), tags the merge commit, and — only if the PR has the `release` label — builds every OS and drafts the release with the PR's body as its notes. There is no desktop versionup workflow and no PAT; CI never bumps the desktop. The reasons, and the rest of the procedure, are in `desktop/AGENTS.md` and the [`tempoc-desktop-release`](docs/skills/tempoc-desktop-release/SKILL.md) skill.
