/**
 * Validation and limits applied to every value taken from a transcript record.
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_PATH_LENGTH,
  MAX_RESTRICTION_MARKERS,
  UNRECOGNIZED_RESTRICTION_MARKER,
  absolutePath,
  boundedText,
  identifier,
  isoTimestamp,
  ownString,
  ownValue,
  previewText,
  restrictionMarkers,
  sidecarCustomTitle,
  truncateCodePoints,
  userPrompt,
} from '../../../../../src/adapters/claude/storage/transcript-fields';

function userRecord(
  content: unknown,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { type: 'user', message: { role: 'user', content }, ...extra };
}

describe('own-property access', () => {
  it('reads own properties only (inherited members are invisible)', () => {
    const record = JSON.parse('{"__proto__":{"cwd":"/inherited"},"type":"user"}') as Record<
      string,
      unknown
    >;
    expect(ownValue(record, 'type')).toBe('user');
    expect(ownValue(record, 'cwd')).toBeUndefined();
    expect(ownValue(record, 'toString')).toBeUndefined();
    expect(ownValue(record, 'constructor')).toBeUndefined();
    expect(ownString(record, 'type')).toBe('user');
    expect(ownString({ type: 7 }, 'type')).toBeUndefined();
  });
});

describe('truncateCodePoints', () => {
  it('keeps short strings and cuts long ones at code points', () => {
    expect(truncateCodePoints('abc', 5)).toBe('abc');
    expect(truncateCodePoints('abcdef', 3)).toBe('abc');
    // Three emoji are six code units; cutting at two code points never splits a pair.
    expect(truncateCodePoints('\u{1F600}\u{1F601}\u{1F602}', 2)).toBe('\u{1F600}\u{1F601}');
  });
});

describe('boundedText', () => {
  it('passes text through, control and bidi characters included', () => {
    const hostile = 'a\u0000b\u202Ec\u2066d\u001b[31m';
    expect(boundedText(hostile)).toBe(hostile);
  });

  it('cuts to 200 code points and drops blank and non-string values', () => {
    expect(boundedText('t'.repeat(500))).toHaveLength(200);
    expect(boundedText('   ')).toBeUndefined();
    expect(boundedText('')).toBeUndefined();
    expect(boundedText(42)).toBeUndefined();
    expect(boundedText(['x'])).toBeUndefined();
  });
});

describe('previewText', () => {
  it('collapses whitespace runs and trims', () => {
    expect(previewText('  fix\n\n the\tbug  ')).toBe('fix the bug');
  });

  it('cuts to 200 code points and drops empty results', () => {
    expect(previewText(`${'word '.repeat(100)}`)).toHaveLength(200);
    expect(previewText(' \n ')).toBeUndefined();
    expect(previewText(undefined)).toBeUndefined();
  });
});

describe('identifier', () => {
  it.each([
    '2.1.334',
    'claude-vscode',
    'sdk-ts',
    '0f8fad5b-d9cb-469f-a165-70867728950e',
    'ANTHROPIC_PROFILE',
    'a'.repeat(100),
  ])('accepts %s', (value) => {
    expect(identifier(value)).toBe(value);
  });

  it.each(['', 'a'.repeat(101), 'has space', 'semi;colon', 'a/b', 'line\nbreak', '\u202E2.1'])(
    'drops %j',
    (value) => {
      expect(identifier(value)).toBeUndefined();
    },
  );

  it('drops non-strings', () => {
    expect(identifier(2)).toBeUndefined();
  });
});

describe('absolutePath', () => {
  it.each([
    '/Users/me/work/app',
    'C:\\Users\\Dev\\app',
    '\\\\server\\share\\repo',
    '/mnt/c/Users/Dev',
  ])('accepts %s', (value) => {
    expect(absolutePath(value)).toBe(value);
  });

  it.each([
    'relative/path',
    'C:relative',
    '',
    '~/work',
    '/a\0b',
    `/${'p'.repeat(MAX_PATH_LENGTH)}`,
  ])('drops %j', (value) => {
    expect(absolutePath(value)).toBeUndefined();
  });

  it('keeps a path of exactly the maximum length', () => {
    const longest = `/${'p'.repeat(MAX_PATH_LENGTH - 1)}`;
    expect(absolutePath(longest)).toBe(longest);
  });

  it('drops non-strings', () => {
    expect(absolutePath({ path: '/x' })).toBeUndefined();
  });
});

describe('isoTimestamp', () => {
  it('normalizes parseable dates to ISO 8601', () => {
    expect(isoTimestamp('2026-11-30T10:00:00.000Z')).toBe('2026-11-30T10:00:00.000Z');
    expect(isoTimestamp('2026-11-30T12:00:00+02:00')).toBe('2026-11-30T10:00:00.000Z');
  });

  it('drops unparseable, oversized and non-string values', () => {
    expect(isoTimestamp('yesterday')).toBeUndefined();
    expect(isoTimestamp(`2026-11-30T10:00:00.000Z${' '.repeat(100)}`)).toBeUndefined();
    expect(isoTimestamp(1764496800000)).toBeUndefined();
  });
});

describe('restrictionMarkers (fail closed)', () => {
  it.each([
    [undefined, []],
    [null, []],
    [false, []],
    ['', []],
    [[], []],
    [['ldr'], ['ldr']],
    ['ldr', ['ldr']],
    [['ldr', 'ldr', ' ldr '], ['ldr']],
    [['', null, false], []],
    [[42], [UNRECOGNIZED_RESTRICTION_MARKER]],
    [true, [UNRECOGNIZED_RESTRICTION_MARKER]],
    [0, [UNRECOGNIZED_RESTRICTION_MARKER]],
    [{ ldr: true }, [UNRECOGNIZED_RESTRICTION_MARKER]],
    [['has space'], [UNRECOGNIZED_RESTRICTION_MARKER]],
    [['x'.repeat(101)], [UNRECOGNIZED_RESTRICTION_MARKER]],
    [
      ['ldr', 'future-marker'],
      ['ldr', 'future-marker'],
    ],
  ])('%j -> %j', (value, expected) => {
    expect(restrictionMarkers(value)).toEqual(expected);
  });

  it(`keeps at most ${MAX_RESTRICTION_MARKERS} distinct markers`, () => {
    const many = Array.from({ length: 1000 }, (_, index) => `m${index}`);
    expect(restrictionMarkers(many)).toHaveLength(MAX_RESTRICTION_MARKERS);
  });
});

describe('userPrompt', () => {
  it('returns the text of string content', () => {
    expect(userPrompt(userRecord('  Add   a test\n'))).toEqual({ prompt: 'Add a test' });
  });

  it('joins text blocks and ignores other block types', () => {
    const content = [
      { type: 'image', source: { type: 'base64', data: 'AAAA' } },
      { type: 'text', text: 'first' },
      { type: 'text', text: 'second' },
      { type: 'text', text: 7 },
      'stray string',
    ];
    expect(userPrompt(userRecord(content))).toEqual({ prompt: 'first second' });
  });

  it('is undefined for tool results, meta messages, compaction summaries and non-text content', () => {
    expect(userPrompt(userRecord([{ type: 'tool_result', content: 'out' }]))).toBeUndefined();
    expect(userPrompt(userRecord('output', { toolUseResult: { stdout: 'x' } }))).toBeUndefined();
    expect(userPrompt(userRecord('caveat', { isMeta: true }))).toBeUndefined();
    expect(userPrompt(userRecord('summary', { isCompactSummary: true }))).toBeUndefined();
    expect(userPrompt(userRecord([{ type: 'image' }]))).toBeUndefined();
    expect(userPrompt(userRecord(42))).toBeUndefined();
    expect(userPrompt(userRecord('   '))).toBeUndefined();
    expect(userPrompt({ type: 'user', message: 'not an object' })).toBeUndefined();
    expect(userPrompt({ type: 'user' })).toBeUndefined();
  });

  it('returns the command name of a slash-command message', () => {
    const text =
      '<command-message>init is running</command-message>\n<command-name>/init</command-name>\n<command-args></command-args>';
    expect(userPrompt(userRecord(text))).toEqual({ command: '/init' });
    expect(userPrompt(userRecord('<command-name>  </command-name>'))).toBeUndefined();
  });

  it('ignores the output of local slash commands', () => {
    expect(
      userPrompt(userRecord('<local-command-stdout>Total cost: 0</local-command-stdout>')),
    ).toBeUndefined();
    expect(
      userPrompt(userRecord('  <local-command-stderr>error</local-command-stderr>')),
    ).toBeUndefined();
  });
});

describe('sidecarCustomTitle', () => {
  it('reads customTitle from the sidecar document', () => {
    expect(
      sidecarCustomTitle('{"customTitle":"Renamed","by":"user","at":"2026-11-30T12:00:00.000Z"}'),
    ).toBe('Renamed');
    expect(sidecarCustomTitle('\uFEFF{\n  "customTitle": "Pretty"\n}\n')).toBe('Pretty');
  });

  it('is undefined for invalid documents and invalid titles', () => {
    expect(sidecarCustomTitle('not json')).toBeUndefined();
    expect(sidecarCustomTitle('["customTitle"]')).toBeUndefined();
    expect(sidecarCustomTitle('{"customTitle":42}')).toBeUndefined();
    expect(sidecarCustomTitle('{"customTitle":"  "}')).toBeUndefined();
    expect(sidecarCustomTitle('{"__proto__":{"customTitle":"inherited"}}')).toBeUndefined();
  });
});
