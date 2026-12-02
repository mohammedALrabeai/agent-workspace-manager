/**
 * Repository identity hints from git remote URLs. Only a SHA-256 of the normalized URL ever leaves this
 * module: the URL itself (which may embed user names, tokens or client names) is never stored or logged.
 */
import { createHash } from 'node:crypto';

/** URL scheme before "://" (https, ssh, git, git+ssh, file, ...). */
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/;
const SEPARATORS = /[/\\]/;
/** "C:\repo" / "C:/repo" are local Windows paths, not scp-like "host:path". */
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;
// eslint-disable-next-line no-control-regex -- rejecting control characters is the purpose of this pattern
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** Host without "user:password@" and without ":port"; lower-cased. IPv6 literals keep their brackets. */
function hostOf(authority: string): string {
  const hostAndPort = authority.slice(authority.lastIndexOf('@') + 1);
  const closing = hostAndPort.startsWith('[') ? hostAndPort.indexOf(']') : -1;
  const host = closing > 0 ? hostAndPort.slice(0, closing + 1) : hostAndPort.replace(/:\d*$/, '');
  return host.toLowerCase();
}

/** scheme://[user[:password]@]host[:port][/path][?query][#fragment] -> host/path. */
function fromUrlForm(value: string): string | undefined {
  const separator = value.indexOf('://');
  if (separator <= 0 || !URL_SCHEME.test(value.slice(0, separator))) return undefined;
  // Query strings and fragments are never part of a repository's identity (and may carry tokens).
  const rest = value.slice(separator + 3).replace(/[?#].*$/s, '');
  const slash = rest.indexOf('/');
  const authority = slash < 0 ? rest : rest.slice(0, slash);
  const path = slash < 0 ? '' : rest.slice(slash);
  return hostOf(authority) + path;
}

/** git's scp-like syntax "[user@]host:path": no slash before the first colon -> host/path. */
function fromScpForm(value: string): string | undefined {
  const colon = value.indexOf(':');
  if (colon < 0 || WINDOWS_DRIVE_PATH.test(value)) return undefined;
  const head = value.slice(0, colon);
  const host = head.slice(head.indexOf('@') + 1);
  if (host.length === 0 || host.includes('@') || SEPARATORS.test(head)) return undefined;
  return `${host.toLowerCase()}/${value.slice(colon + 1).replace(/^\/+/, '')}`;
}

function withoutRepositorySuffix(value: string): string {
  const trimmed = value.replace(/[\\/]+$/, '');
  return trimmed.endsWith('.git')
    ? trimmed.slice(0, -'.git'.length).replace(/[\\/]+$/, '')
    : trimmed;
}

/**
 * Normalizes a remote URL to "<host>/<path>" so that the https, ssh and scp-like spellings of one
 * repository compare equal: scheme, credentials ("user:password@"), port, query and fragment are
 * dropped, the host is lower-cased, and trailing slashes and one ".git" suffix are removed
 * ("git@GitHub.com:org/repo.git" and "https://token@github.com/org/repo/" both give
 * "github.com/org/repo"). Local paths stay paths. Undefined for empty values or control characters.
 */
export function normalizeRemoteUrl(raw: string): string | undefined {
  const value = raw.normalize('NFC').trim();
  if (value.length === 0 || CONTROL_CHARACTERS.test(value)) return undefined;
  const normalized = withoutRepositorySuffix(fromUrlForm(value) ?? fromScpForm(value) ?? value);
  return normalized.length > 0 ? normalized : undefined;
}

/** SHA-256 (lower-case hex) of the normalized remote URL; undefined when the URL is unusable. */
export function remoteHashOf(rawUrl: string): string | undefined {
  const normalized = normalizeRemoteUrl(rawUrl);
  return normalized === undefined
    ? undefined
    : createHash('sha256').update(normalized, 'utf8').digest('hex');
}
