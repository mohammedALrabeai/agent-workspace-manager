/**
 * Redaction of personal data and secrets from any text that may be logged, exported or shown in
 * shareable diagnostics. Redaction is conservative: when in doubt, redact.
 */

export interface RedactionContext {
  /** Absolute home directory; occurrences are replaced with "~". */
  readonly homeDir?: string;
  /** Additional literal values to hide (e.g. a known e-mail or org name). */
  readonly secrets?: readonly string[];
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const ANTHROPIC_TOKEN = /sk-ant-[A-Za-z0-9_-]{8,}/g;
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/-]{12,}=*/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const GENERIC_TOKEN_FIELD =
  /("?(?:access_?token|refresh_?token|api_?key|apiKey|accessToken|refreshToken|authorization|password|secret)"?\s*[:=]\s*)("[^"]*"|[^\s,}]+)/gi;
const LONG_HEX_OR_B64 = /\b[A-Za-z0-9+/_-]{48,}={0,2}\b/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Masks an e-mail for display: "jane.doe@example.com" -> "j***@e***.com". */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const domainName = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${local.slice(0, 1)}***@${domainName.slice(0, 1)}***${tld}`;
}

/** Replaces the home directory prefix with "~" (both slash styles, case-insensitive on Windows). */
export function redactHome(text: string, homeDir: string | undefined): string {
  if (!homeDir || homeDir.length < 2) return text;
  const variants = new Set([homeDir, homeDir.replace(/\\/g, '/'), homeDir.replace(/\//g, '\\')]);
  let out = text;
  for (const variant of variants) {
    out = out.replace(new RegExp(escapeRegExp(variant), 'gi'), '~');
  }
  return out;
}

export function redactText(text: string, ctx: RedactionContext = {}): string {
  let out = text;
  for (const secret of ctx.secrets ?? []) {
    if (secret.length >= 3) out = out.replace(new RegExp(escapeRegExp(secret), 'gi'), '<redacted>');
  }
  out = out.replace(ANTHROPIC_TOKEN, '<redacted-token>');
  out = out.replace(BEARER, '$1 <redacted-token>');
  out = out.replace(JWT, '<redacted-token>');
  out = out.replace(GENERIC_TOKEN_FIELD, '$1"<redacted>"');
  out = out.replace(EMAIL, '<email>');
  out = redactHome(out, ctx.homeDir);
  out = out.replace(LONG_HEX_OR_B64, '<redacted>');
  return out;
}

/** Redacts every string value of a flat record. */
export function redactRecord(
  record: Readonly<Record<string, string | number | boolean | undefined>>,
  ctx: RedactionContext = {},
): Record<string, string | number | boolean | undefined> {
  const out: Record<string, string | number | boolean | undefined> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = typeof value === 'string' ? redactText(value, ctx) : value;
  }
  return out;
}
