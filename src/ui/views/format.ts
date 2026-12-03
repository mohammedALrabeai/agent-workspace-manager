/**
 * Presentation helpers shared by the views and the status bar:
 *  - locale-aware times through Intl (plural rules follow the VS Code display language);
 *  - safe rendering of untrusted data (labels from the registry, titles and previews from transcripts,
 *    paths and values from settings or the CLI) in tree labels, status bar text and Markdown tooltips;
 *  - account colours as theme colours (DESIGN_SYSTEM.md: never hex values, so every theme works).
 */
import * as vscode from 'vscode';

import type { AccountColor } from '../../domain/account';
import type { Clock } from '../../shared/clock';
import { joinFacts, justNow } from '../messages/views';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Formats ISO timestamps relative to the injected clock ("2 hours ago") or absolutely. */
export class TimeFormatter {
  private readonly relative: Intl.RelativeTimeFormat;
  private readonly absolute: Intl.DateTimeFormat;

  constructor(
    locale: string,
    private readonly clock: Clock,
  ) {
    const resolved = supportedLocale(locale);
    this.relative = new Intl.RelativeTimeFormat(resolved, { numeric: 'auto' });
    this.absolute = new Intl.DateTimeFormat(resolved, { dateStyle: 'medium', timeStyle: 'short' });
  }

  /** Undefined for missing or unparsable timestamps; future times (clock skew) read "just now". */
  relativeTime(iso: string | undefined): string | undefined {
    const time = parseTime(iso);
    if (time === undefined) return undefined;
    const elapsed = this.clock.now().getTime() - time;
    if (elapsed < 45 * SECOND) return justNow();
    if (elapsed < 45 * MINUTE) return this.relative.format(-Math.round(elapsed / MINUTE), 'minute');
    if (elapsed < 22 * HOUR) return this.relative.format(-Math.round(elapsed / HOUR), 'hour');
    if (elapsed < 26 * DAY) return this.relative.format(-Math.round(elapsed / DAY), 'day');
    if (elapsed < 320 * DAY) {
      return this.relative.format(-Math.round(elapsed / (30 * DAY)), 'month');
    }
    return this.relative.format(-Math.round(elapsed / (365 * DAY)), 'year');
  }

  absoluteTime(iso: string | undefined): string | undefined {
    const time = parseTime(iso);
    return time === undefined ? undefined : this.absolute.format(new Date(time));
  }
}

/** Name of a display language in that language ("العربية" for "ar"), else the code itself. */
export function languageName(language: string): string {
  try {
    return new Intl.DisplayNames([language], { type: 'language' }).of(language) ?? language;
  } catch {
    return language;
  }
}

function parseTime(iso: string | undefined): number | undefined {
  if (iso === undefined) return undefined;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : time;
}

/** The display language when Intl supports it, else English (e.g. the pseudo language qps-ploc). */
function supportedLocale(locale: string): string {
  try {
    return Intl.RelativeTimeFormat.supportedLocalesOf([locale]).length > 0 ? locale : 'en';
  } catch {
    return 'en';
  }
}

// ------------------------------------------------------------------------------------------------
// Untrusted text
// ------------------------------------------------------------------------------------------------

/**
 * C0/C1 controls, line/paragraph separators and bidirectional controls (Trojan Source class). Data is
 * displayed as data: these characters are never passed through into labels or tooltips.
 */
// eslint-disable-next-line no-control-regex -- removing control characters is the purpose of this pattern
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

export const MAX_DISPLAY_LENGTH = 160;

/** Single-line, control-free text, shortened (by code points) with an ellipsis. */
export function plainText(value: string, maxLength = MAX_DISPLAY_LENGTH): string {
  const cleaned = value.replace(CONTROL_OR_BIDI, ' ').replace(/\s+/g, ' ').trim();
  const codePoints = Array.from(cleaned);
  return codePoints.length > maxLength
    ? `${codePoints.slice(0, Math.max(1, maxLength - 1)).join('')}…`
    : cleaned;
}

/** Every ASCII punctuation character that Markdown (CommonMark/GFM) gives a meaning. */
const MARKDOWN_SPECIAL = /[\\`*_{}[\]()<>#+\-.!|~&:$"'=]/g;

/**
 * Text that renders literally inside a Markdown string: no links, emphasis, HTML, headings, lists,
 * autolinks or theme icons can be smuggled in through data.
 */
export function escapeMarkdown(value: string): string {
  return plainText(value, Number.MAX_SAFE_INTEGER).replace(MARKDOWN_SPECIAL, '\\$&');
}

/** Status bar text: `$(icon)` syntax inside data is shown literally, never as an icon. */
export function escapeIcons(value: string): string {
  return value.replace(/\$\(/g, '\\$(');
}

/** First block of a session id, enough to tell sessions apart in a list. */
export function shortId(id: string): string {
  return id.slice(0, 8);
}

// ------------------------------------------------------------------------------------------------
// Markdown tooltips
// ------------------------------------------------------------------------------------------------

export interface CommandLink {
  readonly label: string;
  readonly command: string;
  /** JSON-serializable arguments (ids only). */
  readonly args?: readonly unknown[];
}

/**
 * Builds Markdown tooltips from plain-text lines. Every line is escaped as a whole (localized
 * templates included), so only the structure added here (bold title, bullet lists, separators and our
 * own command links) is Markdown. Links are enabled through `isTrusted.enabledCommands` only.
 */
export class TooltipBuilder {
  private readonly blocks: string[] = [];
  private readonly commands = new Set<string>();

  title(text: string): this {
    this.blocks.push(`**${escapeMarkdown(text)}**`);
    return this;
  }

  line(text: string | undefined): this {
    if (text !== undefined && text !== '') this.blocks.push(escapeMarkdown(text));
    return this;
  }

  bullets(items: readonly string[]): this {
    if (items.length > 0)
      this.blocks.push(items.map((item) => `- ${escapeMarkdown(item)}`).join('\n'));
    return this;
  }

  separator(): this {
    this.blocks.push('---');
    return this;
  }

  links(links: readonly CommandLink[]): this {
    if (links.length === 0) return this;
    const rendered = links.map((link) => {
      this.commands.add(link.command);
      return `[${escapeMarkdown(link.label)}](${commandUri(link)})`;
    });
    this.blocks.push(joinFacts(rendered));
    return this;
  }

  build(): vscode.MarkdownString {
    const markdown = new vscode.MarkdownString(this.blocks.join('\n\n'));
    markdown.supportThemeIcons = false;
    markdown.isTrusted = this.commands.size > 0 ? { enabledCommands: [...this.commands] } : false;
    return markdown;
  }
}

function commandUri(link: CommandLink): string {
  if (link.args === undefined || link.args.length === 0) return `command:${link.command}`;
  return `command:${link.command}?${encodeURIComponent(JSON.stringify(link.args))}`;
}

// ------------------------------------------------------------------------------------------------
// Icons
// ------------------------------------------------------------------------------------------------

const ACCOUNT_THEME_COLORS: Readonly<Record<AccountColor, string>> = {
  blue: 'terminal.ansiBlue',
  green: 'terminal.ansiGreen',
  yellow: 'terminal.ansiYellow',
  orange: 'charts.orange',
  red: 'terminal.ansiRed',
  purple: 'charts.purple',
  magenta: 'terminal.ansiMagenta',
  cyan: 'terminal.ansiCyan',
  gray: 'disabledForeground',
};

export function accountThemeColorId(color: AccountColor): string {
  return ACCOUNT_THEME_COLORS[color];
}

/** A codicon tinted with the account colour (state is always repeated in text). */
export function accountIcon(iconId: string, color: AccountColor | undefined): vscode.ThemeIcon {
  return color === undefined
    ? new vscode.ThemeIcon(iconId)
    : new vscode.ThemeIcon(iconId, new vscode.ThemeColor(accountThemeColorId(color)));
}
