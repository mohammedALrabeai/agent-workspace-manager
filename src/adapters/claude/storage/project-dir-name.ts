/**
 * Claude Code's project folder naming rule (docs/research/SESSION_STORAGE_RESEARCH.md §2.2; the same
 * sanitizer, 200-character cut and base-36 hash were found in the 2.1.221 and 2.1.334 binaries and in the
 * 2.1.334 `extension.js`). Transcripts live in `<configDir>/projects/<name>/`, where `<name>` is derived from
 * the session's start-up working directory, which Claude Code resolves with realpath once at start-up:
 *
 *  1. normalize the path to Unicode NFC;
 *  2. replace EVERY UTF-16 code unit outside [A-Za-z0-9] with "-" (case is kept and runs are not
 *     collapsed, so an astral character such as an emoji becomes "--");
 *  3. a result longer than 200 characters keeps its first 200 characters and gets "-" plus the base-36
 *     absolute value of a 32-bit "multiply by 31" hash of the FULL NFC path (computed before sanitizing,
 *     over UTF-16 code units).
 *
 * The rule is lossy: "my_app", "my-app", "my.app", "my app" and "my/app" share one folder, and so do
 * sibling folders with Arabic (or any non-Latin) names of the same length. Sessions must therefore be
 * matched to workspaces by the cwd recorded inside each transcript; the folder name is only a hint.
 */
import { AwmError } from '../../../core/errors';
import type { ProjectDirNameCandidates } from '../types';

/** Encoded names longer than this are cut to this length and given a hash suffix. */
export const PROJECT_DIR_NAME_MAX_PREFIX = 200;

/** Every UTF-16 code unit (not code point: no `u` flag) outside [A-Za-z0-9]. */
const NON_ALPHANUMERIC_CODE_UNIT = /[^A-Za-z0-9]/g;
/** Suffix appended to long names: base-36 digits (any hash implementation produces these). */
const HASH_SUFFIX = /^[0-9a-z]+$/;
const HASH_SUFFIX_FOLDED = /^[0-9a-z]+$/i;
const ASCII_UPPER_CASE = /[A-Z]/g;

/**
 * Claude Code's 32-bit string hash: `h = (h << 5) - h + charCode; h |= 0` over UTF-16 code units (the
 * same arithmetic as Java's String.hashCode). Returns a signed 32-bit integer.
 */
export function claudePathHash(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index++) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return hash;
}

/**
 * Claude Code's folder name for a working directory. The input must already be realpath'd (the encoder is
 * pure and never touches the file system); it is NFC-normalized here. AWM-VAL-001 for an empty input, which
 * would otherwise address the `projects/` folder itself.
 */
export function encodeProjectDirName(canonicalCwd: string): string {
  if (typeof canonicalCwd !== 'string' || canonicalCwd.length === 0) {
    throw new AwmError('AWM-VAL-001', { details: { field: 'cwd', reason: 'empty' } });
  }
  const nfc = canonicalCwd.normalize('NFC');
  const sanitized = nfc.replace(NON_ALPHANUMERIC_CODE_UNIT, '-');
  if (sanitized.length <= PROJECT_DIR_NAME_MAX_PREFIX) return sanitized;
  const suffix = Math.abs(claudePathHash(nfc)).toString(36);
  return `${sanitized.slice(0, PROJECT_DIR_NAME_MAX_PREFIX)}-${suffix}`;
}

/**
 * Folder names to look for. Long names also carry their 200-character prefix: since 2.1.224 Claude Code finds
 * long-name folders by that prefix and checks each candidate's recorded cwd before using it (another hash
 * implementation, or an older build, may have produced a different suffix).
 */
export function projectDirNameCandidates(canonicalCwd: string): ProjectDirNameCandidates {
  const exact = encodeProjectDirName(canonicalCwd);
  return exact.length > PROJECT_DIR_NAME_MAX_PREFIX
    ? { exact, longNamePrefix: exact.slice(0, PROJECT_DIR_NAME_MAX_PREFIX) }
    : { exact };
}

/**
 * True when a folder found under `projects/` may hold the sessions of the candidates' working directory:
 * the exact name, or (long names) the 200-character prefix followed by "-" and a base-36 suffix. A match is
 * only a hint; callers confirm it with the cwd recorded in the transcripts. `caseInsensitive` folds ASCII
 * letters only (for case-insensitive volumes, where e.g. "C--x" and "c--x" are the same folder).
 */
export function matchesProjectDirName(
  dirName: string,
  candidates: ProjectDirNameCandidates,
  caseInsensitive = false,
): boolean {
  const same = (a: string, b: string): boolean =>
    caseInsensitive ? foldAscii(a) === foldAscii(b) : a === b;
  if (same(dirName, candidates.exact)) return true;
  const prefix = candidates.longNamePrefix;
  if (prefix === undefined || dirName.length <= prefix.length + 1) return false;
  if (!same(dirName.slice(0, prefix.length), prefix) || dirName.charAt(prefix.length) !== '-') {
    return false;
  }
  const suffix = dirName.slice(prefix.length + 1);
  return (caseInsensitive ? HASH_SUFFIX_FOLDED : HASH_SUFFIX).test(suffix);
}

function foldAscii(value: string): string {
  return value.replace(ASCII_UPPER_CASE, (letter) => letter.toLowerCase());
}
