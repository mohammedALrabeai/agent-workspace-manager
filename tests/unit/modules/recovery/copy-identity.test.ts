import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../../../../src/infrastructure/fs/node-file-system';
import {
  TEMP_NAME_SUFFIX,
  isCopiedEntryName,
  isFileMadeOfSource,
  isTemporarySiblingOf,
  isTreeMadeOfSource,
  sha256OfPrefix,
  temporarySiblingOf,
  treeDigest,
} from '../../../../src/modules/recovery/copy-identity';
import {
  expectAwmError,
  isWindowsHost,
  useTempDir,
  uuidOf,
  writeFile,
} from './recovery-test-support';

const tmp = useTempDir('awm-copy-identity-');
const nfs = new NodeFileSystem();
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('temporary names', () => {
  it('builds a hidden sibling that is not a conversation file and recognizes it again', () => {
    const destination = path.join(tmp(), 'project', `${uuidOf(1)}.jsonl`);
    const temp = temporarySiblingOf(destination, uuidOf(2));
    expect(temp).toBe(
      path.join(tmp(), 'project', `.${uuidOf(1)}.jsonl.${uuidOf(2)}${TEMP_NAME_SUFFIX}`),
    );
    expect(temp.endsWith('.jsonl')).toBe(false);
    expect(isTemporarySiblingOf(temp, destination)).toBe(true);
    expect(isTemporarySiblingOf(destination, destination)).toBe(false);
    expect(isTemporarySiblingOf(path.join(tmp(), 'other', path.basename(temp)), destination)).toBe(
      false,
    );
    expect(isTemporarySiblingOf(path.join(tmp(), 'project', 'x.awm-tmp'), destination)).toBe(false);
    expect(isTemporarySiblingOf(path.join(tmp(), 'project', '..awm-tmp'), destination)).toBe(false);
  });

  it('refuses tokens that could change the path', async () => {
    const destination = path.join(tmp(), 'a.jsonl');
    for (const token of ['', 'short', '../../escape', 'with/slash-123', `x${'y'.repeat(70)}`]) {
      await expectAwmError(
        Promise.resolve().then(() => temporarySiblingOf(destination, token)),
        'AWM-VAL-001',
      );
    }
  });

  it('treats credential-like names as never copied', () => {
    expect(isCopiedEntryName('agent-1.jsonl')).toBe(true);
    expect(isCopiedEntryName('.credentials.json')).toBe(false);
    expect(isCopiedEntryName('oauth-cache')).toBe(false);
  });
});

describe('treeDigest', () => {
  function tree(root: string): void {
    writeFile(path.join(root, 'a.jsonl'), 'a\n');
    writeFile(path.join(root, 'nested', 'b.jsonl'), 'b\n');
    fs.mkdirSync(path.join(root, 'empty'));
  }

  it('is the same for equal trees and changes with content, names, sizes and structure', async () => {
    const one = path.join(tmp(), 'one');
    const two = path.join(tmp(), 'two');
    tree(one);
    tree(two);
    const digest = await treeDigest(nfs, one, { foreignEntries: 'skip' });
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await treeDigest(nfs, two, { foreignEntries: 'include' })).toBe(digest);

    const changes: Array<() => void> = [
      () => writeFile(path.join(two, 'a.jsonl'), 'A\n'),
      () => writeFile(path.join(two, 'a.jsonl'), 'a\nmore\n'),
      () => writeFile(path.join(two, 'c.jsonl'), ''),
      () => fs.rmSync(path.join(two, 'empty'), { recursive: true }),
      () => fs.renameSync(path.join(two, 'nested'), path.join(two, 'renamed')),
    ];
    for (const change of changes) {
      fs.rmSync(two, { recursive: true });
      tree(two);
      change();
      expect(await treeDigest(nfs, two, { foreignEntries: 'include' })).not.toBe(digest);
    }
  });

  it("skips what a copy never takes along in the source, and counts it in a copy ('include')", async () => {
    const source = path.join(tmp(), 'source');
    const plain = path.join(tmp(), 'plain');
    tree(source);
    tree(plain);
    writeFile(path.join(source, '.credentials.json'), 'never');
    writeFile(path.join(source, 'token-store', 'x.json'), 'never');
    if (!isWindowsHost) fs.symlinkSync(plain, path.join(source, 'link'), 'dir');
    const expected = await treeDigest(nfs, plain, { foreignEntries: 'include' });
    expect(await treeDigest(nfs, source, { foreignEntries: 'skip' })).toBe(expected);
    expect(await treeDigest(nfs, source, { foreignEntries: 'include' })).not.toBe(expected);
    if (!isWindowsHost) {
      fs.symlinkSync(source, path.join(plain, 'link'), 'dir');
      expect(await treeDigest(nfs, plain, { foreignEntries: 'skip' })).toBe(expected);
      expect(await treeDigest(nfs, plain, { foreignEntries: 'include' })).not.toBe(expected);
    }
  });
});

describe('made of the source', () => {
  it('hashes exactly the requested prefix', async () => {
    const file = path.join(tmp(), 'f');
    writeFile(file, 'abcdef');
    expect(await sha256OfPrefix(nfs, file, 3)).toBe(sha('abc'));
    expect(await sha256OfPrefix(nfs, file, 0)).toBe(sha(''));
    // Shorter than asked for: what is there.
    expect(await sha256OfPrefix(nfs, file, 100)).toBe(sha('abcdef'));
  });

  it('accepts the identical file and a prefix, nothing else', async () => {
    const source = path.join(tmp(), 'source.jsonl');
    const copy = path.join(tmp(), 'copy.jsonl');
    writeFile(source, 'line 1\nline 2\n');
    const check = async (content: string): Promise<boolean> => {
      writeFile(copy, content);
      const info = await nfs.lstat(copy);
      if (info === undefined) throw new Error('missing');
      return isFileMadeOfSource(nfs, copy, info, source);
    };
    expect(await check('line 1\nline 2\n')).toBe(true);
    expect(await check('line 1\nli')).toBe(true);
    expect(await check('')).toBe(true);
    expect(await check('line 1\nline 2\nline 3\n')).toBe(false);
    expect(await check('LINE 1\n')).toBe(false);

    const info = await nfs.lstat(copy);
    if (info === undefined) throw new Error('missing');
    expect(await isFileMadeOfSource(nfs, copy, info, path.join(tmp(), 'missing'))).toBe(false);
    expect(await isFileMadeOfSource(nfs, copy, info, tmp())).toBe(false);
    const directory = await nfs.lstat(tmp());
    if (directory === undefined) throw new Error('missing');
    expect(await isFileMadeOfSource(nfs, tmp(), directory, source)).toBe(false);
  });

  it('accepts a folder only when everything in it comes from the source folder', async () => {
    const source = path.join(tmp(), 'src');
    const copy = path.join(tmp(), 'dst');
    writeFile(path.join(source, 'a.jsonl'), 'aaa\n');
    writeFile(path.join(source, 'nested', 'b.jsonl'), 'bbb\n');
    fs.mkdirSync(copy);
    expect(await isTreeMadeOfSource(nfs, copy, source)).toBe(true);
    writeFile(path.join(copy, 'nested', 'b.jsonl'), 'bb');
    expect(await isTreeMadeOfSource(nfs, copy, source)).toBe(true);
    writeFile(path.join(copy, 'oauth-token.json'), '');
    expect(await isTreeMadeOfSource(nfs, copy, source)).toBe(false);
    fs.rmSync(path.join(copy, 'oauth-token.json'));
    writeFile(path.join(copy, 'a.jsonl', 'file-where-a-file-was'), '');
    expect(await isTreeMadeOfSource(nfs, copy, source)).toBe(false);
    expect(await isTreeMadeOfSource(nfs, copy, path.join(source, 'a.jsonl'))).toBe(false);
  });
});
