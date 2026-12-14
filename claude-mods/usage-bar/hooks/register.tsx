import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextBreakdown, SessionContextUsage, SessionRateLimit, Timer } from 'claude-code'

import type {
  TempocContext,
  TempocContextPart,
  TempocDraft,
  TempocMode,
  TempocSettings,
  TempocThresholds,
  TempocView,
  TempocWindow,
} from '../types'

const windows = atom({ plugin: 'usage-bar', key: 'windows' } as const, [] as TempocWindow[])
const view = atom({ plugin: 'usage-bar', key: 'view' } as const, { windows: [], at: 0 } as TempocView)
const isHidden = atom({ plugin: 'usage-bar', key: 'isHidden' } as const, false)
const context = atom({ plugin: 'usage-bar', key: 'context' } as const, null as TempocContext | null)
const mode = atom({ plugin: 'usage-bar', key: 'mode' } as const, 'usage' as TempocMode)

// Whether the person closed the bars, kept across sessions like the reading.
const HIDDEN_KEY = 'isHidden'
// Which row the band shows, kept across sessions too.
const MODE_KEY = 'mode'
// The toggle at the band's start switches the row, one glyph (U+21C4) like the
// gear; the row itself shows which it is. Like the gear it takes a fixed width
// in pixels, not in cells (a Box 3 cells wide squeezed it): TOGGLE_PX is about
// the gear's share of BUTTONS_PX, with some margin.
const SWITCH_ICON = String.fromCharCode(0x21c4)
const TOGGLE_PX = 34
// An hourglass, the status bar's button that brings the bars back.
const SHOW_ICON = String.fromCharCode(0x29d7)
// Pixels per cell of the desktop's code font (14px, 0.6em a cell), and the
// pixels the band's gear and close buttons take, which do not scale with the
// cells: together they turn the band's width in cells into the Svg's slot.
// Measured on the desktop: 77 cells left a 584px slot beside the buttons, so
// the buttons take about 63px; BUTTONS_PX adds a few pixels of margin.
const CELL_PX = 8.4
const BUTTONS_PX = 70

// The settings pane, opened by the band's gear or by /usage-bar. Its edits stay
// in `draft` until Apply, which saves them all at once in the plugin's store:
// no option rows, so no module reload per field.
const SETTINGS_PANE = 'tempoc-settings'
const GEAR_ICON = String.fromCharCode(0x2699)
// The settings pane's color switches: there is no toggle element, so each is a
// Select of these two, beside the window's heading. The labels say it is the
// coloring that switches, not whether the window is shown.
const ON_OFF = [
  { value: 'on', label: 'Color on' },
  { value: 'off', label: 'Color off' },
] as const
// The width of the settings pane's number inputs and color selects, in cells.
const INPUT_COLUMNS = 8
const SELECT_COLUMNS = 13
const SETTINGS_KEY = 'settings'

// Same defaults as the extension and the desktop app: warn as soon as usage
// is ahead of elapsed time, danger once it is more than 10 points ahead.
const DEFAULT_SETTINGS: TempocSettings = {
  hour5: { isEnabled: true, warning: 0, danger: 10 },
  day7: { isEnabled: true, warning: 0, danger: 10 },
  utilizationWarning: 98,
  utilizationDanger: 100,
}
const settings = atom({ plugin: 'usage-bar', key: 'settings' } as const, DEFAULT_SETTINGS)
const draft = atom({ plugin: 'usage-bar', key: 'draft' } as const, null as TempocDraft | null)

// The settings the drawing code reads; kept equal to the `settings` state.
let current: TempocSettings = DEFAULT_SETTINGS

const toDraft = (s: TempocSettings): TempocDraft => ({
  hour5: { isEnabled: s.hour5.isEnabled, warning: String(s.hour5.warning), danger: String(s.hour5.danger) },
  day7: { isEnabled: s.day7.isEnabled, warning: String(s.day7.warning), danger: String(s.day7.danger) },
  utilizationWarning: String(s.utilizationWarning),
  utilizationDanger: String(s.utilizationDanger),
})

/** The draft as settings, or null when a number is not 0 to 100. */
function fromDraft(d: TempocDraft): TempocSettings | null {
  const pct = (text: string) => {
    const n = Number(text.trim())
    return text.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null
  }
  const values = [d.hour5.warning, d.hour5.danger, d.day7.warning, d.day7.danger, d.utilizationWarning, d.utilizationDanger].map(pct)
  if (values.some(v => v === null)) return null
  const [h5w, h5d, d7w, d7d, uw, ud] = values as number[]
  return {
    hour5: { isEnabled: d.hour5.isEnabled, warning: h5w!, danger: h5d! },
    day7: { isEnabled: d.day7.isEnabled, warning: d7w!, danger: d7d! },
    utilizationWarning: uw!,
    utilizationDanger: ud!,
  }
}

/** Saves settings, makes the drawing use them and redraws. */
async function saveSettings($: EngineInterface, next: TempocSettings) {
  current = next
  await update($, settings, () => next)
  await $.store.set(SETTINGS_KEY, next)
  await redraw?.()
}

async function toggleMode($: EngineInterface) {
  const next = await update($, mode, m => (m === 'context' ? 'usage' : 'context'))
  await $.store.set(MODE_KEY, next)
}

async function setHidden($: EngineInterface, value: boolean) {
  await update($, isHidden, () => value)
  await $.store.set(HIDDEN_KEY, value)
}

// The last reading is kept across sessions, so a new session shows the bars
// before its first response; elapsed time is computed from the clock anyway.
const STORE_KEY = 'windows'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const SPAN_MS: Record<string, number> = {
  five_hour: 5 * HOUR,
  seven_day: 7 * 24 * HOUR,
}

/** A window's color thresholds, its own and the shared usage levels. */
type Thresholds = TempocThresholds & { utilizationWarning: number; utilizationDanger: number }

const thresholdsOf = (kind: string): Thresholds => {
  const own = kind === 'five_hour' ? current.hour5 : kind === 'seven_day' ? current.day7 : DEFAULT_SETTINGS.hour5
  return { ...own, utilizationWarning: current.utilizationWarning, utilizationDanger: current.utilizationDanger }
}

const toWindow = (r: SessionRateLimit): TempocWindow => {
  const t = r.resetsAt ? Date.parse(r.resetsAt) : NaN
  return { kind: r.kind, percentUsed: r.percentUsed, resetsAt: Number.isNaN(t) ? null : t }
}

/** Percent of the window's time that has passed, or null when it cannot be known. */
const elapsedPercent = (w: TempocWindow, at: number): number | null => {
  const span = SPAN_MS[w.kind]
  if (!span || w.resetsAt === null) return null
  const left = w.resetsAt - at
  if (left <= 0) return 100
  return Math.min(100, Math.max(0, ((span - left) / span) * 100))
}

const level = (used: number, elapsed: number | null, t: Thresholds): 'error' | 'warning' | undefined => {
  if (!t.isEnabled) return undefined
  if (used >= t.utilizationDanger) return 'error'
  const diff = elapsed === null ? 0 : used - elapsed
  if (diff > t.danger) return 'error'
  if (diff > t.warning || used >= t.utilizationWarning) return 'warning'
  return undefined
}

const remaining = (w: TempocWindow, at: number): string => {
  if (w.resetsAt === null) return ''
  const min = Math.max(0, Math.round((w.resetsAt - at) / MINUTE))
  const d = Math.floor(min / 1440)
  const h = Math.floor((min % 1440) / 60)
  const m = min % 60
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`
}

/** The reset moment as a local clock time, with the date when it is not today. */
const resetClock = (w: TempocWindow, at: number): string => {
  if (w.resetsAt === null) return ''
  const t = new Date(w.resetsAt)
  const hm = `${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`
  return t.toDateString() === new Date(at).toDateString() ? hm : `${t.getMonth() + 1}/${t.getDate()} ${hm}`
}

async function publish($: EngineInterface, limits: SessionRateLimit[]) {
  if (limits.length === 0) return
  const list = limits.map(toWindow)
  await update($, windows, () => list)
  await $.store.set(STORE_KEY, list)
}

/**
 * The reading the store holds, whichever session saved it last (a running
 * session sees another's saves), or undefined when it is not a list of windows.
 */
async function readStored($: EngineInterface): Promise<TempocWindow[] | undefined> {
  const list = await $.store.get(STORE_KEY)
  const isWindow = (w: unknown): w is TempocWindow => {
    const o = (typeof w === 'object' && w !== null ? w : {}) as Partial<Record<string, unknown>>
    return (
      typeof o.kind === 'string' &&
      typeof o.percentUsed === 'number' &&
      Number.isFinite(o.percentUsed) &&
      (o.resetsAt === null || (typeof o.resetsAt === 'number' && Number.isFinite(o.resetsAt)))
    )
  }
  return Array.isArray(list) && list.every(isWindow) ? list : undefined
}

// Bar colors, from the desktop app's theme (dark first, light second).
const PALETTE = {
  accent: ['#7dd3fc', '#0284c7'],
  warning: ['#fbbf24', '#d97706'],
  error: ['#ef4444', '#dc2626'],
} as const

const LABEL: Record<string, string> = { five_hour: '5h', seven_day: '7d' }

/** One window at one moment: the bar's figures and the texts around it. */
type Reading = {
  used: number
  elapsed: number | null
  tone: keyof typeof PALETTE
  label: string
  usedText: string
  /** The reset time beside the bar ('' without one). */
  reset: string
  /** The time left, in brackets after the reset time ('' without one). */
  left: string
  /** The tooltip and the readers' text: every figure, elapsed included. */
  detail: string
}

function describe(w: TempocWindow, at: number): Reading {
  const label = LABEL[w.kind] ?? w.kind
  const elapsed = elapsedPercent(w, at)
  const usedText = `${w.percentUsed.toFixed(0)}%`
  return {
    used: w.percentUsed,
    elapsed,
    tone: level(w.percentUsed, elapsed, thresholdsOf(w.kind)) ?? 'accent',
    label,
    usedText,
    reset: resetClock(w, at),
    left: remaining(w, at),
    detail: [
      `${label}: ${usedText} used`,
      w.resetsAt === null ? '' : `Resets ${resetClock(w, at)}`,
      elapsed === null ? '' : `Elapsed ${elapsed.toFixed(1)}%`,
      w.resetsAt === null ? '' : `${remaining(w, at)} left`,
    ]
      .filter(Boolean)
      .join(' / '),
  }
}

const clamp = (n: number) => Math.min(100, Math.max(0, n))

// An interactive Svg is a frame that reloads whenever its source changes, and
// a reload blinks. So the source is built to stay the same for an hour: the
// elapsed tick moves by SMIL animation, and the texts that change by the
// minute (the time left, the tooltip) are drawn ahead for STATES minutes and
// switched on in turn by SMIL. The hooks redraw only when that runs out, when
// a color is due to change, or when a new reading arrives.
const STATES = 60
const REDRAW_MS = STATES * MINUTE

/** Milliseconds until the drawing must be rebuilt: a color change, a reset, or the drawn-ahead hour running out. */
function untilRedraw(list: TempocWindow[], at: number): number {
  let wait = REDRAW_MS
  for (const w of list) {
    const span = SPAN_MS[w.kind]
    if (!span || w.resetsAt === null) continue
    if (w.resetsAt > at) wait = Math.min(wait, w.resetsAt - at + 1000)
    // The color depends on usage minus elapsed; elapsed only grows, so each
    // threshold is crossed once, when elapsed reaches usage minus it.
    const t = thresholdsOf(w.kind)
    if (!t.isEnabled) continue
    for (const threshold of [t.danger, t.warning]) {
      const target = w.percentUsed - threshold
      if (target <= 0 || target >= 100) continue
      const crossAt = w.resetsAt - span * (1 - target / 100)
      if (crossAt > at) wait = Math.min(wait, crossAt - at + 1000)
    }
  }
  return Math.max(5000, wait)
}

// The band holds one row per window side by side, 5-hour on the left half and
// 7-day on the right, laid out like the desktop app's compact mode so the band
// stays one line tall: the label and the amount used, the bar, then the reset
// time and the time left. The bar is the track, the amount used in the tone's
// color, and a tick where elapsed time is; elapsed itself is in the tooltip,
// as on the desktop.
const GAP_PX = 20
const HEIGHT_PX = 20
const TEXT_Y = 14.5
const TRACK_Y = 7
const TRACK_H = 6
const TICK_Y = 3
const TICK_H = 14
const TICK_W = 2
const PAD_PX = 8
const FONT_PX = 12
// Advance of each character of the band's text in ems, close to the system
// sans-serif with tabular figures. The Svg's frame runs no script, so the
// texts cannot be measured; a flat width per character left too much room for
// texts that are mostly figures and spaces, and the bars paid for it.
const ADVANCE_EM: Record<string, number> = { ' ': 0.27, ':': 0.27, '/': 0.4, '(': 0.32, ')': 0.32, '%': 0.85, d: 0.58, h: 0.56, m: 0.86 }
// Figures take 0.56; other letters (the context row's category names) about
// 0.5 in lower case and 0.63 in upper case.
const advance = (c: string) => ADVANCE_EM[c] ?? (/[a-z]/.test(c) ? 0.5 : /[A-Z]/.test(c) ? 0.63 : 0.56)
const textPx = (t: string) => [...t].reduce((n, c) => n + advance(c), 0) * FONT_PX
// The shortest a bar may get before the texts beside it give way: first the
// time left, then the reset time (both stay in the tooltip).
const MIN_BAR_PX = 80
const MIN_BAR_SHARE = 0.4

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function svgBars(list: TempocWindow[], at: number, width: number): string {
  const text = (x: number, anchor: string, cls: string, fill: string, s: string) =>
    `<text class="${cls}" x="${x.toFixed(1)}" y="${TEXT_Y}" font-size="12" text-anchor="${anchor}" fill="${fill}">${esc(s)}</text>`

  const rows = list.map(w => {
    // The minute-by-minute texts, merged where a run of minutes reads the same.
    const states: { from: number; to: number; reset: string; left: string; detail: string }[] = []
    for (let k = 0; k < STATES; k++) {
      const d = describe(w, at + k * MINUTE)
      const last = states[states.length - 1]
      if (last && last.reset === d.reset && last.left === d.left && last.detail === d.detail) last.to = k + 1
      else states.push({ from: k, to: k + 1, reset: d.reset, left: d.left, detail: d.detail })
    }
    return { w, r: describe(w, at), states }
  })

  // The bar comes first. All bars are one length; each row takes only the
  // room its own texts need (the longest of its drawn-ahead minutes), and the
  // next row starts right after it, so no row carries another's longer text
  // as blank space. When that would leave the bars shorter than their minimum,
  // the texts beside them give way instead.
  const tailOf = (s: { reset: string; left: string }, full: boolean) =>
    !s.reset ? '' : full && s.left ? `${s.reset} (${s.left})` : s.reset
  const headW = Math.max(...rows.map(({ r }) => textPx(r.label) + FONT_PX * 0.4 + textPx(r.usedText)))
  const free = width - GAP_PX * (rows.length - 1)
  const minBar = Math.max(MIN_BAR_PX, (free / rows.length) * MIN_BAR_SHARE)
  const layout = (full: boolean, show: boolean) => {
    const tails = rows.map(({ states }) => (show ? Math.max(0, ...states.map(s => textPx(tailOf(s, full)))) : 0))
    const besideBar = tails.map(t => headW + PAD_PX + (t > 0 ? PAD_PX + t : 0))
    const barW = (free - besideBar.reduce((a, b) => a + b, 0)) / rows.length
    return { full, show, barW, rowW: besideBar.map(b => b + Math.max(24, barW)) }
  }
  const fit = [layout(true, true), layout(false, true)].find(f => f.barW >= minBar) ?? layout(false, false)
  const barW = Math.max(24, fit.barW)
  const rowX = fit.rowW.map((_, n) => fit.rowW.slice(0, n).reduce((a, b) => a + b + GAP_PX, 0))

  const body = rows
    .map(({ w, r, states }, n) => {
      const x = rowX[n]
      const color = PALETTE[r.tone][0]
      const barX = x + headW + PAD_PX
      const fill = (clamp(r.used) / 100) * barW
      const tickX = (e: number) => barX + Math.min(barW - TICK_W, (e / 100) * barW - TICK_W / 2)

      let tick = ''
      if (r.elapsed !== null && w.resetsAt !== null) {
        const seconds = Math.max(1, (w.resetsAt - at) / 1000)
        tick =
          `<rect class="t" x="${tickX(r.elapsed).toFixed(1)}" y="${TICK_Y}" width="${TICK_W}" height="${TICK_H}" fill="#e5e7eb">` +
          `<animate attributeName="x" from="${tickX(r.elapsed).toFixed(1)}" to="${tickX(100).toFixed(1)}" dur="${seconds.toFixed(0)}s" fill="freeze"/>` +
          `</rect>`
      }

      // Each state is hidden but for its own minutes; the last stays on, so a
      // late redraw shows a slightly old text rather than none. Its transparent
      // rect, drawn over the row, carries the tooltip.
      const timed = states
        .map((s, i) => {
          const end = i === states.length - 1 ? '' : ` end="${s.to * 60}s"`
          return (
            `<g visibility="hidden"><set attributeName="visibility" to="visible" begin="${s.from * 60}s"${end}/>` +
            `<title>${esc(s.detail)}</title>` +
            (fit.show ? `<g clip-path="url(#tail${n})">${text(barX + barW + PAD_PX, 'start', 'm', '#9ca3af', tailOf(s, fit.full))}</g>` : '') +
            `<rect x="${x.toFixed(1)}" y="0" width="${fit.rowW[n].toFixed(1)}" height="${HEIGHT_PX}" fill="transparent"/>` +
            `</g>`
          )
        })
        .join('')

      // The texts are estimated, not measured. Should one run longer than its
      // room, it is cut where its row ends (most of the gap to the next row, or
      // the drawing's edge) rather than running into the next row's label.
      const clipW = n < rows.length - 1 ? fit.rowW[n] + GAP_PX - 6 : width - x
      return (
        `<clipPath id="tail${n}"><rect x="${x.toFixed(1)}" y="0" width="${clipW.toFixed(1)}" height="${HEIGHT_PX}"/></clipPath>` +
        text(x, 'start', 'm', '#9ca3af', r.label) +
        text(x + headW, 'end', `u${r.tone[0]}`, color, r.usedText) +
        `<rect class="k" x="${barX.toFixed(1)}" y="${TRACK_Y}" width="${barW.toFixed(1)}" height="${TRACK_H}" rx="3" fill="#4b5563"/>` +
        `<rect class="f${r.tone[0]}" x="${barX.toFixed(1)}" y="${TRACK_Y}" width="${fill.toFixed(1)}" height="${TRACK_H}" rx="3" fill="${color}"/>` +
        tick +
        timed
      )
    })
    .join('')

  const light =
    `.k{fill:#d1d5db}.t{fill:#374151}.m{fill:#6b7280}` +
    `.fa,.ua{fill:${PALETTE.accent[1]}}.fw,.uw{fill:${PALETTE.warning[1]}}.fe,.ue{fill:${PALETTE.error[1]}}`
  // The Svg is drawn interactive so each row's <title> shows as a tooltip and
  // the SMIL above runs. That puts it in a frame of its own; declaring both
  // color schemes keeps the frame from painting an opaque page behind it.
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${HEIGHT_PX}" viewBox="0 0 ${width} ${HEIGHT_PX}" style="color-scheme: light dark; background: transparent">` +
    `<style>:root{color-scheme: light dark; background: transparent}text{font-family: system-ui, sans-serif; font-variant-numeric: tabular-nums}@media (prefers-color-scheme: light){${light}}</style>${body}</svg>`
  )
}

// The context row, which the band shows in place of the usage bars when its
// toggle says so. One line, laid out like a usage bar: the share of the whole
// window in use, a bar of the whole window split by /context's categories and
// hatched from where auto-compaction runs (a tick would read as a usage bar's
// time), and the tokens against the window. Every part's tooltip itemizes it.
const CONTEXT_HEIGHT_PX = HEIGHT_PX
// Lines of each itemized list in a tooltip; the rest are counted.
const TOP_ITEMS = 8

// Colors of the breakdown's categories, mid-tones that read on dark and light.
const PART_COLOR: Record<string, string> = {
  system_prompt: '#94a3b8',
  system_tools: '#a78bfa',
  mcp_tools: '#22d3ee',
  mcp_instructions: '#67e8f9',
  custom_agents: '#f472b6',
  memory_files: '#fb923c',
  skills: '#facc15',
  messages: '#38bdf8',
}
const OTHER_PART_COLOR = '#9ca3af'
const partColor = (p: TempocContextPart) => PART_COLOR[p.id] ?? OTHER_PART_COLOR

/** Tokens as /context writes them: 950, 1.2k, 84k, 1.0M. */
const tokensText = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${Math.round(n)}`

/** The heaviest items of a list as tooltip lines, the rest counted. */
function topLines<T>(list: readonly T[], tokens: (t: T) => number, line: (t: T) => string): string[] {
  const sorted = [...list].sort((a, b) => tokens(b) - tokens(a))
  const lines = sorted.slice(0, TOP_ITEMS).map(line)
  if (sorted.length > TOP_ITEMS) lines.push(`... ${sorted.length - TOP_ITEMS} more`)
  return lines
}

/** What one category of the breakdown holds, itemized. */
function partLines(id: string, b: SessionContextBreakdown): string[] {
  const named = (x: { name: string; tokens: number }) => `${x.name} ${tokensText(x.tokens)}`
  switch (id) {
    case 'system_prompt':
      return topLines(b.systemPromptSections ?? [], x => x.tokens, named)
    case 'system_tools':
      return topLines(b.systemTools ?? [], x => x.tokens, named)
    case 'mcp_tools': {
      const servers = new Map<string, { count: number; tokens: number }>()
      for (const t of b.mcpTools) {
        if (!t.isLoaded) continue
        const s = servers.get(t.serverName) ?? { count: 0, tokens: 0 }
        servers.set(t.serverName, { count: s.count + 1, tokens: s.tokens + t.tokens })
      }
      return topLines([...servers], ([, s]) => s.tokens, ([name, s]) => `${name}: ${s.count} tools ${tokensText(s.tokens)}`)
    }
    case 'custom_agents':
      return topLines(b.agents, a => a.tokens, a => `${a.agentType} ${tokensText(a.tokens)}`)
    case 'memory_files':
      // Paths only where the engine says the row stays on this machine, as
      // /context itself does; elsewhere where each file was loaded from.
      return topLines(b.memoryFiles, f => f.tokens, f =>
        b.isPersistedOffBox === false
          ? `${f.type}: ${f.path.split(/[\\/]/).slice(-2).join('/')} ${tokensText(f.tokens)}`
          : `${f.type} ${tokensText(f.tokens)}`,
      )
    case 'skills':
      return b.skills
        ? [
            `${b.skills.includedSkills} of ${b.skills.totalSkills} skills listed`,
            ...topLines(b.skills.skillFrontmatter, s => s.tokens, s => `${s.pluginName ? `${s.pluginName}:` : ''}${s.name} ${tokensText(s.tokens)}`),
          ]
        : []
    case 'messages': {
      const m = b.messageBreakdown
      if (!m) return []
      const kinds: [string, number][] = [
        ['Tool calls', m.toolCallTokens],
        ['Tool results', m.toolResultTokens],
        ['Attachments', m.attachmentTokens],
        ['Assistant', m.assistantMessageTokens],
        ['User', m.userMessageTokens],
        ['Redirected context', m.redirectedContextTokens],
        ['Other', m.unattributedTokens],
      ]
      return [
        ...kinds.filter(([, n]) => n > 0).map(([name, n]) => `${name} ${tokensText(n)}`),
        ...(m.toolCallsByType.length > 0 ? ['By tool:'] : []),
        ...topLines(m.toolCallsByType, t => t.callTokens + t.resultTokens, t => `  ${t.name} ${tokensText(t.callTokens + t.resultTokens)}`),
        ...(m.attachmentsByType.length > 0 ? ['Attachments:'] : []),
        ...topLines(m.attachmentsByType, a => a.tokens, a => `  ${named(a)}`),
      ]
    }
    default:
      return []
  }
}

/** The context as the band keeps it, from what `$.session.usage` answered. */
function toContext(u: SessionContextUsage): TempocContext {
  const status = u.tokens === undefined ? 'no response yet' : `${tokensText(u.tokens)} / ${tokensText(u.window)} (${u.percent ?? 0}%)`
  const b = u.breakdown
  if (!b) {
    return {
      tokens: u.tokens ?? null,
      window: u.window,
      percent: u.percent ?? null,
      totalTokens: u.tokens ?? 0,
      autoCompactAt: null,
      autoCompactWindow: null,
      parts: [],
      lines: [`Context ${status}`],
    }
  }
  // What occupies the window. The free space and the compaction reserve are
  // measured against the compaction window, not the whole one, so the band
  // works the free space out itself and marks compaction with a tick.
  const parts: TempocContextPart[] = b.categories
    .filter(c => c.kind === 'used')
    .map(c => {
      const id = c.id ?? c.name
      return { id, name: c.name, tokens: c.tokens, kind: c.kind, lines: partLines(id, b) }
    })
  const deferred = b.categories.filter(c => c.kind === 'deferred' && c.tokens > 0)
  const api = b.apiUsage
  const autoCompactAt = b.isAutoCompactEnabled && b.autoCompactThreshold !== undefined ? b.autoCompactThreshold : null
  return {
    tokens: u.tokens ?? null,
    window: u.window,
    percent: u.percent ?? null,
    totalTokens: b.totalTokens,
    autoCompactAt,
    autoCompactWindow: b.rawMaxTokens,
    parts,
    lines: [
      b.modelLabel ?? b.model,
      `Context ${status}`,
      `Estimated ${tokensText(b.totalTokens)} in use`,
      autoCompactAt === null ? 'Auto-compact off' : `Auto-compact at ${tokensText(autoCompactAt)} (window ${tokensText(b.rawMaxTokens)})`,
      api
        ? `Last response: input ${tokensText(api.input_tokens)}, cache read ${tokensText(api.cache_read_input_tokens)}, cache write ${tokensText(api.cache_creation_input_tokens)}, output ${tokensText(api.output_tokens)}`
        : '',
      b.slashCommands ? `Commands: ${b.slashCommands.includedCommands} of ${b.slashCommands.totalCommands} listed ${tokensText(b.slashCommands.tokens)}` : '',
      ...deferred.map(c => `${c.name} (on demand, outside the window) ${tokensText(c.tokens)}`),
    ].filter(Boolean),
  }
}

/** Measures the session's context window, broken down by a local estimate (no request is sent). */
async function measureContext($: EngineInterface) {
  let usage: SessionContextUsage
  try {
    usage = (await $.session.usage({ breakdown: 'summary' })).context
  } catch {
    // No breakdown here (no session bound): the status line's figures alone.
    usage = (await $.session.usage()).context
  }
  const next = toContext(usage)
  await update($, context, () => next)
}

function svgContext(c: TempocContext, width: number): string {
  const text = (x: number, anchor: string, cls: string, fill: string, s: string) =>
    `<text class="${cls}" x="${x.toFixed(1)}" y="${TEXT_Y}" font-size="${FONT_PX}" text-anchor="${anchor}" fill="${fill}">${esc(s)}</text>`
  const title = (lines: string[]) => (lines.length > 0 ? `<title>${esc(lines.join('\n'))}</title>` : '')
  const share = (n: number) => `${((n / Math.max(1, c.window)) * 100).toFixed(1)}%`
  const partTitle = (p: TempocContextPart) => title([`${p.name} ${tokensText(p.tokens)} (${share(p.tokens)})`, ...p.lines])

  // The share of the whole window (the band's toggle names the row), the bar,
  // the tokens.
  const percent = c.percent ?? (c.parts.length > 0 ? Math.round((c.totalTokens / Math.max(1, c.window)) * 100) : null)
  const usedText = percent === null ? '-' : `${percent}%`
  const tail = `${c.tokens === null ? '-' : tokensText(c.tokens)} / ${tokensText(c.window)}`
  const headW = textPx(usedText)
  const tailW = textPx(tail)
  const barX = headW + PAD_PX
  const barW = Math.max(24, width - barX - PAD_PX - tailW)
  const scale = (n: number) => (Math.max(0, n) / Math.max(1, c.window)) * barW

  // The parts in the engine's order from the bar's start, the free space after
  // them; the bar is the whole window, so its fill is the share in use.
  const spans: { x: number; w: number; t: string; fill?: string }[] = []
  let x = barX
  for (const p of c.parts) {
    if (p.tokens <= 0) continue
    const w = Math.min(scale(p.tokens), barX + barW - x)
    spans.push({ x, w, t: partTitle(p), fill: partColor(p) })
    x += w
  }
  // Without a breakdown, the status line's fill as one part.
  if (c.parts.length === 0 && percent !== null) {
    const w = (clamp(percent) / 100) * barW
    spans.push({ x, w, t: '', fill: PALETTE.accent[0] })
    x += w
  }
  // From where auto-compaction runs to the window's end is hatched: the
  // conversation is compacted before it gets there. The free space is what
  // lies before it.
  const inUse = c.tokens ?? c.totalTokens
  const compactAt = c.autoCompactAt !== null && c.autoCompactAt < c.window ? c.autoCompactAt : null
  const compactX = compactAt === null ? barX + barW : barX + scale(compactAt)
  const freeTokens = Math.max(0, (compactAt ?? c.window) - inUse)
  spans.push({ x, w: Math.max(0, compactX - x), t: title([`Free ${tokensText(freeTokens)} (${share(freeTokens)})`]) })
  let reserve = ''
  if (compactAt !== null) {
    const lines = [
      `Auto-compact at ${tokensText(compactAt)} (${share(compactAt)})`,
      `${tokensText(Math.max(0, compactAt - inUse))} to go`,
      ...(c.autoCompactWindow !== null && c.autoCompactWindow < c.window ? [`Compaction window ${tokensText(c.autoCompactWindow)}`] : []),
    ]
    const x0 = Math.max(x, compactX)
    reserve = `<rect x="${compactX.toFixed(1)}" y="${TRACK_Y}" width="${(barX + barW - compactX).toFixed(1)}" height="${TRACK_H}" fill="url(#hatch)"/>`
    spans.push({ x: x0, w: Math.max(0, barX + barW - x0), t: title(lines) })
  }

  const segments = spans
    .filter(s => s.fill)
    .map(({ x, w, fill }) => `<rect${fill === PALETTE.accent[0] ? ' class="fa"' : ''} x="${x.toFixed(1)}" y="${TRACK_Y}" width="${w.toFixed(1)}" height="${TRACK_H}" fill="${fill}"/>`)
  // The bar is thin: each part's tooltip answers over the line's whole height.
  const hits = spans
    .map(({ x, w, t }) => `<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${HEIGHT_PX}" fill="transparent">${t}</rect>`)
    .join('')

  const body =
    `<defs><clipPath id="bar"><rect x="${barX}" y="${TRACK_Y}" width="${barW.toFixed(1)}" height="${TRACK_H}" rx="3"/></clipPath>` +
    `<pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="k" width="4" height="4" fill="#4b5563"/><rect class="h" width="2" height="4" fill="#9ca3af"/></pattern></defs>` +
    `<g>${title(c.lines)}` +
    text(headW, 'end', 'ua', PALETTE.accent[0], usedText) +
    text(width, 'end', 'm', '#9ca3af', tail) +
    `<rect x="0" y="0" width="${barX}" height="${HEIGHT_PX}" fill="transparent"/>` +
    `<rect x="${(width - tailW).toFixed(1)}" y="0" width="${tailW.toFixed(1)}" height="${HEIGHT_PX}" fill="transparent"/></g>` +
    `<g clip-path="url(#bar)"><rect class="k" x="${barX}" y="${TRACK_Y}" width="${barW.toFixed(1)}" height="${TRACK_H}" fill="#4b5563"/>${reserve}${segments.join('')}</g>` +
    hits

  const light = `.k{fill:#d1d5db}.h{fill:#6b7280}.m{fill:#6b7280}.fa,.ua{fill:${PALETTE.accent[1]}}`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${CONTEXT_HEIGHT_PX}" viewBox="0 0 ${width} ${CONTEXT_HEIGHT_PX}" style="color-scheme: light dark; background: transparent">` +
    `<style>:root{color-scheme: light dark; background: transparent}text{font-family: system-ui, sans-serif; font-variant-numeric: tabular-nums}@media (prefers-color-scheme: light){${light}}</style>${body}</svg>`
  )
}

// Rebuilds the drawing now and schedules the next rebuild. Set by session.start
// (it needs that hook's `$`), called again when a new reading arrives.
let redraw: (() => Promise<void>) | undefined

// What the settings pane's title shows of this copy of the plugin: the version from
// its own manifest ($.plugin carries no version), and "local" when it was not
// installed from a marketplace (a --plugin-dir or hot-reloaded copy), so a
// development copy is told apart from the installed one. Read at session.start.
let versionLabel = ''

async function readVersionLabel($: EngineInterface): Promise<string> {
  let version = ''
  try {
    const manifest = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version?: unknown }
    if (typeof manifest.version === 'string') version = manifest.version
  } catch {
    // No manifest to read: the label says what it can.
  }
  const isInstalled = /[\\/]plugins[\\/]cache[\\/]/.test($.plugin.root)
  return [version && `v${version}`, isInstalled ? '' : 'local'].filter(Boolean).join(' ')
}

/** The saved settings, read leniently: anything missing or malformed keeps its default. */
function readSettings(saved: unknown): TempocSettings {
  const s = (typeof saved === 'object' && saved !== null ? saved : {}) as Partial<Record<string, unknown>>
  const pct = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 && v <= 100 ? v : d)
  const win = (v: unknown, d: TempocThresholds): TempocThresholds => {
    const o = (typeof v === 'object' && v !== null ? v : {}) as Partial<Record<string, unknown>>
    return {
      isEnabled: typeof o.isEnabled === 'boolean' ? o.isEnabled : d.isEnabled,
      warning: pct(o.warning, d.warning),
      danger: pct(o.danger, d.danger),
    }
  }
  return {
    hour5: win(s.hour5, DEFAULT_SETTINGS.hour5),
    day7: win(s.day7, DEFAULT_SETTINGS.day7),
    utilizationWarning: pct(s.utilizationWarning, DEFAULT_SETTINGS.utilizationWarning),
    utilizationDanger: pct(s.utilizationDanger, DEFAULT_SETTINGS.utilizationDanger),
  }
}

async function openSettings($: EngineInterface) {
  await update($, draft, () => null)
  await $.ui.open({ id: SETTINGS_PANE, title: ['TEMPOC', versionLabel].filter(Boolean).join(' '), focus: true, closeOnEscape: true })
}

async function closeSettings($: EngineInterface) {
  await update($, draft, () => null)
  await $.ui.close({ id: SETTINGS_PANE })
}

async function editDraft($: EngineInterface, edit: (d: TempocDraft) => TempocDraft) {
  await update($, draft, d => edit(d ?? toDraft(current)))
}

async function applyDraft($: EngineInterface) {
  const d = await read($, draft)
  if (d === null) return
  const next = fromDraft(d)
  if (next === null) {
    $.ui.toast('TEMPOC: 0-100')
    return
  }
  await saveSettings($, next)
  await update($, draft, () => null)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)

    versionLabel = await readVersionLabel($)
    current = readSettings(await $.store.get(SETTINGS_KEY))
    await update($, settings, () => current)

    const stored = await readStored($)
    if (stored) await update($, windows, () => stored)
    if ((await $.store.get(HIDDEN_KEY)) === true) await update($, isHidden, () => true)
    const savedMode = await $.store.get(MODE_KEY)
    if (savedMode === 'usage' || savedMode === 'context') await update($, mode, () => savedMode)
    await publish($, (await $.session.usage()).rateLimits)

    let timer: Timer | undefined
    redraw = async () => {
      timer?.cancel()
      const t = await $.clock.now()
      const list = await read($, windows)
      await update($, view, () => ({ windows: list, at: t }))
      const wait = untilRedraw(list, t)
      timer = $.clock.after(wait, () => void redraw?.())
    }
    await redraw()
    await measureContext($)

    await $.command.register({ name: 'usage-bar', description: 'Change when the TEMPOC bars turn Warning or Danger color' })

    return result
  })

  on('command.run', { command: 'usage-bar' }, async $ => {
    await openSettings($)
    return { text: 'TEMPOC settings opened.' }
  })

  // The settings: per window, whether to color the bar and the points at which
  // it turns Warning and Danger; then the usage levels that turn any bar. Edits
  // go to the draft as they are typed; Apply saves them all and redraws.
  on('ui.render', { component: 'Pane', requestId: SETTINGS_PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    if (!('Input' in els)) return <Text dimColor>-</Text>
    const { Input, Select } = els

    // One setting per line so the pane stays readable when narrow.
    const d = (await read($, draft)) ?? toDraft(await read($, settings))
    // The label on the left, the control at the pane's right edge in a box of a
    // fixed width, since it otherwise stretches across the pane.
    const row = (key: string, label: unknown, control: unknown, indent = 2, columns = INPUT_COLUMNS) => (
      <Box key={key} flexDirection="row" alignItems="center" justifyContent="space-between" paddingLeft={indent}>
        <Box flexGrow={1}>{label}</Box>
        <Box width={columns} flexShrink={0}>
          {control}
        </Box>
      </Box>
    )
    // Every number is a percent (the windows' thresholds, points of it), so
    // each input carries the sign after it.
    const field = (key: string, label: string, value: string, onChange: (v: string) => void) =>
      row(
        key,
        <Text>{label}</Text>,
        <Box flexDirection="row" alignItems="center" gap={1}>
          {/* A fixed width: an Input otherwise takes its own default width, past the pane's edge. */}
          <Box width={INPUT_COLUMNS} flexShrink={0}>
            <Input key={key} value={value} onInput={onChange} onSubmit={onChange} />
          </Box>
          <Text dimColor>%</Text>
        </Box>,
        2,
        INPUT_COLUMNS + 2,
      )
    const windowBlock = (which: 'hour5' | 'day7', label: string) => {
      const w = d[which]
      const set = (patch: Partial<TempocDraft['hour5']>) =>
        void editDraft($, x => ({ ...x, [which]: { ...x[which], ...patch } }))
      return (
        <Box key={which} flexDirection="column">
          {row(
            `${which}-color`,
            <Text bold>{label}</Text>,
            <Select
              key={`${which}-color`}
              options={ON_OFF}
              value={w.isEnabled ? 'on' : 'off'}
              onSelect={v => set({ isEnabled: v === 'on' })}
            />,
            0,
            SELECT_COLUMNS,
          )}
          {field(`${which}-warning`, 'Warning', w.warning, v => set({ warning: v }))}
          {field(`${which}-danger`, 'Danger', w.danger, v => set({ danger: v }))}
        </Box>
      )
    }
    const setShared = (patch: Partial<Pick<TempocDraft, 'utilizationWarning' | 'utilizationDanger'>>) =>
      void editDraft($, x => ({ ...x, ...patch }))

    return (
      <Box flexDirection="column" gap={1}>
        {windowBlock('hour5', '5h')}
        {windowBlock('day7', '7d')}
        <Box flexDirection="column">
          <Text bold>Utilization Threshold</Text>
          {field('usage-warning', 'Warning', d.utilizationWarning, v => setShared({ utilizationWarning: v }))}
          {field('usage-danger', 'Danger', d.utilizationDanger, v => setShared({ utilizationDanger: v }))}
        </Box>
        <Box flexDirection="row" justifyContent="flex-end" gap={2}>
          <Button key="tempoc-settings-apply" variant="primary" label="Apply" onPress={() => void applyDraft($)} />
          <Button key="tempoc-settings-close" role="dismiss" label="Close" onPress={() => void closeSettings($)} />
        </Box>
      </Box>
    )
  })

  // Submitting a prompt remounts the band on the desktop, and a remounted frame
  // replays its SMIL from the start, as of the last rebuild. Rebuilding here
  // keeps that start current; the remount blinks either way.
  on('prompt.submit', async ($, e, next) => {
    await redraw?.()
    return next(e)
  })

  // Switching to another session detaches the desktop from this one, and
  // switching back attaches it again before the band is drawn. The band then
  // remounts and its SMIL replays from the last rebuild, up to an hour stale,
  // so rebuilding here keeps it current, as prompt.submit does. The reading is
  // taken from the store, where whichever session last got a response left
  // it, so usage spent in the session just left shows here too.
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    const stored = await readStored($)
    if (stored) await update($, windows, () => stored)
    await redraw?.()
    await measureContext($)
    return result
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) {
      await publish($, e.rateLimits)
      await redraw?.()
    }
    if (e.changed.includes('context')) await measureContext($)
    return next(e)
  })

  // The bars sit in the band above the prompt: the only site that draws an Svg.
  // The band's close button hides it; the status bar then offers it back.
  //
  // The drawing is built from `view`, the windows and the moment of the last
  // rebuild, not from the clock: the band redraws for its own reasons too (a
  // turn starting or ending), and an unchanged source keeps the frame from
  // reloading. A rebuild sets both at once, so a new reading reloads it once.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { windows: list, at } = await read($, view)
    const ctx = await read($, context)
    if (e.props.hasSurvey || (list.length === 0 && !ctx) || (await read($, isHidden))) return next(e)

    const els = $.ui.resolve(e)
    if (!('Svg' in els)) return next(e)

    const { Box, Button } = els

    // The row the toggle asks for, or the other when that one has nothing yet.
    const wanted = await read($, mode)
    const shown: TempocMode = (wanted === 'context' && ctx) || list.length === 0 ? 'context' : 'usage'

    // An interactive Svg sits in a frame of its own, which does not stretch to
    // the band: it needs a width in pixels. The band reports its width in cells
    // of the surface's code font, so the width is those cells at CELL_PX each,
    // less the buttons' pixels. Should it still overflow, the Svg's box shrinks
    // below it (minWidth 0) and clips the bars. The close Button stays a direct
    // child of the row, where the desktop draws a role="dismiss" Button as the
    // band's own close control (inside a Box of ours it is a boxed button). The
    // desktop then lays the row's other children out in a container of its own
    // that wraps, so the toggle, the Svg and the gear go in one Box of ours,
    // which keeps them on one line.
    const width = Math.max(200, Math.round(e.props.bodyColumns * CELL_PX - BUTTONS_PX - TOGGLE_PX))

    return (
      <Box flexDirection="row" flexWrap="nowrap" alignItems="center">
        <Box flexDirection="row" flexWrap="nowrap" alignItems="center" flexGrow={1} flexShrink={1} minWidth={0}>
          <Box flexShrink={0}>
            <Button key="tempoc-mode" plain dimColor label={SWITCH_ICON} onPress={() => void toggleMode($)} />
          </Box>
          <Box flexGrow={1} flexShrink={1} minWidth={0} overflow="hidden" alignSelf="center">
            {shown === 'context' && ctx ? (
              <els.Svg
                source={svgContext(ctx, width)}
                alt={ctx.lines.join(' / ')}
                width={width}
                height={CONTEXT_HEIGHT_PX}
                isInteractive
              />
            ) : (
              <els.Svg
                source={svgBars(list, at, width)}
                alt={list.map(w => describe(w, at).detail).join(' / ')}
                width={width}
                height={HEIGHT_PX}
                isInteractive
              />
            )}
          </Box>
          <Box flexShrink={0} marginRight={-1}>
            <Button
              key="tempoc-gear"
              plain
              dimColor
              label={GEAR_ICON}
              onPress={() => void openSettings($)}
            />
          </Box>
        </Box>
        <Button key="tempoc-hide" role="dismiss" label="×" onPress={() => setHidden($, true)} />
      </Box>
    )
  })

  // While the band is closed, the status bar carries one button to reopen it.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (!(await read($, isHidden)) || ((await read($, windows)).length === 0 && !(await read($, context)))) return next(e)

    const { Box, Text, Button } = $.ui.resolve(e)
    const reopen = (
      <Button key="tempoc-show" plain dimColor label={SHOW_ICON} onPress={() => setHidden($, false)} />
    )
    if (e.props.modes.length === 0) return reopen
    return (
      <Box flexDirection="row">
        <Text dimColor>{e.props.modes.join(' & ')}</Text>
        {reopen}
      </Box>
    )
  })
}
