/** One usage window as the last API response reported it. */
export type TempocWindow = {
  /** `five_hour`, `seven_day`, or a gateway's `spend_limit`. */
  kind: string
  /** Amount used, 0 to 100. */
  percentUsed: number
  /** When the window resets, epoch milliseconds; null when unknown. */
  resetsAt: number | null
}

/**
 * What the band draws: the windows and the moment they are drawn against, set
 * together so that one new reading redraws (and reloads the Svg) once.
 */
export type TempocView = {
  windows: TempocWindow[]
  /** Epoch milliseconds the drawing is built against. */
  at: number
}

/** When one window's bar turns Warning or Danger color. */
export type TempocThresholds = {
  isEnabled: boolean
  /** Points by which usage must exceed elapsed time. */
  warning: number
  danger: number
}

/** The color settings, the same items and defaults as the extension's and the desktop app's. */
export type TempocSettings = {
  hour5: TempocThresholds
  day7: TempocThresholds
  /** Usage percent that turns any bar, whatever the elapsed time. */
  utilizationWarning: number
  utilizationDanger: number
}

/** The settings pane's edits before Apply: numbers as typed. */
export type TempocDraft = {
  hour5: { isEnabled: boolean; warning: string; danger: string }
  day7: { isEnabled: boolean; warning: string; danger: string }
  utilizationWarning: string
  utilizationDanger: string
}

/** One row of the context window's breakdown, as /context lists it. */
export type TempocContextPart = {
  /** The engine's category id (`messages`, `free_space`), or its name where it sends none. */
  id: string
  name: string
  tokens: number
  /** `used`: only what occupies the window is kept. */
  kind: string
  /** What the row holds, itemized, for its tooltip. */
  lines: string[]
}

/** The context window as the band draws it: the status line's figures and /context's breakdown. */
export type TempocContext = {
  /** Input tokens of the last response (the status line's); null before one. */
  tokens: number | null
  /** The model's context window, in tokens. */
  window: number
  /** `tokens` over `window`, 0 to 100; null before a response. */
  percent: number | null
  /** The breakdown's estimated total. */
  totalTokens: number
  /** The tokens at which auto-compaction runs; null when it is off or unknown. */
  autoCompactAt: number | null
  /** The window compaction measures against, which may be smaller than `window`; null without a breakdown. */
  autoCompactWindow: number | null
  /** What occupies the window, by /context's categories in the engine's order; empty when none could be computed. */
  parts: TempocContextPart[]
  /** Figures about the whole window, for the row's tooltip. */
  lines: string[]
}

/** Which row the band shows: the usage windows or the context window. */
export type TempocMode = 'usage' | 'context'

declare module 'claude-code' {
  interface PluginState {
    'usage-bar': {
      windows: TempocWindow[]
      view: TempocView
      settings: TempocSettings
      /** The pane's edits since it opened or last applied; null while untouched. */
      draft: TempocDraft | null
      /** True while the person has closed the bars; the status bar offers them back. */
      isHidden: boolean
      /** The session's context window, measured after each response; null until the first measurement. */
      context: TempocContext | null
      /** Which row the band shows, switched by the toggle at its start. */
      mode: TempocMode
    }
  }
}
