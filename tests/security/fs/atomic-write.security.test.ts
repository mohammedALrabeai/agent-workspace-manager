/**
 * Security / integrity: atomic writes never expose partial content, never leave temp files behind on
 * failure, and exclusive writes never replace anything that already exists - even under concurrency.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { isAwmError } from '../../../src/core/errors';
import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import {
  expectAwmError,
  linkDirectory,
  readFile,
  tempFilesIn,
  useTempDir,
  writeFile,
} from '../../unit/infrastructure/fs/fs-test-support';

const nfs = new NodeFileSystem();
const tmp = useTempDir('awm-sec-atomic-');

describe('failure cleanup', () => {
  it('leaves no temp file and no change when the final rename fails', async () => {
    const destination = path.join(tmp(), 'registry.json');
    writeFile(path.join(destination, 'occupant.txt'), 'occupant'); // a non-empty directory blocks the rename
    await expect(nfs.writeTextAtomic(destination, '{"revision":2}')).rejects.toSatisfy(isAwmError);
    expect(tempFilesIn(tmp())).toEqual([]);
    expect(fs.readdirSync(tmp())).toEqual(['registry.json']);
    expect(readFile(path.join(destination, 'occupant.txt'))).toBe('occupant');
  });

  it('leaves no temp file when an exclusive write is refused', async () => {
    const destination = path.join(tmp(), 'manifest.json');
    writeFile(destination, 'v1');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expectAwmError(
        nfs.writeTextAtomic(destination, `v${attempt + 2}`, { exclusive: true }),
        'AWM-FS-010',
      );
    }
    expect(fs.readdirSync(tmp())).toEqual(['manifest.json']);
    expect(readFile(destination)).toBe('v1');
  });
});

describe('exclusive writes', () => {
  it('refuses existing files, directories and dangling links', async () => {
    writeFile(path.join(tmp(), 'file.json'), 'file');
    writeFile(path.join(tmp(), 'dir.json', 'inner.txt'), 'inner');
    fs.mkdirSync(path.join(tmp(), 'gone'));
    linkDirectory(path.join(tmp(), 'gone'), path.join(tmp(), 'dangling.json'));
    fs.rmdirSync(path.join(tmp(), 'gone'));

    for (const name of ['file.json', 'dir.json', 'dangling.json']) {
      await expectAwmError(
        nfs.writeTextAtomic(path.join(tmp(), name), 'overwrite', { exclusive: true }),
        'AWM-FS-010',
      );
    }
    expect(readFile(path.join(tmp(), 'file.json'))).toBe('file');
    expect(readFile(path.join(tmp(), 'dir.json', 'inner.txt'))).toBe('inner');
    expect(fs.existsSync(path.join(tmp(), 'gone'))).toBe(false);
    expect(tempFilesIn(tmp())).toEqual([]);
  });

  it('lets exactly one of many concurrent exclusive writers win', async () => {
    const destination = path.join(tmp(), 'journal.json');
    const payloads = Array.from({ length: 12 }, (_unused, index) => `writer-${index}`);
    const outcomes = await Promise.allSettled(
      payloads.map((payload) => nfs.writeTextAtomic(destination, payload, { exclusive: true })),
    );
    const winners = outcomes.flatMap((outcome, index) =>
      outcome.status === 'fulfilled' ? [payloads[index]] : [],
    );
    const rejectionCodes = outcomes.flatMap((outcome) =>
      outcome.status === 'rejected'
        ? [isAwmError(outcome.reason) ? outcome.reason.code : 'not-an-AwmError']
        : [],
    );
    expect(winners).toHaveLength(1);
    expect(readFile(destination)).toBe(winners[0]);
    expect(rejectionCodes).toEqual(Array.from({ length: 11 }, () => 'AWM-FS-010'));
    expect(fs.readdirSync(tmp())).toEqual(['journal.json']);
  });
});

describe('atomic replacement', () => {
  it('never exposes partial or mixed content to concurrent readers', async () => {
    const file = path.join(tmp(), 'registry.json');
    const payloads = Array.from({ length: 8 }, (_unused, index) =>
      JSON.stringify({ revision: index, filler: String(index).repeat(64 * 1024) }),
    );
    const complete = new Set(payloads);
    await nfs.writeTextAtomic(file, payloads[0] ?? '');

    const writers = payloads.map((payload) => nfs.writeTextAtomic(file, payload));
    const readers = Array.from({ length: 24 }, () => nfs.readText(file, { maxBytes: 1024 * 1024 }));
    const [, reads] = await Promise.all([Promise.all(writers), Promise.all(readers)]);

    expect(reads.every((content) => complete.has(content))).toBe(true);
    expect(complete.has(readFile(file))).toBe(true);
    expect(tempFilesIn(tmp())).toEqual([]);
  });
});
