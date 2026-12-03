/**
 * Claude Code's project folder naming rule, checked against every vector of
 * docs/research/SESSION_STORAGE_RESEARCH.md §2.2 and against an independent hash implementation.
 */
import { describe, expect, it } from 'vitest';

import {
  PROJECT_DIR_NAME_MAX_PREFIX,
  claudePathHash,
  encodeProjectDirName,
  matchesProjectDirName,
  projectDirNameCandidates,
} from '../../../../../src/adapters/claude/storage/project-dir-name';
import { expectThrownAwmError, referenceHash } from '../../../../fixtures/transcripts/support';

// Arabic folder names, written as escapes so no editor can re-normalize them.
const MASHARI = '\u0645\u0634\u0627\u0631\u064a\u0639'; // "projects"
const MASHRU = '\u0645\u0634\u0631\u0648\u0639'; // "project"
const AMILA = '\u0639\u0645\u064a\u0644\u0629'; // "client" (same length as MASHRU)
const AHMAD_NFC = '\u0623\u062d\u0645\u062f'; // hamza above alef: one code unit in NFC
const AHMAD_NFD = AHMAD_NFC.normalize('NFD'); // alef + U+0654: two code units

describe('encodeProjectDirName: research vectors (§2.2)', () => {
  it.each([
    ['/Users/me/work/app', '-Users-me-work-app'],
    ['C:\\Users\\Dev\\My Project', 'C--Users-Dev-My-Project'],
    ['c:\\Users\\Dev\\My Project', 'c--Users-Dev-My-Project'],
    ['\\\\server\\share\\repo', '--server-share-repo'],
    ['/mnt/c/Users/Dev/My Project', '-mnt-c-Users-Dev-My-Project'],
    ['/Users/me/\u{1F600}proj', '-Users-me---proj'],
    ['/', '-'],
  ])('%s -> %s', (input, expected) => {
    expect(encodeProjectDirName(input)).toBe(expected);
  });

  it('maps my_app, my-app, my.app, "my app" and my/app to one folder (collision)', () => {
    const names = ['my_app', 'my-app', 'my.app', 'my app', 'my/app'].map((leaf) =>
      encodeProjectDirName(`/Users/me/work/${leaf}`),
    );
    expect(new Set(names)).toEqual(new Set(['-Users-me-work-my-app']));
  });

  it('maps sibling Arabic folders of the same length to one folder (collision)', () => {
    const first = encodeProjectDirName(`/Users/me/${MASHARI}/${MASHRU}`);
    const second = encodeProjectDirName(`/Users/me/${MASHARI}/${AMILA}`);
    expect(first).toBe('-Users-me-------------');
    expect(second).toBe(first);
  });

  it('normalizes to NFC first, so an NFD spelling gets the NFC folder name', () => {
    expect(`/Users/me/${AHMAD_NFD}`).toHaveLength(15);
    expect(encodeProjectDirName(`/Users/me/${AHMAD_NFC}`)).toBe('-Users-me-----');
    // Without NFC the NFD spelling would give "-Users-me------" (one dash more): a different folder.
    expect(encodeProjectDirName(`/Users/me/${AHMAD_NFD}`)).toBe('-Users-me-----');
  });

  it('replaces each UTF-16 code unit of an astral character separately', () => {
    expect(encodeProjectDirName('/a/\u{1F600}')).toBe('-a---');
    expect(encodeProjectDirName('/a/\u{1F600}\u{1F601}')).toBe('-a-----');
  });

  it('keeps letter case and never collapses runs of dashes', () => {
    expect(encodeProjectDirName('/Work/A--B__C..D')).toBe('-Work-A--B--C--D');
  });

  it('refuses an empty working directory (it would address projects/ itself)', () => {
    expectThrownAwmError(() => encodeProjectDirName(''), 'AWM-VAL-001');
  });
});

describe('encodeProjectDirName: long names (> 200 characters)', () => {
  const base = `/Users/me/work/${'a'.repeat(185)}`; // exactly 200 characters

  it('keeps names of exactly 200 characters as they are', () => {
    expect(base).toHaveLength(PROJECT_DIR_NAME_MAX_PREFIX);
    expect(encodeProjectDirName(base)).toBe(base.replace(/[^A-Za-z0-9]/g, '-'));
  });

  it('cuts longer names to 200 characters plus "-" and the base-36 hash of the full NFC path', () => {
    const input = `${base}/x`;
    const name = encodeProjectDirName(input);
    const expectedSuffix = Math.abs(referenceHash(input)).toString(36);
    expect(name).toBe(`${input.replace(/[^A-Za-z0-9]/g, '-').slice(0, 200)}-${expectedSuffix}`);
    expect(name).toMatch(/^[A-Za-z0-9-]{200}-[0-9a-z]+$/);
    expect(name.length).toBeLessThanOrEqual(207);
  });

  it('gives two 230-character paths sharing their first 200 characters the same prefix but different suffixes', () => {
    const first = `${base}/${'alpha-'.repeat(4)}final`;
    const second = `${base}/${'omega-'.repeat(4)}final`;
    expect(first).toHaveLength(230);
    expect(second).toHaveLength(230);
    const [a, b] = [encodeProjectDirName(first), encodeProjectDirName(second)];
    expect(a.slice(0, 200)).toBe(b.slice(0, 200));
    expect(a).not.toBe(b);
    expect(a.slice(201)).toBe(Math.abs(referenceHash(first)).toString(36));
    expect(b.slice(201)).toBe(Math.abs(referenceHash(second)).toString(36));
  });

  it('hashes case-sensitively (paths that differ only in letter case get different suffixes)', () => {
    const lower = `${base}/${'alpha-'.repeat(4)}final`;
    const upper = `${base}/${'ALPHA-'.repeat(4)}FINAL`;
    expect(encodeProjectDirName(lower).slice(0, 200)).toBe(
      encodeProjectDirName(upper).slice(0, 200),
    );
    expect(encodeProjectDirName(lower)).not.toBe(encodeProjectDirName(upper));
  });

  it('hashes the path BEFORE sanitizing (long names that sanitize identically still differ)', () => {
    const underscore = `${base}/my_app_${'z'.repeat(20)}`;
    const dash = `${base}/my-app-${'z'.repeat(20)}`;
    expect(underscore.replace(/[^A-Za-z0-9]/g, '-')).toBe(dash.replace(/[^A-Za-z0-9]/g, '-'));
    expect(encodeProjectDirName(underscore)).not.toBe(encodeProjectDirName(dash));
  });

  it('hashes the NFC form, so NFD and NFC spellings of a long path share one folder', () => {
    const nfc = `${base}/${AHMAD_NFC}`;
    const nfd = `${base}/${AHMAD_NFD}`;
    expect(encodeProjectDirName(nfd)).toBe(encodeProjectDirName(nfc));
    expect(encodeProjectDirName(nfc)).toBe(
      `${nfc.replace(/[^A-Za-z0-9]/g, '-').slice(0, 200)}-${Math.abs(referenceHash(nfc)).toString(36)}`,
    );
  });

  it('uses the absolute value of INT32_MIN as a positive number (JavaScript Math.abs)', () => {
    // "GydZG_" hashes to -2^31; an odd number of repetitions keeps that value.
    const input = 'GydZG_'.repeat(35);
    expect(claudePathHash(input)).toBe(-2147483648);
    expect(encodeProjectDirName(input)).toBe(`${'GydZG-'.repeat(35).slice(0, 200)}-zik0zk`);
  });
});

describe('claudePathHash', () => {
  it('matches the well-known Java String.hashCode values', () => {
    expect(claudePathHash('')).toBe(0);
    expect(claudePathHash('hello')).toBe(99162322);
    expect(claudePathHash('Hello')).toBe(69609650);
    expect(claudePathHash('polygenelubricants')).toBe(-2147483648);
  });

  it('agrees with an independent BigInt implementation on varied input', () => {
    const inputs = [
      '/Users/me/work/app',
      `C:\\${'Deep\\'.repeat(60)}repo`,
      `/home/dev/${MASHARI}/${'\u{1F600}'.repeat(40)}`,
      `/${'x'.repeat(5000)}`,
    ];
    for (const input of inputs) expect(claudePathHash(input)).toBe(referenceHash(input));
  });
});

describe('projectDirNameCandidates', () => {
  it('returns only the exact name for short paths', () => {
    expect(projectDirNameCandidates('/Users/me/work/app')).toEqual({ exact: '-Users-me-work-app' });
  });

  it('adds the 200-character prefix for long names', () => {
    const input = `/Users/me/${'b'.repeat(250)}`;
    const candidates = projectDirNameCandidates(input);
    expect(candidates.exact).toBe(encodeProjectDirName(input));
    expect(candidates.longNamePrefix).toBe(candidates.exact.slice(0, 200));
    expect(candidates.longNamePrefix).toHaveLength(200);
  });
});

describe('matchesProjectDirName', () => {
  const long = projectDirNameCandidates(`/Users/me/${'c'.repeat(250)}`);
  const prefix = long.longNamePrefix ?? '';

  it('matches the exact name', () => {
    const short = projectDirNameCandidates('/Users/me/work/app');
    expect(matchesProjectDirName('-Users-me-work-app', short)).toBe(true);
    expect(matchesProjectDirName('-Users-me-work-app2', short)).toBe(false);
    expect(matchesProjectDirName(long.exact, long)).toBe(true);
  });

  it('matches a long-name folder whose suffix came from another hash implementation', () => {
    expect(matchesProjectDirName(`${prefix}-1a2b3c4d5e`, long)).toBe(true);
  });

  it('rejects the bare prefix, a missing dash, an empty or non-base-36 suffix', () => {
    expect(matchesProjectDirName(prefix, long)).toBe(false);
    expect(matchesProjectDirName(`${prefix}-`, long)).toBe(false);
    expect(matchesProjectDirName(`${prefix}x1`, long)).toBe(false);
    expect(matchesProjectDirName(`${prefix}-AB`, long)).toBe(false);
    expect(matchesProjectDirName(`${prefix}-a_b`, long)).toBe(false);
    expect(matchesProjectDirName(`${prefix.slice(1)}z-abc`, long)).toBe(false);
  });

  it('never prefix-matches short names', () => {
    const short = projectDirNameCandidates('/Users/me/work/app');
    expect(matchesProjectDirName('-Users-me-work-app-abc', short)).toBe(false);
  });

  it('folds ASCII letter case only when asked (case-insensitive volumes)', () => {
    const windows = projectDirNameCandidates('C:\\Work\\App');
    expect(matchesProjectDirName('c--work-app', windows)).toBe(false);
    expect(matchesProjectDirName('c--work-app', windows, true)).toBe(true);
    expect(matchesProjectDirName(`${prefix.toUpperCase()}-ABC`, long, true)).toBe(true);
    // The Kelvin sign lower-cases to "k" with toLowerCase(); ASCII folding must not equate them.
    const kelvin = projectDirNameCandidates('/k');
    expect(matchesProjectDirName('-\u212A', kelvin, true)).toBe(false);
  });
});
