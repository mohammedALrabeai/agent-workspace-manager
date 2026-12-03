import { describe, expect, it } from 'vitest';

import {
  configDirEntryValue,
  entriesOf,
  environmentValue,
  isConfigDirName,
  parseEnvironmentEntries,
  replaceConfigDirEntries,
  withConfigDir,
  type EnvironmentEntry,
} from '../../../../src/modules/switching';

const A: EnvironmentEntry = { name: 'FOO', value: 'bar' };
const B: EnvironmentEntry = { name: 'HTTP_PROXY', value: 'http://proxy.local:8080' };
const DIR = (value: string, name = 'CLAUDE_CONFIG_DIR'): EnvironmentEntry => ({ name, value });

describe('parseEnvironmentEntries', () => {
  it('reads "not set" and well-formed lists', () => {
    expect(parseEnvironmentEntries(undefined)).toEqual({ kind: 'unset' });
    expect(parseEnvironmentEntries([])).toEqual({ kind: 'entries', entries: [] });
    const withExtra = [{ name: 'X', value: 'y', comment: 'kept' }];
    expect(parseEnvironmentEntries(withExtra)).toEqual({ kind: 'entries', entries: withExtra });
    expect(
      parseEnvironmentEntries([Object.assign(Object.create(null) as object, A)]),
    ).toMatchObject({
      kind: 'entries',
    });
  });

  it.each([
    ['null', null],
    ['an object', { CLAUDE_CONFIG_DIR: '/x' }],
    ['a string', 'CLAUDE_CONFIG_DIR=/x'],
    ['a number', 1],
    ['a list with a string', ['CLAUDE_CONFIG_DIR=/x']],
    ['a list with null', [null]],
    ['a list with an array', [['CLAUDE_CONFIG_DIR', '/x']]],
    ['an entry without value', [{ name: 'X' }]],
    ['an entry with a numeric value', [{ name: 'X', value: 1 }]],
    ['an entry with a null name', [{ name: null, value: 'x' }]],
    ['an entry with a non-JSON property', [{ name: 'X', value: 'y', at: new Date(0) }]],
    [
      'a class instance',
      [
        new (class Entry {
          name = 'X';
          value = 'y';
        })(),
      ],
    ],
  ])('reports %s as malformed', (_label, value) => {
    expect(parseEnvironmentEntries(value)).toEqual({ kind: 'malformed' });
  });

  it('entriesOf gives [] for unset and malformed values', () => {
    expect(entriesOf(parseEnvironmentEntries(undefined))).toEqual([]);
    expect(entriesOf(parseEnvironmentEntries('x'))).toEqual([]);
    expect(entriesOf(parseEnvironmentEntries([A]))).toEqual([A]);
  });
});

describe('CLAUDE_CONFIG_DIR matching', () => {
  it.each([
    ['CLAUDE_CONFIG_DIR', 'linux', true],
    ['claude_config_dir', 'linux', false],
    ['Claude_Config_Dir', 'darwin', false],
    ['claude_config_dir', 'win32', true],
    ['Claude_Config_Dir', 'win32', true],
    ['CLAUDE_CONFIG_DIRS', 'win32', false],
    [' CLAUDE_CONFIG_DIR', 'linux', false],
  ] as const)('%j on %s -> %s', (name, platform, expected) => {
    expect(isConfigDirName(name, platform)).toBe(expected);
  });

  it('uses the last matching entry (later entries win)', () => {
    const entries = [DIR('/first'), A, DIR('/second', 'claude_config_dir')];
    expect(configDirEntryValue(entries, 'linux')).toBe('/first');
    expect(configDirEntryValue(entries, 'win32')).toBe('/second');
    expect(configDirEntryValue([A, B], 'linux')).toBeUndefined();
  });
});

describe('replaceConfigDirEntries / withConfigDir', () => {
  it('replaces the entry in place and keeps every other entry exactly', () => {
    const next = withConfigDir([A, DIR('/old'), B], '/new', [A, DIR('/old'), B], 'linux');
    expect(next).toEqual([A, DIR('/new'), B]);
    expect(next?.[0]).toBe(A);
    expect(next?.[2]).toBe(B);
  });

  it('appends the entry when there was none', () => {
    expect(withConfigDir([A, B], '/new', [A, B], 'linux')).toEqual([A, B, DIR('/new')]);
  });

  it('drops duplicates (all spellings on Windows) and keeps the position of the first', () => {
    const entries = [DIR('/x', 'claude_config_dir'), A, DIR('/y')];
    expect(withConfigDir(entries, 'C:\\new', entries, 'win32')).toEqual([DIR('C:\\new'), A]);
    // On Linux the lower-case name is another variable and stays untouched.
    expect(withConfigDir(entries, '/new', entries, 'linux')).toEqual([
      DIR('/x', 'claude_config_dir'),
      A,
      DIR('/new'),
    ]);
  });

  it('removes the entry for the default account', () => {
    expect(withConfigDir([A, DIR('/old'), B], undefined, [], 'linux')).toEqual([A, B]);
  });

  it('removes the setting when nothing is left, unless it already is an empty list', () => {
    expect(withConfigDir([DIR('/old')], undefined, [DIR('/old')], 'linux')).toBeUndefined();
    expect(withConfigDir([], undefined, undefined, 'linux')).toBeUndefined();
    expect(withConfigDir([], undefined, [], 'linux')).toEqual([]);
  });

  it('restores a set of previous entries in place', () => {
    const previous = [DIR('/p', 'claude_config_dir'), DIR('/q')];
    expect(replaceConfigDirEntries([A, DIR('/ours'), B], previous, [], 'win32')).toEqual([
      A,
      ...previous,
      B,
    ]);
  });
});

describe('environmentValue', () => {
  it('matches names exactly outside Windows and only own string values', () => {
    const env = { CLAUDE_CONFIG_DIR: '/x', claude_config_dir: '/y', EMPTY: '', GONE: undefined };
    expect(environmentValue(env, 'CLAUDE_CONFIG_DIR', 'linux')).toBe('/x');
    expect(environmentValue(env, 'Claude_Config_Dir', 'darwin')).toBeUndefined();
    expect(environmentValue(env, 'EMPTY', 'linux')).toBe('');
    expect(environmentValue(env, 'GONE', 'linux')).toBeUndefined();
    expect(environmentValue(env, 'toString', 'linux')).toBeUndefined();
  });

  it('matches names case-insensitively on Windows', () => {
    expect(environmentValue({ Claude_Config_Dir: 'C:\\x' }, 'CLAUDE_CONFIG_DIR', 'win32')).toBe(
      'C:\\x',
    );
    expect(environmentValue({ Path: 'C:\\bin', PATH: undefined }, 'PATH', 'win32')).toBe('C:\\bin');
    expect(environmentValue({}, 'PATH', 'win32')).toBeUndefined();
  });
});
