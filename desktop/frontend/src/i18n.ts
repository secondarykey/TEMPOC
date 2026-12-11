// UI language and date/time locale for the desktop app.
//
// Claude officially supports a fixed set of BCP-47 locales that always carry
// a region subtag (en-US, ja-JP, ...). TEMPOC stores and resolves those same
// codes internally so the supported list can later grow to the full official
// set without touching the settings model. One resolved code drives both the
// UI strings and every Intl date/duration formatter, so the interface language
// and the date format can never disagree.
//
// The translations themselves live in per-locale JSON files under ./locales,
// so a new language is added by dropping in a JSON file (and listing its code
// in SUPPORTED_LOCALES) without touching this logic. Parameterised messages
// are stored as templates with {token} placeholders; this module wraps them in
// typed functions (the `Messages` type below) so callers keep a compile-time
// checked API instead of poking raw strings.

import enUS from './locales/en-US.json';
import jaJP from './locales/ja-JP.json';
import frFR from './locales/fr-FR.json';
import deDE from './locales/de-DE.json';
import hiIN from './locales/hi-IN.json';
import idID from './locales/id-ID.json';
import itIT from './locales/it-IT.json';
import koKR from './locales/ko-KR.json';
import ptBR from './locales/pt-BR.json';
import es419 from './locales/es-419.json';
import esES from './locales/es-ES.json';

export const SUPPORTED_LOCALES = [
  'en-US',
  'ja-JP',
  'fr-FR',
  'de-DE',
  'hi-IN',
  'id-ID',
  'it-IT',
  'ko-KR',
  'pt-BR',
  'es-419',
  'es-ES',
] as const;
export type LocaleCode = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: LocaleCode = 'en-US';

// Resolve the locale setting ("" = auto → navigator.language) onto a
// supported code: exact match first, then primary-language match
// (e.g. "ja" → "ja-JP", "en-GB" → "en-US"), else the default.
export function resolveLocale(setting: string): LocaleCode {
  const wanted = (setting || navigator.language || DEFAULT_LOCALE).toLowerCase();
  const exact = SUPPORTED_LOCALES.find((l) => l.toLowerCase() === wanted);
  if (exact) return exact;
  const lang = wanted.split('-')[0];
  return SUPPORTED_LOCALES.find((l) => l.split('-')[0] === lang) ?? DEFAULT_LOCALE;
}

// Shape of a locale's JSON resource. Each JSON file is assigned to this type
// below, so a missing or mistyped key fails the build rather than showing a
// blank/undefined string at runtime. Plain values are finished strings;
// `updated`/`usage`/`elapsed`/`resetsAt`/`remaining` are {token} templates;
// and `durationUnits`/`ago` are the data the two Intl fallbacks assemble from.
type PluralForms = { one: string; other: string };
type RawMessages = {
  settings: string;
  refreshUsage: string;
  refresh: string;
  updated: string;
  updatedTooltip: string;
  alwaysOnTop: string;
  alwaysOnTopOn: string;
  alwaysOnTopOff: string;
  minimise: string;
  close: string;
  // Tray menu only (sent to Go on tempoc:tray-labels with refresh/settings).
  quit: string;
  showHide: string;

  loginRequired: string;
  loginToClaude: string;
  waitingForUsage: string;
  // Shown when claude.ai can't be read (outage / HTTP error / network
  // failure) — paired with `retry`, and never replacing the figures already
  // on screen, which are still the last known values.
  fetchError: string;
  // Shown in the same place when nothing reported a failure but the figures
  // simply stopped being refreshed — a safety net for a failure path that
  // never reaches us (see App.tsx's `stale`).
  staleUsage: string;
  retry: string;
  currentSession: string;
  weeklyLimit: string;
  weeklyScopedFallback: string;
  // Names claude.ai's "Usage credits" both as a bar label (with the amounts
  // appended by App.tsx) and as the settings section heading — the two would
  // read identically, so they share one key.
  creditsLabel: string;
  usage: string;
  elapsed: string;
  resetsAt: string;
  remaining: string;
  notStarted: string;

  durationUnits: { day: string; hour: string; minute: string; second: string };
  justNow: string;
  ago: { second: PluralForms; minute: PluralForms; hour: PluralForms; day: PluralForms };

  settingsTitle: string;
  sectionGeneral: string;
  theme: string;
  themeSystem: string;
  themeLight: string;
  themeDark: string;
  sizeMode: string;
  sizeNormal: string;
  sizeSmall: string;
  sizeCompact: string;
  transparentWindow: string;
  // Label of the hideFromTaskbar setting, worded by what the user gets (the
  // window lives in the tray) rather than by what is taken away.
  useSystemTray: string;
  autoRefresh: string;
  minutesUnit: string;
  nextLaunchNote: string;
  sectionFormatting: string;
  language: string;
  languageAuto: string;
  durationStyle: string;
  durationNarrow: string;
  durationShort: string;
  durationLong: string;
  decimalPlaces: string;
  percentFormat: string;
  // Keys the extension's options page uses but this app does not are
  // deliberately absent: this type is the desktop's list of what it reads, and
  // scripts/locale_impact.py derives from it whether a locale change is worth
  // a desktop release. Listing a foreign key here would make every shared
  // wording change look like one. The extension's own keys are checked for
  // existence by scripts/sync_locales.py instead.
  sectionHour5: string;
  sectionDay7: string;
  sectionWeeklyScoped: string;
  show: string;
  showRemaining: string;
  // Usage credits only: hold the bar back until a plan limit is exhausted.
  showOnlyWhenNeeded: string;
  showOnlyWhenNeededHelp: string;
  colorThreshold: string;
  labelField: string;
  // Shown in place of nothing when a window's section is present but inert
  // (claude.ai isn't reporting that window right now).
  sectionUnavailable: string;
  sectionUtilization: string;
  utilizationHelp: string;
  warning: string;
  danger: string;
  interceptorTitle: string;
  interceptorDesc: string;
  toggle: string;
  apply: string;
};

// The API callers use. Same as the plain strings in RawMessages, except the
// parameterised entries are exposed as functions that fill in their template.
export type Messages = Omit<
  RawMessages,
  'updated' | 'usage' | 'elapsed' | 'resetsAt' | 'remaining' | 'durationUnits' | 'ago'
> & {
  updated: (when: string) => string;
  usage: (pct: string) => string;
  elapsed: (pct: string) => string;
  resetsAt: (date: string) => string;
  remaining: (remain: string) => string;
  // Fallbacks for when Intl.DurationFormat / Intl.RelativeTimeFormat are
  // unavailable in the WebView; assembled from durationUnits / ago.
  durationFallback: (days: number, hours: number, minutes: number, seconds: number) => string;
  agoFallback: (value: number, unit: keyof RawMessages['ago']) => string;
};

// Replace every {key} in `template` with params[key].
function interpolate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => String(params[key] ?? ''));
}

// Wrap a RawMessages (a locale's JSON) in the function-bearing Messages API.
function build(raw: RawMessages): Messages {
  const { updated, usage, elapsed, resetsAt, remaining, durationUnits, ago, ...plain } = raw;
  return {
    ...plain,
    updated: (when) => interpolate(updated, { when }),
    usage: (pct) => interpolate(usage, { pct }),
    elapsed: (pct) => interpolate(elapsed, { pct }),
    resetsAt: (date) => interpolate(resetsAt, { date }),
    remaining: (remain) => interpolate(remaining, { remain }),
    durationFallback: (days, hours, minutes, seconds) => {
      // Under a minute the caller counts down in seconds, so show that alone
      // rather than a permanent "0m".
      if (!days && !hours && !minutes) return `${seconds}${durationUnits.second}`;
      const parts: string[] = [];
      if (days) parts.push(`${days}${durationUnits.day}`);
      if (days || hours) parts.push(`${hours}${durationUnits.hour}`);
      parts.push(`${minutes}${durationUnits.minute}`);
      return parts.join(' ');
    },
    agoFallback: (value, unit) => {
      const forms = ago[unit];
      return interpolate(value === 1 ? forms.one : forms.other, { value });
    },
  };
}

const MESSAGES: Record<LocaleCode, Messages> = {
  'en-US': build(enUS),
  'ja-JP': build(jaJP),
  'fr-FR': build(frFR),
  'de-DE': build(deDE),
  'hi-IN': build(hiIN),
  'id-ID': build(idID),
  'it-IT': build(itIT),
  'ko-KR': build(koKR),
  'pt-BR': build(ptBR),
  'es-419': build(es419),
  'es-ES': build(esES),
};

export function getMessages(locale: LocaleCode): Messages {
  return MESSAGES[locale];
}
