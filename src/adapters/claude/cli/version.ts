/**
 * Claude Code CLI versions and feature gates (ADR-0013). Every version-dependent behaviour the extension
 * relies on is listed ONCE in COMPATIBILITY_GATES, with the minimum CLI version and the evidence it rests
 * on; ClaudeCapabilities are derived from that table and nowhere else.
 */
import { AwmError } from '../../../core/errors';
import { stripAnsi } from '../../../infrastructure/process';
import type { ClaudeCapabilities, ClaudeVersion } from '../types';

/** Numeric part of a CLI version (a ClaudeVersion without its raw text). */
export interface VersionNumbers {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export interface CompatibilityGate {
  /** Minimum CLI version ("X.Y.Z") that has the behaviour. */
  readonly minimum: string;
  /** Evidence: changelog entry, documentation or research section. Assumptions say so explicitly. */
  readonly citation: string;
}

export type CompatibilityFeature = keyof ClaudeCapabilities;

/** Single source of truth for version gates (docs/specifications/COMPATIBILITY_MATRIX.md mirrors it). */
export const COMPATIBILITY_GATES: Readonly<Record<CompatibilityFeature, CompatibilityGate>> =
  Object.freeze({
    authSubcommands: {
      minimum: '2.1.41',
      citation:
        'CHANGELOG 2.1.41 introduced `claude auth login|status|logout`; older CLIs send the words as a prompt (CLAUDE_CODE_INTEGRATION.md §4.1, §4.6).',
    },
    safeAuthStatus: {
      minimum: '2.1.317',
      citation:
        'CHANGELOG 2.1.317: `auth status` waits for a slow token-refresh save before exiting (#95822; ADR-0012; COMPATIBILITY_LIMITATIONS.md §8 V4).',
    },
    configDirectoryField: {
      minimum: '2.1.268',
      citation:
        'CHANGELOG 2.1.268: `configDirectory` field in `auth status --json` (CLAUDE_CODE_INTEGRATION.md §4.2).',
    },
    loginExpiresAtField: {
      minimum: '2.1.318',
      citation:
        'CHANGELOG 2.1.318: `loginExpiresAt` field in `auth status --json` (CLAUDE_CODE_INTEGRATION.md §4.2).',
    },
    crossProjectResumeById: {
      minimum: '2.1.223',
      citation:
        'Sessions docs: before v2.1.223 `--resume <id>` searched only the current project and its worktrees (SESSION_STORAGE_RESEARCH.md §4).',
    },
    resumeByTranscriptPath: {
      minimum: '2.1.317',
      citation:
        'ASSUMPTION: `--resume <absolute .jsonl path>` (+ `--fork-session`) is documented in the sessions docs but absent from `--help`; gated at the verification floor 2.1.317 until manual validation MV-06 (SESSION_STORAGE_RESEARCH.md §4, §7.2; COMPATIBILITY_MATRIX.md).',
    },
    projectDirNameOverride: {
      minimum: '2.1.234',
      citation:
        'CHANGELOG 2.1.234 / env-vars docs: `CLAUDE_CODE_PROJECT_DIR_NAME` (SESSION_STORAGE_RESEARCH.md §2.2).',
    },
    rtlPathsSafeOnWindows: {
      minimum: '2.1.334',
      citation:
        'CHANGELOG 2.1.334: Hebrew/Arabic path segments are no longer reversed on Windows (#99816; COMPATIBILITY_LIMITATIONS.md §1.5).',
    },
    noIdeAutoInstall: {
      minimum: '2.1.318',
      citation:
        'CHANGELOG 2.1.318: the CLI no longer installs the IDE extension from IDE terminals (COMPATIBILITY_LIMITATIONS.md §8 V18).',
    },
  });

/** Versions this release was checked against: older ones are refused for verification, newer ones flagged. */
export const TESTED_RANGE = Object.freeze({ min: '2.1.317', maxTested: '2.1.334' } as const);

export type SupportStatus = 'supported' | 'too-old' | 'untested-newer';

/** One version component: no sign, no leading zero, at most nine digits (always a safe integer). */
const COMPONENT = '(0|[1-9]\\d{0,8})';
const VERSION_NUMBERS = new RegExp(`^${COMPONENT}\\.${COMPONENT}\\.${COMPONENT}$`);
/** `claude --version` output: "2.1.334 (Claude Code)" (CLAUDE_CODE_INTEGRATION.md §9). */
const VERSION_LINE = new RegExp(`^${COMPONENT}\\.${COMPONENT}\\.${COMPONENT} \\(Claude Code\\)$`);
const LINE_BREAK = /\r\n|\r|\n/;

function firstNonEmptyLine(text: string): string | undefined {
  for (const line of text.split(LINE_BREAK)) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return undefined;
}

function numbersFrom(match: RegExpExecArray): VersionNumbers {
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/**
 * Parses the output of `claude --version`: the first non-empty line, after removing ANSI/VT sequences and
 * surrounding whitespace, must be exactly "X.Y.Z (Claude Code)". Anything else yields undefined.
 */
export function parseClaudeVersion(text: string): ClaudeVersion | undefined {
  const line = firstNonEmptyLine(stripAnsi(text));
  const match = line === undefined ? null : VERSION_LINE.exec(line);
  if (line === undefined || match === null) return undefined;
  return Object.freeze({ ...numbersFrom(match), raw: line });
}

/** Parses a bare "X.Y.Z" version; undefined for anything else. */
export function parseVersionNumbers(text: string): VersionNumbers | undefined {
  const match = VERSION_NUMBERS.exec(text);
  return match === null ? undefined : Object.freeze(numbersFrom(match));
}

/** Negative when a < b, 0 when equal, positive when a > b. */
export function compareVersions(a: VersionNumbers, b: VersionNumbers): number {
  return Math.sign(a.major - b.major || a.minor - b.minor || a.patch - b.patch);
}

export function formatVersion(version: VersionNumbers): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

function requireVersionNumbers(text: string, field: string): VersionNumbers {
  const parsed = parseVersionNumbers(text);
  if (parsed === undefined) {
    throw new AwmError('AWM-VAL-001', { details: { field, reason: 'not-a-version' } });
  }
  return parsed;
}

/** True when `version` >= `minimum` ("X.Y.Z"); AWM-VAL-001 when `minimum` is not a version. */
export function isAtLeast(version: VersionNumbers, minimum: string): boolean {
  return compareVersions(version, requireVersionNumbers(minimum, 'minimumVersion')) >= 0;
}

/** Feature gates of a CLI version, derived from COMPATIBILITY_GATES. */
export function capabilitiesFor(version: VersionNumbers): ClaudeCapabilities {
  const has = (feature: CompatibilityFeature): boolean =>
    isAtLeast(version, COMPATIBILITY_GATES[feature].minimum);
  return Object.freeze({
    authSubcommands: has('authSubcommands'),
    safeAuthStatus: has('safeAuthStatus'),
    configDirectoryField: has('configDirectoryField'),
    loginExpiresAtField: has('loginExpiresAtField'),
    crossProjectResumeById: has('crossProjectResumeById'),
    resumeByTranscriptPath: has('resumeByTranscriptPath'),
    projectDirNameOverride: has('projectDirNameOverride'),
    rtlPathsSafeOnWindows: has('rtlPathsSafeOnWindows'),
    noIdeAutoInstall: has('noIdeAutoInstall'),
  });
}

/**
 * Support status against TESTED_RANGE: below `min` is 'too-old'; newer than `maxTested` is allowed but
 * flagged 'untested-newer'.
 */
export function supportStatus(version: VersionNumbers): SupportStatus {
  if (!isAtLeast(version, TESTED_RANGE.min)) return 'too-old';
  const maxTested = requireVersionNumbers(TESTED_RANGE.maxTested, 'maxTestedVersion');
  return compareVersions(version, maxTested) > 0 ? 'untested-newer' : 'supported';
}
