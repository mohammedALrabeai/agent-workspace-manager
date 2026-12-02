import { describe, expect, it } from 'vitest';
import {
  capabilitiesFor,
  compareVersions,
  COMPATIBILITY_GATES,
  formatVersion,
  isAtLeast,
  parseClaudeVersion,
  parseVersionNumbers,
  supportStatus,
  TESTED_RANGE,
  type VersionNumbers,
} from '../../../../../src/adapters/claude/cli/version';
import { AwmError } from '../../../../../src/core/errors';
import { thrownAwmError } from './support';

const v = (text: string): VersionNumbers => {
  const parsed = parseVersionNumbers(text);
  if (parsed === undefined) throw new Error(`bad test version ${text}`);
  return parsed;
};

describe('parseClaudeVersion', () => {
  it('parses the documented `claude --version` line and keeps the cleaned line as raw', () => {
    expect(parseClaudeVersion('2.1.334 (Claude Code)\n')).toEqual({
      major: 2,
      minor: 1,
      patch: 334,
      raw: '2.1.334 (Claude Code)',
    });
  });

  it('uses the first non-empty line and tolerates surrounding whitespace, CRLF and a BOM', () => {
    expect(parseClaudeVersion('\r\n\n  \t2.1.221 (Claude Code)  \r\nextra line\n')?.raw).toBe(
      '2.1.221 (Claude Code)',
    );
    expect(parseClaudeVersion('\uFEFF2.1.41 (Claude Code)')?.patch).toBe(41);
    expect(parseClaudeVersion('\r2.1.300 (Claude Code)\r')?.patch).toBe(300);
  });

  it('removes ANSI/VT sequences before matching', () => {
    const colored =
      '\u001b]0;claude\u0007\u001b[2K\u001b[32m2.1.334 (Claude Code)\u001b[39m\u001b[2G\n';
    expect(parseClaudeVersion(colored)?.raw).toBe('2.1.334 (Claude Code)');
  });

  it.each([
    ['', 'empty'],
    ['   \n\t\n', 'blank'],
    ['2.1.334', 'missing product marker'],
    ['2.1.334 (Claude Code) beta', 'trailing text'],
    ['v2.1.334 (Claude Code)', 'prefix'],
    ['2.1 (Claude Code)', 'two components'],
    ['2.1.334.1 (Claude Code)', 'four components'],
    ['02.1.334 (Claude Code)', 'leading zero'],
    ['2.1.-3 (Claude Code)', 'negative'],
    ['2.1.3340000000 (Claude Code)', 'unsafe size'],
    ['2.1.334  (Claude Code)', 'double space'],
    ['2.1.334 (claude code)', 'wrong case'],
    ['Not logged in · Please run /login\n2.1.334 (Claude Code)', 'not the first line'],
    ['1.0.0 (Other Tool)', 'another program'],
  ])('rejects %j (%s)', (text) => {
    expect(parseClaudeVersion(text)).toBeUndefined();
  });

  it('returns frozen values', () => {
    expect(Object.isFrozen(parseClaudeVersion('2.1.334 (Claude Code)'))).toBe(true);
  });
});

describe('parseVersionNumbers / formatVersion / compareVersions', () => {
  it('round-trips bare versions and rejects anything else', () => {
    expect(formatVersion(v('2.1.41'))).toBe('2.1.41');
    expect(parseVersionNumbers('2.1')).toBeUndefined();
    expect(parseVersionNumbers('2.1.41 (Claude Code)')).toBeUndefined();
    expect(parseVersionNumbers(' 2.1.41')).toBeUndefined();
  });

  it('orders by major, then minor, then patch (numerically, not lexically)', () => {
    expect(compareVersions(v('2.1.9'), v('2.1.10'))).toBe(-1);
    expect(compareVersions(v('2.1.334'), v('2.1.334'))).toBe(0);
    expect(compareVersions(v('2.2.0'), v('2.1.999'))).toBe(1);
    expect(compareVersions(v('3.0.0'), v('2.9.9'))).toBe(1);
    expect(compareVersions(v('1.9.9'), v('2.0.0'))).toBe(-1);
  });

  it('isAtLeast compares against a gate and refuses malformed minimums', () => {
    expect(isAtLeast(v('2.1.317'), '2.1.317')).toBe(true);
    expect(isAtLeast(v('2.1.316'), '2.1.317')).toBe(false);
    expect(() => isAtLeast(v('2.1.317'), 'latest')).toThrow(AwmError);
    const error = thrownAwmError(() => isAtLeast(v('2.1.317'), '2.1'));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'minimumVersion', reason: 'not-a-version' });
  });
});

describe('COMPATIBILITY_GATES', () => {
  it('lists exactly the documented minimum versions', () => {
    const minimums = Object.fromEntries(
      Object.entries(COMPATIBILITY_GATES).map(([key, gate]) => [key, gate.minimum]),
    );
    expect(minimums).toEqual({
      authSubcommands: '2.1.41',
      safeAuthStatus: '2.1.317',
      configDirectoryField: '2.1.268',
      loginExpiresAtField: '2.1.318',
      crossProjectResumeById: '2.1.223',
      resumeByTranscriptPath: '2.1.317',
      projectDirNameOverride: '2.1.234',
      rtlPathsSafeOnWindows: '2.1.334',
      noIdeAutoInstall: '2.1.318',
    });
  });

  it('every gate is a valid version with a citation; the transcript-path gate is marked as an assumption', () => {
    for (const gate of Object.values(COMPATIBILITY_GATES)) {
      expect(parseVersionNumbers(gate.minimum)).toBeDefined();
      expect(gate.citation.length).toBeGreaterThan(20);
    }
    expect(COMPATIBILITY_GATES.resumeByTranscriptPath.citation).toMatch(/^ASSUMPTION/);
    expect(Object.isFrozen(COMPATIBILITY_GATES)).toBe(true);
  });
});

describe('capabilitiesFor', () => {
  it('derives every capability from the gate table at the boundaries', () => {
    for (const [feature, gate] of Object.entries(COMPATIBILITY_GATES)) {
      const minimum = v(gate.minimum);
      const below = { ...minimum, patch: minimum.patch - 1 };
      expect(capabilitiesFor(minimum)[feature as keyof typeof COMPATIBILITY_GATES]).toBe(true);
      expect(capabilitiesFor(below)[feature as keyof typeof COMPATIBILITY_GATES]).toBe(false);
    }
  });

  it('2.1.221 (PATH CLI on the dev machine) has auth commands but no safe auth status', () => {
    expect(capabilitiesFor(v('2.1.221'))).toEqual({
      authSubcommands: true,
      safeAuthStatus: false,
      configDirectoryField: false,
      loginExpiresAtField: false,
      crossProjectResumeById: false,
      resumeByTranscriptPath: false,
      projectDirNameOverride: false,
      rtlPathsSafeOnWindows: false,
      noIdeAutoInstall: false,
    });
  });

  it('2.1.334 has every capability; 2.1.40 has none', () => {
    expect(Object.values(capabilitiesFor(v('2.1.334'))).every(Boolean)).toBe(true);
    expect(Object.values(capabilitiesFor(v('2.1.40'))).some(Boolean)).toBe(false);
    expect(Object.values(capabilitiesFor(v('3.0.0'))).every(Boolean)).toBe(true);
  });
});

describe('supportStatus', () => {
  it('uses TESTED_RANGE: too old below min, flagged above maxTested', () => {
    expect(TESTED_RANGE).toEqual({ min: '2.1.317', maxTested: '2.1.334' });
    expect(supportStatus(v('2.1.316'))).toBe('too-old');
    expect(supportStatus(v('2.1.221'))).toBe('too-old');
    expect(supportStatus(v('2.1.317'))).toBe('supported');
    expect(supportStatus(v('2.1.334'))).toBe('supported');
    expect(supportStatus(v('2.1.335'))).toBe('untested-newer');
    expect(supportStatus(v('2.2.0'))).toBe('untested-newer');
  });
});
