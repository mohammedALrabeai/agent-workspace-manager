import { describe, expect, it } from 'vitest';
import { isAwmError } from '../../../../src/core/errors';
import {
  isAccountColor,
  slugify,
  uniqueSlug,
  validateAbsolutePath,
  validateEnvVarName,
  validateLabel,
  validateSessionId,
} from '../../../../src/modules/security/validators';

function reason(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (isAwmError(e)) return String(e.details.reason);
    throw e;
  }
  return undefined;
}

describe('validateLabel', () => {
  it('trims, collapses whitespace and keeps Arabic text', () => {
    expect(validateLabel('  Client   A ')).toBe('Client A');
    expect(validateLabel('حساب العميل')).toBe('حساب العميل');
  });
  it('normalizes to NFC', () => {
    const nfd = 'Ame\u0301lie';
    expect(validateLabel(nfd)).toBe('Amélie');
  });
  it('rejects empty, too long and control/bidi-override characters', () => {
    expect(reason(() => validateLabel('   '))).toBe('empty');
    expect(reason(() => validateLabel('x'.repeat(49)))).toBe('too-long');
    expect(reason(() => validateLabel('Client\u202eA'))).toBe('control-characters');
    expect(reason(() => validateLabel('a\u0007b'))).toBe('control-characters');
    expect(reason(() => validateLabel('a\u2066b'))).toBe('control-characters');
  });
  it('accepts exactly the maximum length counted in code points', () => {
    expect(validateLabel('😀'.repeat(48))).toHaveLength(96);
  });
});

describe('validateSessionId', () => {
  it('accepts UUIDs and lower-cases them', () => {
    expect(validateSessionId('0F8FAD5B-D9CB-469F-A165-70867728950E')).toBe(
      '0f8fad5b-d9cb-469f-a165-70867728950e',
    );
  });
  it('rejects path tricks and non-UUIDs', () => {
    for (const bad of [
      '../etc/passwd',
      '',
      'abc',
      '0f8fad5b-d9cb-469f-a165-70867728950e/..',
      '0f8fad5b-d9cb-469f-a165-70867728950e.jsonl',
    ]) {
      expect(reason(() => validateSessionId(bad))).toBe('not-a-uuid');
    }
  });
});

describe('slugify / uniqueSlug', () => {
  it('creates ASCII slugs', () => {
    expect(slugify('Client A')).toBe('client-a');
    expect(slugify('  Ünïcödé Name!! ')).toBe('unicode-name');
    expect(slugify('حساب العميل')).toBe('account');
    expect(slugify('a'.repeat(60))).toHaveLength(40);
  });
  it('never produces path separators or dots', () => {
    expect(slugify('../../etc')).toBe('etc');
    expect(slugify('a/b\\c.d')).toBe('a-b-c-d');
  });
  it('finds the next free slug case-insensitively', () => {
    expect(uniqueSlug('client', new Set())).toBe('client');
    expect(uniqueSlug('client', new Set(['CLIENT', 'client-2']))).toBe('client-3');
  });
});

describe('validateAbsolutePath', () => {
  it('accepts absolute POSIX and Windows paths unchanged (except NFC)', () => {
    expect(validateAbsolutePath('/Users/me/.claude-clients/a', 'darwin')).toBe(
      '/Users/me/.claude-clients/a',
    );
    expect(validateAbsolutePath('/a/b/', 'linux')).toBe('/a/b/');
    expect(validateAbsolutePath('C:\\Users\\Me\\.claude-clients\\a', 'win32')).toBe(
      'C:\\Users\\Me\\.claude-clients\\a',
    );
    expect(validateAbsolutePath('\\\\server\\share\\x', 'win32')).toBe('\\\\server\\share\\x');
  });
  it('rejects empty, NUL, tilde and relative values', () => {
    expect(reason(() => validateAbsolutePath('', 'darwin'))).toBe('empty');
    expect(reason(() => validateAbsolutePath('/a\0b', 'darwin'))).toBe('nul-byte');
    expect(reason(() => validateAbsolutePath('~/x', 'darwin'))).toBe('tilde');
    expect(reason(() => validateAbsolutePath('relative/x', 'linux'))).toBe('relative');
    expect(reason(() => validateAbsolutePath('\\no-drive', 'win32'))).toBe('relative');
    expect(reason(() => validateAbsolutePath('C:relative', 'win32'))).toBe('relative');
  });
});

describe('misc validators', () => {
  it('validates colors and env names', () => {
    expect(isAccountColor('blue')).toBe(true);
    expect(isAccountColor('#fff')).toBe(false);
    expect(validateEnvVarName('CLAUDE_CONFIG_DIR')).toBe('CLAUDE_CONFIG_DIR');
    expect(reason(() => validateEnvVarName('A=B'))).toBe('invalid-name');
    expect(reason(() => validateEnvVarName('1A'))).toBe('invalid-name');
  });
});
