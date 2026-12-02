/**
 * Tolerant parser of `claude auth status --json` (ADR-0012; CLAUDE_CODE_INTEGRATION.md §4;
 * COMPATIBILITY_LIMITATIONS.md §8 V2/V3):
 *  - ANSI/VT sequences are removed first (Windows screen-reader mode appends ESC[2G, #113207);
 *  - the first balanced JSON object is extracted with string-aware brace matching and JSON.parse'd;
 *  - known fields are validated by type (null and empty strings count as absent), unknown keys are
 *    ignored, and only own properties are read, so keys such as "__proto__" can never pollute objects;
 *  - exit code and `loggedIn` must agree (0 = signed in, 1 = signed out); anything else is 'unparseable'.
 * The raw output is never logged or returned.
 */
import type { AccountIdentity } from '../../../domain/account';
import { stripAnsi } from '../../../infrastructure/process';
import type { AuthMethod, AuthStatus, AuthStatusResult } from '../types';

/** Larger inputs are refused unread (the runner caps output at 256 KiB, so this is defence in depth). */
export const MAX_AUTH_STATUS_OUTPUT_CHARS = 1024 * 1024;
/** Brace-delimited regions tried before giving up (bounds the work on hostile output). */
const MAX_OBJECT_CANDIDATES = 8;

const KNOWN_AUTH_METHODS: ReadonlySet<string> = new Set<AuthMethod>([
  'none',
  'claude.ai',
  'oauth_token',
  'api_key',
  'api_key_helper',
  'third_party',
]);

const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;

type JsonObject = Readonly<Record<string, unknown>>;

/** Index of the brace that closes the object opened at `start`, or undefined when it never closes. */
function findClosingBrace(text: string, start: number): number | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (inString) {
      if (escaped) escaped = false;
      else if (code === BACKSLASH) escaped = true;
      else if (code === QUOTE) inString = false;
    } else if (code === QUOTE) {
      inString = true;
    } else if (code === OPEN_BRACE) {
      depth++;
    } else if (code === CLOSE_BRACE && --depth === 0) {
      return index;
    }
  }
  return undefined;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseObject(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * First balanced `{...}` region that parses as a JSON object. A region that does not parse is skipped as
 * a whole; an opening brace that never closes is skipped by one character. At most MAX_OBJECT_CANDIDATES
 * regions are tried, so the work stays linear in the input size.
 */
export function extractFirstJsonObject(text: string): JsonObject | undefined {
  let from = 0;
  for (let attempt = 0; attempt < MAX_OBJECT_CANDIDATES; attempt++) {
    const start = text.indexOf('{', from);
    if (start < 0) return undefined;
    const end = findClosingBrace(text, start);
    if (end === undefined) {
      from = start + 1;
      continue;
    }
    const parsed = parseObject(text.slice(start, end + 1));
    if (parsed !== undefined) return parsed;
    from = end + 1;
  }
  return undefined;
}

function ownValue(object: JsonObject, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

/** A non-empty string value; null, empty strings and other types count as absent. */
function optionalString(object: JsonObject, key: string): string | undefined {
  const value = ownValue(object, key);
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function toAuthMethod(raw: string): AuthMethod {
  return KNOWN_AUTH_METHODS.has(raw) ? (raw as AuthMethod) : 'unknown';
}

function toIdentity(object: JsonObject): AccountIdentity {
  const email = optionalString(object, 'email');
  const orgId = optionalString(object, 'orgId');
  const orgName = optionalString(object, 'orgName');
  return Object.freeze({
    ...(email === undefined ? {} : { email }),
    ...(orgId === undefined ? {} : { orgId }),
    ...(orgName === undefined ? {} : { orgName }),
  });
}

function optionalFields(object: JsonObject): Partial<AuthStatus> {
  const fields: Record<string, string> = {};
  for (const key of [
    'apiKeySource',
    'subscriptionType',
    'configDirectory',
    'loginExpiresAt',
  ] as const) {
    const value = optionalString(object, key);
    if (value !== undefined) fields[key] = value;
  }
  return fields;
}

/** Validated AuthStatus, or undefined when the required `loggedIn` boolean is missing. */
export function toAuthStatus(object: JsonObject): AuthStatus | undefined {
  const loggedIn = ownValue(object, 'loggedIn');
  if (typeof loggedIn !== 'boolean') return undefined;
  const authMethodRaw = optionalString(object, 'authMethod') ?? '';
  return Object.freeze({
    loggedIn,
    authMethod: toAuthMethod(authMethodRaw),
    authMethodRaw,
    apiProvider: optionalString(object, 'apiProvider') ?? 'firstParty',
    identity: toIdentity(object),
    ...optionalFields(object),
  });
}

/** Documented contract: exit 0 when signed in, 1 when not (cli-reference; §4.1). */
function exitCodeAgrees(exitCode: number | null, loggedIn: boolean): exitCode is number {
  return loggedIn ? exitCode === 0 : exitCode === 1;
}

function unparseable(exitCode: number | null): AuthStatusResult {
  return Object.freeze({ kind: 'unparseable', exitCode });
}

/**
 * Interprets the stdout and exit code of `claude auth status --json`. Exit code 1 with `loggedIn: false`
 * is a normal signed-out result; output without a valid object, or with an exit code that contradicts
 * `loggedIn`, is 'unparseable' (AWM-AUTH-005).
 */
export function parseAuthStatusOutput(stdout: string, exitCode: number | null): AuthStatusResult {
  if (stdout.length > MAX_AUTH_STATUS_OUTPUT_CHARS) return unparseable(exitCode);
  const object = extractFirstJsonObject(stripAnsi(stdout));
  const status = object === undefined ? undefined : toAuthStatus(object);
  if (status === undefined || !exitCodeAgrees(exitCode, status.loggedIn))
    return unparseable(exitCode);
  return Object.freeze({ kind: 'ok', status, exitCode });
}
