/**
 * Model of the official extension's `claudeCode.environmentVariables` setting (ADR-0010): an array of
 * `{ name, value }` objects added to the environment of every Claude process the panel starts. Pure.
 *
 *  - Parsing is strict: only "not set" (undefined) or an array of plain objects whose `name` and `value`
 *    are strings is understood. Anything else is malformed and must never be overwritten.
 *  - CLAUDE_CONFIG_DIR is matched by name, case-insensitively on Windows (environment names are
 *    case-insensitive there). When several entries match, the last one is effective, because later
 *    entries overwrite earlier ones when the environment is assembled.
 *  - Merges change ONLY the CLAUDE_CONFIG_DIR entries: every other entry is kept exactly (order,
 *    spelling and any extra properties).
 */
import { CONFIG_DIR_VARIABLE } from '../../adapters/claude/cli/environment';
import type { PlatformId } from '../../adapters/platforms/types';
import { isJsonValue } from './settings-transaction';

export interface EnvironmentEntry {
  readonly name: string;
  readonly value: string;
}

export type ParsedEnvironmentEntries =
  /** The setting is not set in the User/Profile scope. */
  | { readonly kind: 'unset' }
  | { readonly kind: 'entries'; readonly entries: readonly EnvironmentEntry[] }
  | { readonly kind: 'malformed' };

const UNSET: ParsedEnvironmentEntries = Object.freeze({ kind: 'unset' });
const MALFORMED: ParsedEnvironmentEntries = Object.freeze({ kind: 'malformed' });

function isEntry(value: unknown): value is EnvironmentEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const candidate = value as { readonly name?: unknown; readonly value?: unknown };
  return (
    typeof candidate.name === 'string' && typeof candidate.value === 'string' && isJsonValue(value)
  );
}

export function parseEnvironmentEntries(value: unknown): ParsedEnvironmentEntries {
  if (value === undefined) return UNSET;
  if (!Array.isArray(value)) return MALFORMED;
  const items: readonly unknown[] = value;
  if (!items.every(isEntry)) return MALFORMED;
  return { kind: 'entries', entries: items };
}

/** Entries of a parsed value ([] when unset or malformed). */
export function entriesOf(parsed: ParsedEnvironmentEntries): readonly EnvironmentEntry[] {
  return parsed.kind === 'entries' ? parsed.entries : [];
}

export function isConfigDirName(name: string, platform: PlatformId): boolean {
  return platform === 'win32'
    ? name.toUpperCase() === CONFIG_DIR_VARIABLE
    : name === CONFIG_DIR_VARIABLE;
}

/** Value of the effective (last) CLAUDE_CONFIG_DIR entry, if any. */
export function configDirEntryValue(
  entries: readonly EnvironmentEntry[],
  platform: PlatformId,
): string | undefined {
  let value: string | undefined;
  for (const entry of entries) {
    if (isConfigDirName(entry.name, platform)) value = entry.value;
  }
  return value;
}

/**
 * New setting value: `entries` without any CLAUDE_CONFIG_DIR entry, with `replacement` inserted where
 * the first removed entry was (appended when there was none). An empty result removes the setting
 * (its default is an empty list), unless the current value already is an empty list.
 */
export function replaceConfigDirEntries(
  entries: readonly EnvironmentEntry[],
  replacement: readonly EnvironmentEntry[],
  currentValue: unknown,
  platform: PlatformId,
): readonly EnvironmentEntry[] | undefined {
  const next: EnvironmentEntry[] = [];
  let inserted = false;
  for (const entry of entries) {
    if (!isConfigDirName(entry.name, platform)) {
      next.push(entry);
    } else if (!inserted) {
      next.push(...replacement);
      inserted = true;
    }
  }
  if (!inserted) next.push(...replacement);
  if (next.length > 0) return next;
  return Array.isArray(currentValue) && currentValue.length === 0 ? [] : undefined;
}

/** Value that makes the panel use `configDir` (exact string), or the default account (undefined). */
export function withConfigDir(
  entries: readonly EnvironmentEntry[],
  configDir: string | undefined,
  currentValue: unknown,
  platform: PlatformId,
): readonly EnvironmentEntry[] | undefined {
  const replacement =
    configDir === undefined ? [] : [{ name: CONFIG_DIR_VARIABLE, value: configDir }];
  return replaceConfigDirEntries(entries, replacement, currentValue, platform);
}

/** Value of a variable in an inherited environment (names are case-insensitive on Windows). */
export function environmentValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: PlatformId,
): string | undefined {
  if (platform !== 'win32') {
    const value = Object.hasOwn(env, name) ? env[name] : undefined;
    return typeof value === 'string' ? value : undefined;
  }
  const wanted = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === wanted && typeof value === 'string') return value;
  }
  return undefined;
}
