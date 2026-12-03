/**
 * Input validation for every value that crosses a trust boundary (user input, registry content,
 * settings, CLI output). Validators either return a normalized value or throw AWM-VAL-001 with a
 * machine-readable reason (never echoing the offending value into error details).
 */
import { posix, win32 } from 'node:path';
import { AwmError } from '../../core/errors';
import { ACCOUNT_COLORS, MAX_LABEL_LENGTH, type AccountColor } from '../../domain/account';
import { isUuid } from '../../shared/clock';

/** C0/C1 controls and Unicode bidi overrides/isolates ("Trojan Source" spoofing). */
// eslint-disable-next-line no-control-regex -- matching control characters is the purpose of this pattern
const FORBIDDEN_LABEL_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

function invalid(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

/** True when text contains no C0/C1 control characters and no bidi override/isolate/mark characters. */
export function isSafeDisplayText(value: string): boolean {
  return !FORBIDDEN_LABEL_CHARS.test(value);
}

/** Account labels: NFC, trimmed, collapsed whitespace, 1..MAX_LABEL_LENGTH characters, no controls. */
export function validateLabel(input: string): string {
  const label = input.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!label) throw invalid('label', 'empty');
  if (FORBIDDEN_LABEL_CHARS.test(label)) throw invalid('label', 'control-characters');
  if ([...label].length > MAX_LABEL_LENGTH) throw invalid('label', 'too-long');
  return label;
}

export function isAccountColor(value: unknown): value is AccountColor {
  return typeof value === 'string' && (ACCOUNT_COLORS as readonly string[]).includes(value);
}

/** Session ids are UUIDs (file names); anything else is rejected before touching the file system. */
export function validateSessionId(id: string): string {
  if (!isUuid(id)) throw invalid('sessionId', 'not-a-uuid');
  return id.toLowerCase();
}

/**
 * ASCII folder-name slug derived from a label (e.g. "Client A" -> "client-a"). Labels without ASCII
 * letters/digits (e.g. Arabic) fall back to "account", because short ASCII paths are the safest choice
 * for Claude Code's folder naming on every platform.
 */
export function slugify(label: string): string {
  const slug = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug || 'account';
}

/** Appends -2, -3, ... until the slug is not taken (comparison is case-insensitive). */
export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base}-${i}`;
    if (!lower.has(candidate.toLowerCase())) return candidate;
  }
  throw invalid('slug', 'exhausted');
}

/**
 * Absolute path supplied by the user/registry/settings. Rejects empty values, NUL bytes, "~" prefixes
 * and relative paths. Returns the NFC form (Claude Code NFC-normalizes CLAUDE_CONFIG_DIR itself), otherwise
 * unchanged: no realpath, no trailing-separator removal (ADR-0009 exact strings).
 */
export function validateAbsolutePath(
  input: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (typeof input !== 'string' || input.length === 0) throw invalid('path', 'empty');
  if (input.includes('\0')) throw invalid('path', 'nul-byte');
  if (input.startsWith('~')) throw invalid('path', 'tilde');
  const value = input.normalize('NFC');
  const isAbsolute =
    platform === 'win32'
      ? win32.isAbsolute(value) && /^([a-zA-Z]:[\\/]|\\\\)/.test(value)
      : posix.isAbsolute(value);
  if (!isAbsolute) throw invalid('path', 'relative');
  return value;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function validateEnvVarName(name: string): string {
  if (!ENV_NAME.test(name)) throw invalid('environmentVariable', 'invalid-name');
  return name;
}
