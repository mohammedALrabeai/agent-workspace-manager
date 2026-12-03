/**
 * Display helpers for values that come from files, settings, the CLI or other extensions. Such values are
 * DATA: before they are placed in a notification, dialog or quick pick they are reduced to plain text so
 * they cannot form links ("[text](command:...)" is rendered by notifications), codicons ("$(name)") or
 * spoofed text direction. Dates and sizes are formatted with the display language of VS Code.
 */

/** C0/C1 controls and Unicode bidi marks/embeddings/overrides/isolates. */
// eslint-disable-next-line no-control-regex -- removing control characters is the purpose of this pattern
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export const MAX_DISPLAY_LENGTH = 200;

/** Plain, single-line text without link brackets or codicon syntax, cut to `maxLength` characters. */
export function plain(value: string, maxLength = MAX_DISPLAY_LENGTH): string {
  const text = String(value)
    .normalize('NFC')
    .replace(UNSAFE_CHARACTERS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/\$\(/g, '$ (');
  const characters = Array.from(text);
  return characters.length <= maxLength ? text : `${characters.slice(0, maxLength - 1).join('')}…`;
}

/** Locale for Intl formatters; falls back to English when VS Code reports an unknown tag. */
export function displayLocale(language: string): string {
  try {
    return Intl.getCanonicalLocales(language)[0] ?? 'en';
  } catch {
    return 'en';
  }
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

const UNITS: ReadonlyArray<{ readonly unit: Intl.RelativeTimeFormatUnit; readonly ms: number }> = [
  { unit: 'year', ms: YEAR },
  { unit: 'month', ms: MONTH },
  { unit: 'day', ms: DAY },
  { unit: 'hour', ms: HOUR },
  { unit: 'minute', ms: MINUTE },
];

/** "2 hours ago", "in 3 days", "now" in the display language; undefined for an unreadable timestamp. */
export function relativeTime(
  iso: string | undefined,
  now: Date,
  language: string,
): string | undefined {
  const then = iso === undefined ? Number.NaN : Date.parse(iso);
  if (Number.isNaN(then)) return undefined;
  const delta = then - now.getTime();
  const format = new Intl.RelativeTimeFormat(displayLocale(language), { numeric: 'auto' });
  const match = UNITS.find((entry) => Math.abs(delta) >= entry.ms);
  return match === undefined
    ? format.format(Math.round(delta / SECOND), 'second')
    : format.format(Math.round(delta / match.ms), match.unit);
}

/** Absolute date and time in the display language; undefined for an unreadable timestamp. */
export function absoluteTime(iso: string | undefined, language: string): string | undefined {
  const then = iso === undefined ? Number.NaN : Date.parse(iso);
  if (Number.isNaN(then)) return undefined;
  return new Intl.DateTimeFormat(displayLocale(language), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(then));
}

const SIZE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

/** "512 bytes", "3.4 MB" in the display language. */
export function formatBytes(bytes: number, language: string): string {
  let value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let index = 0;
  while (value >= 1024 && index < SIZE_UNITS.length - 1) {
    value /= 1024;
    index += 1;
  }
  return new Intl.NumberFormat(displayLocale(language), {
    style: 'unit',
    unit: SIZE_UNITS[index],
    unitDisplay: index === 0 ? 'long' : 'short',
    maximumFractionDigits: index === 0 ? 0 : 1,
  }).format(value);
}

/** Joins display values with the list format of the display language ("A, B and C"). */
export function formatList(values: readonly string[], language: string): string {
  return new Intl.ListFormat(displayLocale(language), {
    style: 'long',
    type: 'conjunction',
  }).format(values);
}
