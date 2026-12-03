/**
 * Transcript file names and the validation of path segments (session ids, project folder names).
 */
import { describe, expect, it } from 'vitest';

import {
  isTranscriptFileName,
  requireProjectDirName,
  requireSessionId,
  sessionIdOfTranscriptFileName,
} from '../../../../../src/adapters/claude/storage/names';
import { expectThrownAwmError } from '../../../../fixtures/transcripts/support';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('isTranscriptFileName', () => {
  it.each([
    [`${ID}.jsonl`, true],
    [`${ID.toUpperCase()}.jsonl`, true],
    ['0F8FAD5B-d9cb-469f-A165-70867728950e.jsonl', true],
    [`${ID}.JSONL`, false],
    [`agent-${ID}.jsonl`, false],
    ['agent-a1b2c3d4.jsonl', false],
    [`${ID}.jsonl.superseded-1764590000000`, false],
    [`${ID}.orphaned-1764590000000-ab12.jsonl`, false],
    [`${ID}.jsonl.compact.tmp.9f8e7d`, false],
    [`${ID}.json`, false],
    [ID, false],
    [`${ID}.jsonl.bak`, false],
    [`x${ID}.jsonl`, false],
    ['.jsonl', false],
    ['', false],
    [`${ID}/../x.jsonl`, false],
  ])('%s -> %s', (name, expected) => {
    expect(isTranscriptFileName(name)).toBe(expected);
  });

  it('is false for non-string input from untrusted callers', () => {
    expect(isTranscriptFileName(42 as unknown as string)).toBe(false);
  });
});

describe('sessionIdOfTranscriptFileName', () => {
  it('returns the id with its on-disk letter case', () => {
    expect(sessionIdOfTranscriptFileName(`${ID}.jsonl`)).toBe(ID);
    expect(sessionIdOfTranscriptFileName(`${ID.toUpperCase()}.jsonl`)).toBe(ID.toUpperCase());
  });

  it('returns undefined for any other name', () => {
    expect(sessionIdOfTranscriptFileName(`agent-${ID}.jsonl`)).toBeUndefined();
    expect(sessionIdOfTranscriptFileName('...jsonl')).toBeUndefined();
  });
});

describe('requireSessionId', () => {
  it('accepts UUIDs in any letter case without changing them', () => {
    expect(requireSessionId(ID)).toBe(ID);
    expect(requireSessionId(ID.toUpperCase())).toBe(ID.toUpperCase());
  });

  it.each(['', '..', '.', '../x', `${ID}/..`, `${ID}\\..`, `${ID} `, 'not-a-uuid', `${ID}.jsonl`])(
    'refuses %j with AWM-VAL-001',
    (value) => {
      const error = expectThrownAwmError(() => requireSessionId(value), 'AWM-VAL-001');
      expect(error.details).toEqual({ field: 'sessionId', reason: 'not-a-uuid' });
    },
  );

  it('refuses non-string input', () => {
    expectThrownAwmError(() => requireSessionId(undefined as unknown as string), 'AWM-VAL-001');
  });
});

describe('requireProjectDirName', () => {
  it.each([
    '-Users-me-work-app',
    'C--Users-Dev-My-Project',
    'awm_custom-name',
    `${'a'.repeat(200)}-zik0zk`,
  ])('accepts %s', (name) => {
    expect(requireProjectDirName(name)).toBe(name);
  });

  it.each(['', '.', '..', 'a/b', 'a\\b', '../x', 'C:x', 'a\0b', '/'])('refuses %j', (name) => {
    const error = expectThrownAwmError(() => requireProjectDirName(name), 'AWM-VAL-001');
    expect(error.details).toEqual({ field: 'projectDirName', reason: 'not-a-folder-name' });
  });

  it('refuses non-string input', () => {
    expectThrownAwmError(() => requireProjectDirName(null as unknown as string), 'AWM-VAL-001');
  });
});
