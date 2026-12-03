/**
 * Window splitting and tolerant JSONL parsing.
 */
import { describe, expect, it } from 'vitest';

import {
  completeLines,
  isRecord,
  parseRecord,
  parseWindow,
} from '../../../../../src/adapters/claude/storage/transcript-lines';

describe('completeLines', () => {
  const text = 'first\nsecond\nthird';

  it('keeps every line of a whole-file window', () => {
    expect(completeLines({ text, atStart: true, atEnd: true })).toEqual([
      'first',
      'second',
      'third',
    ]);
  });

  it('drops the partial last line of a head window', () => {
    expect(completeLines({ text, atStart: true, atEnd: false })).toEqual(['first', 'second']);
  });

  it('drops the partial first line of a tail window', () => {
    expect(completeLines({ text, atStart: false, atEnd: true })).toEqual(['second', 'third']);
  });

  it('returns nothing for a window inside one long line', () => {
    expect(completeLines({ text: 'no-newline', atStart: true, atEnd: false })).toEqual([]);
    expect(completeLines({ text: 'no-newline', atStart: false, atEnd: true })).toEqual([]);
  });
});

describe('parseRecord / isRecord', () => {
  it('accepts JSON objects only', () => {
    expect(parseRecord('{"type":"user"}')).toEqual({ type: 'user' });
    expect(parseRecord('[1,2]')).toBeUndefined();
    expect(parseRecord('42')).toBeUndefined();
    expect(parseRecord('"text"')).toBeUndefined();
    expect(parseRecord('null')).toBeUndefined();
    expect(parseRecord('{"type":')).toBeUndefined();
  });

  it('classifies values', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('x')).toBe(false);
  });
});

describe('parseWindow', () => {
  it('parses records in order, skipping blank lines and counting invalid ones', () => {
    const parsed = parseWindow({
      text: '{"a":1}\n\n   \nnot json\n{"b":2}\r\n[3]\n',
      atStart: true,
      atEnd: true,
    });
    expect(parsed.records).toEqual([{ a: 1 }, { b: 2 }]);
    expect(parsed.lineCount).toBe(4);
    expect(parsed.invalidCount).toBe(2);
    expect(parsed.firstLineInvalid).toBe(false);
    expect(parsed.hasContent).toBe(true);
  });

  it('flags an invalid first line of the file (blank lines before it do not count)', () => {
    const parsed = parseWindow({ text: '\n{broken\n{"a":1}\n', atStart: true, atEnd: true });
    expect(parsed.firstLineInvalid).toBe(true);
    expect(parsed.records).toEqual([{ a: 1 }]);
  });

  it('never flags the first complete line of a tail window (it is not the file start)', () => {
    const parsed = parseWindow({ text: 'cut\n{broken\n{"a":1}\n', atStart: false, atEnd: true });
    expect(parsed.firstLineInvalid).toBe(false);
    expect(parsed.invalidCount).toBe(1);
  });

  it('strips a byte order mark at the start of the file', () => {
    const parsed = parseWindow({ text: '﻿{"a":1}\n', atStart: true, atEnd: true });
    expect(parsed.records).toEqual([{ a: 1 }]);
    expect(parsed.firstLineInvalid).toBe(false);
  });

  it('reports content even when every line was cut off', () => {
    const parsed = parseWindow({ text: '{"huge":"xxxx', atStart: true, atEnd: false });
    expect(parsed).toEqual({
      records: [],
      lineCount: 0,
      invalidCount: 0,
      firstLineInvalid: false,
      hasContent: true,
    });
  });

  it('reports no content for empty and whitespace-only windows', () => {
    expect(parseWindow({ text: '', atStart: true, atEnd: true }).hasContent).toBe(false);
    expect(parseWindow({ text: ' \n\t\r\n', atStart: true, atEnd: true }).hasContent).toBe(false);
  });
});
