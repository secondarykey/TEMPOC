# chrome-extension/AGENTS.md

This file documents the **Chrome extension** — one of the two modules in this repository. For the desktop app see [`../desktop/AGENTS.md`](../desktop/AGENTS.md); for the repo-wide layout see [`../AGENTS.md`](../AGENTS.md).

## Project Overview

TEMPOC is a Manifest V3 Chrome extension that enhances the Claude.ai usage page (`https://claude.ai/new#settings/usage`) for the 7-day and 5-hour usage windows: next to the usage percentage it shows the percentage of the window's time elapsed ("91% / 86.83%"), below that the exact reset time (and optionally the remaining time), and colors Claude's own usage bars by configurable thresholds. It has an options page.

## Installation & Testing

There is no build step. To install for development:

1. Open `chrome://extensions/` in Chrome
2. Enable "Developer mode"
3. Click "Load unpacked" and select the **`chrome-extension/src/`** directory
4. Visit `https://claude.ai/settings/usage` to see the extension in action

To reload after changes, click the refresh icon on the extension card in `chrome://extensions/`.

## Architecture

### Files

Everything in this section is relative to `chrome-extension/`. The loadable extension itself is `src/`; the sibling directories hold release tooling rather than shipped code.

| Path | Role |
|---|---|
| `src/` | The extension. This is what "Load unpacked" points at and what the release zip contains |
| `version` | Single source of truth for the extension version. `scripts/versionup.py` writes it and mirrors it into `src/manifest.json` |
| `scripts/versionup.py` | Run by `.github/workflows/versionup-extension.yml` on pushes to `main` that touch `chrome-extension/**`. Resolves its paths from its own location, so it works from any cwd |
| `store-assets/` | Chrome Web Store listing images. Not part of the zip |

Tags, the "`version` holds the *next* version" rule and the release pipeline are shared with the desktop and described once in the root [`AGENTS.md`](../AGENTS.md#versioning). What is specific to this module:

- A hand-edited minor/major bump must change **both** `version` and `src/manifest.json`.
- `versionup.py` still recognises the pre-split `v*` tags (`is_released()`), so an already-released version is never re-released.
- A hand-edited bump produces **no file diff** in CI (the value is used as-is), so `versionup-extension.yml`'s tag step must not be gated on the change check — gating it would silently skip the release.

| File | World | Role |
|---|---|---|
| `src/manifest.json` | — | Extension declaration |
| `src/bridge.js` | ISOLATED | Reads `chrome.storage` and forwards settings to MAIN world via custom events |
| `src/content.js` | MAIN | Marks Claude's usage rows for display and intercepts `window.fetch` |
| `src/content.css` | — | Shows what `content.js` marks, through `::after`. Loaded with `bridge.js`'s entry: extension CSS is injected outside the page's CSP |
| `src/options.html` / `src/options.js` | Options page | Settings UI |
| `src/i18n.js` | Options page | Locale resolution and message loading/applying for the options page |
| `src/locales/*.json` | Options page | UI strings, one file per locale. **Synced copies of the repo-root `locales/` master — never edit here** (see the root `AGENTS.md`, "Shared locale resources") |
| `src/tempoc.png` | — | Extension icon |

`content.js` must run in `world: "MAIN"` to monkey-patch `window.fetch`. Since MAIN world cannot access `chrome.storage` or `chrome.runtime`, `bridge.js` runs in ISOLATED world as a relay.

### Settings flow

```
options.js
  input event  → chrome.tabs.sendMessage → bridge.js: onMessage
  change event → chrome.storage.sync.set → bridge.js: onChanged
                                                ↓
                              window.dispatchEvent("tempoc:settings-changed")
                                                ↓
                                        content.js: applySettings()
```

On initial page load, `bridge.js` reads storage and fires `tempoc:settings` (one-time).

### How content.js works

**UI injection**: nothing is inserted into Claude's DOM. `content.js` sets one attribute, `data-tempoc-info`, on Claude's usage percentage ("31%", right of the meter), and `content.css` renders it with an inline `::after`. The value is ` / <elapsed%>\n<reset date/time>[\n<remaining>]`; with `white-space: pre-line` the elapsed percentage stays on the usage line ("31% / 46.00%") and the reset time (and remaining time, when enabled) go on the lines below.

Why an attribute and not an element: React writes that element's text as a whole, which would wipe any child TEMPOC added, but it leaves attributes it does not own alone. The `::after` color comes from `--tempoc-sub`, set inline on the usage element to the computed color of the row's "Resets at …" line, because the usage text itself turns red near the limit.

Until Dec 2026 TEMPOC cloned each row to draw its own elapsed-time bar. Claude's meter now marks the current time itself with a "Now" tick and caption, so the bar was dropped.

**Data extraction**: `window.fetch` is monkey-patched to intercept:
- `/api/organizations/[id]/usage` — returns `seven_day` and `five_hour` objects with `utilization` (%) and `resets_at` (ISO timestamp)
- `/api/account_profile` — returns `locale` for localized formatting

The request is matched on its **pathname** (`resourceToPath()`), because claude.ai may call `fetch` with a relative path, an absolute URL or a `Request` object; comparing the raw argument against the paths silently missed the latter two and left the injected rows empty. The usage response is read the same way the desktop reads it (ported, not shared): `seven_day` / `five_hour` at the top level, or else the entry of `limits[]` with that `kind`; each is normalized to `{ utilization, resets_at }` with `percent` taking precedence over `utilization`. A response with neither window is ignored, so already drawn values are not cleared. Intercepted paths and unreadable responses are logged with `console.debug("[TEMPOC] …")`.

**Rendering** (`render()` → `renderWindow(key, parts)`): computes elapsed time percentage through the window, writes the attribute (removed while the window has not started or its Show setting is off), and color-codes Claude's own usage bar using its CSS classes:
- `bg-fill-danger` — `(utilization - elapsed%) > dangerAt`
- `bg-fill-warning` — `(utilization - elapsed%) > warningAt`
- `bg-fill-accent` — otherwise

**When it redraws.** The elapsed percentage and remaining time depend only on the clock, so while `active` (on the usage page) `startClock()` calls `render()` at every minute boundary — the same step as Claude's own "Now" caption. `onNavigate()` stops it with `stopClock()`. This is separate from the `refreshInterval` (Auto-refresh) setting, which is kept as is. Besides those, `render()` runs on every usage API response, settings change and `childList` mutation (see "Staying applied" below). Claude's caption text changing does not count: React swaps the text node's value (`characterData`), which is not observed.

### Settings reference

All settings are stored in `chrome.storage.sync`. Defaults are defined identically in both `bridge.js` and `options.js`.

| Key | Default | Description |
|---|---|---|
| `showDay7` | `true` | Show the 7-day additions |
| `showHour5` | `true` | Show the 5-hour additions |
| `day7Danger` / `day7Warning` | `10` / `0` | Color thresholds for Claude's 7-day usage bar (-50–50) |
| `hour5Danger` / `hour5Warning` | `10` / `0` | Color thresholds for Claude's 5-hour usage bar (-50–50) |
| `showRemainDay7` | `true` | Show remaining time under the 7-day reset time |
| `showRemainHour5` | `false` | Show remaining time under the 5-hour reset time |
| `decimalPlaces` | `2` | Percentage decimal places (0–3) |
| `durationStyle` | `'short'` | `Intl.DurationFormat` style: `narrow`/`short`/`long` |
| `percentFormat` | `'{}%'` | Display format; `{}` is replaced with the number |
| `refreshInterval` | `0` | Auto-refresh interval in minutes (0 = disabled) |

### Locating the usage rows

TEMPOC marks elements inside Claude's own usage rows and recolors the rows' bars, so `content.js` has to find those rows in a DOM it does not control. It no longer uses a CSS path:

```js
const MeterSelector = '[role="dialog"] [role="meter"]';
findUsageRows();  // -> { hour5, day7 } | null
```

The usage page is a modal dialog at `https://claude.ai/new#settings/usage` (previously a full page at `/settings/usage`); that URL and the `/api/organizations/<id>/usage` endpoint have both stayed put through every redesign so far.

**Why `role="meter"` and not a path.** Every earlier selector pinned some part of the dialog's shape and every one of them eventually broke:

| When | What claude.ai changed | What broke |
|---|---|---|
| Jul 2026 | Prepended a "Your limits are temporarily boosted." banner to a section | `nth-child` row position — fixed by matching the row's meter markup with `:has()` |
| Aug 2026 | Inserted another wrapper div above the sections | The `> div:last-child` chain — fixed with `div:has(> section)` |
| Sep 2026 | Rebuilt the dialog on CDS components: both usage rows moved into **one** section (section 2 is now "Usage credits"), and the meter gained wrapper divs | Every remaining path selector at once |
| Nov 2026 | Made "This week" a disclosure: the row is now wrapped in `[row, breakdown panel]`, and its meter gained an overlay `<span>` (the per-model share) next to the fill | "The row is the direct child of the two meters' common ancestor" — it picked the wrapper, the clone threw on the missing second column, and the 7-day bar vanished |

The only thing that has survived all of it is the meter's ARIA contract: the fill's container carries `role="meter"` with `aria-valuenow` / `aria-valuetext`. So that is the single anchor now, and the row is derived from it structurally:

1. Collect the dialog's meters. (Until Dec 2026 TEMPOC's cloned rows also held a meter and had to be skipped by `[data-tempoc]`; TEMPOC no longer inserts elements.)
2. Take the first two in DOM order — 5-hour ("Current session"), then 7-day ("This week"). Extra weekly rows per model family sort after these two, so they are skipped naturally. That is intended: the elapsed percentage shows *elapsed time through the window*, and every weekly row shares one window.
3. For each meter, `rowOf()` climbs until the branch it came from has a preceding element sibling; that parent is the row. Inside the meter column the meter's branch comes first, inside the row it comes after the title column, so this stops exactly at the row.

No class name, no `nth-child`, no fixed depth, and nothing about what surrounds a row — each row is found from its own meter, so wrappers around a single row (the "This week" disclosure) or the rows landing in separate containers do not matter. `MaxRowDepth` caps the climb at 8 levels, and `partsOf()` refuses a row that is not shaped as below: if the shape changes, nothing is marked rather than the wrong element.

**Row parts** (`partsOf(meter)`):

| Part | How it is found |
|---|---|
| row | `rowOf(meter)`, `[title column, meter column]` |
| `usage` | the meter column's last child (`"31%"`); must not contain the meter |
| `resetLine` | the title column's last child ("Resets at …"); only read for its color |
| `bar` | `[role="meter"]` → first element child |

**Equal bar lengths.** The usage column takes the width of its text and the meter gets the rest, so the added text would make each row's bar a different length. `equalizeUsageWidths()` sets an inline `min-width` on every usage element of the meters in the same `<section>` as the 5-hour row (5-hour, 7-day, and the weekly per-model breakdown) to the widest one's natural width. Other sections ("Usage credits") have a different shape and are left alone; without a `<section>` only the two rows are matched. It re-measures only when a usage text, the attribute or a row's visibility (the breakdown opening) changes, since every measurement forces a layout.

**Staying applied.** React may rebuild a row (reopening the dialog, re-renders), which drops the attribute. A `MutationObserver` on `childList` of the whole document calls `render()` while `active` (settings received, i.e. on the usage page; `onNavigate()` clears it until `bridge.js` resends settings). `render()` writes only when a value differs, and attributes are not observed, so its own writes do not loop.

The bar is reached through `[role="meter"]`, never by an index chain — that chain is exactly what the CDS rewrite lengthened.

**Colors.** The bar's class is re-asserted by a `MutationObserver` on its `class` because React re-renders overwrite it. `watchBar()` moves that observer to the new node whenever `render()` finds the bar replaced.

### Options page i18n

Only the options page has translatable strings — the added text renders dates and durations via `Intl` and carry no fixed text. `chrome.i18n` / `_locales` is deliberately **not** used: its language is pinned to the browser UI language, while TEMPOC follows the user's claude.ai display language.

- **Locale selection**: `content.js` intercepts `/api/account_profile` and dispatches the account `locale`; `bridge.js` stores it as `chrome.storage.local.detectedLocale` (this relay predates i18n — the options page already used it for `Intl` preview formatting). `options.js` resolves it with `tempocResolveLocale()` (exact match → primary-language match → `en-US`) and falls back to `navigator.language` when claude.ai has not been visited yet.
- **Applying**: elements carry `data-i18n="key"` attributes; `tempocApplyI18n()` replaces their text once the locale JSON is fetched. The English text baked into `options.html` is the pre-load fallback and must be kept in sync with `locales/en-US.json`.
- **Loading**: `i18n.js` fetches `locales/<code>.json` relative to the options page (extension pages may fetch their own packaged resources; no `web_accessible_resources` needed). Supported codes are listed in `TEMPOC_LOCALES`, which must match the desktop's `SUPPORTED_LOCALES`.
- **Adding a language or key**: follow the [`tempoc-i18n`](../docs/skills/tempoc-i18n/SKILL.md) skill. Key parity across locales is enforced by the sync script (there is no build step here to catch it).

### Colors

Theme colors are defined as CSS variables in `options.html` and used in `options.js` for the dual-range slider gradient. `content.js` colors Claude's own usage bars with Claude's CSS classes (`bg-fill-danger`, `bg-fill-warning`, `bg-fill-accent`) for danger/warning/normal states.

```css
:root {
  --color-accent:  #7dd3fc;
  --color-warning: #fbbf24;
  --color-danger:  #ef4444;
}
```
