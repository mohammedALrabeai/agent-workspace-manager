/**
 * Security: no value can steer a path outside the session it names. Session ids are validated as UUIDs and
 * project folder names as single plain segments before any path is built or any file is touched; the
 * encoder only ever produces [A-Za-z0-9-] names; the reader derives the sidecar path from a validated id.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClaudeLayoutService } from '../../../src/adapters/claude/storage/layout';
import { encodeProjectDirName } from '../../../src/adapters/claude/storage/project-dir-name';
import { BoundedTranscriptReader } from '../../../src/adapters/claude/storage/transcript-reader';
import { toPlatformId } from '../../../src/adapters/platforms';
import type { FileSystem } from '../../../src/infrastructure/fs/types';
import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import { createTempDir, type TempDir } from '../../support/fakes';
import {
  projectDir,
  testUuid,
  typicalSession,
  writeTranscript,
} from '../../fixtures/transcripts/builder';
import { expectAwmError, testPlatform } from '../../fixtures/transcripts/support';

const PROJECT = '-work-app';
const ID = testUuid(51);

let tmp: TempDir;
let configDir: string;
let nfs: NodeFileSystem;

beforeEach(async () => {
  tmp = await createTempDir('awm-sec-claude-traversal-');
  configDir = path.join(tmp.path, 'account');
  nfs = new NodeFileSystem();
});

afterEach(async () => {
  await tmp.cleanup();
});

/** Spies on every FileSystem method used by the adapter, so "no access at all" can be asserted. */
function spyAll(fs: FileSystem): Array<ReturnType<typeof vi.spyOn>> {
  return (['lstat', 'stat', 'readRange', 'readText', 'readdir', 'exists', 'realpath'] as const).map(
    (method) => vi.spyOn(fs, method),
  );
}

describe('layout: session artifacts', () => {
  const layout = (): ClaudeLayoutService =>
    new ClaudeLayoutService({
      fs: nfs,
      platform: testPlatform(toPlatformId(process.platform), path.join(tmp.path, 'home')),
    });

  it.each([
    `../../${ID}`,
    `${ID}/../../../etc`,
    `${ID}\\..\\..`,
    '..',
    '.',
    '',
    `${ID}\0`,
    `${ID}.jsonl`,
    'agent-abc',
  ])('refuses session id %j before any file access', async (sessionId) => {
    const spies = spyAll(nfs);
    await expectAwmError(layout().sessionArtifacts(configDir, PROJECT, sessionId), 'AWM-VAL-001');
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it.each(['..', '.', '../other-account/projects/-work-app', 'a/b', 'a\\b', 'C:\\x', '', 'x\0y'])(
    'refuses project folder %j before any file access',
    async (folder) => {
      const spies = spyAll(nfs);
      await expectAwmError(layout().sessionArtifacts(configDir, folder, ID), 'AWM-VAL-001');
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    },
  );

  it('only ever touches paths inside the session’s own folders', async () => {
    await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const spy = vi.spyOn(nfs, 'lstat');
    await layout().sessionArtifacts(configDir, PROJECT, ID);
    const allowedRoots = [
      path.join(configDir, 'projects', PROJECT),
      path.join(configDir, 'file-history'),
    ];
    for (const [target] of spy.mock.calls) {
      expect(
        allowedRoots.some((root) => target === root || target.startsWith(`${root}${path.sep}`)),
      ).toBe(true);
    }
  });
});

describe('transcript reader', () => {
  it('refuses file names whose "id" would escape the folder, before any file access', async () => {
    const folder = projectDir(configDir, PROJECT);
    await mkdir(folder, { recursive: true });
    // A planted sidecar one level up: an id of ".." would make "<folder>/../custom-title.json" reachable.
    await writeFile(
      path.join(configDir, 'projects', 'custom-title.json'),
      '{"customTitle":"planted"}',
    );
    const spies = spyAll(nfs);
    const reader = new BoundedTranscriptReader({ fs: nfs });
    for (const name of ['...jsonl', '..jsonl', '.jsonl', `..${path.sep}${ID}.jsonl.x`]) {
      await expectAwmError(reader.read(path.join(folder, name), { previews: true }), 'AWM-VAL-001');
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('builds the sidecar path from the validated id only', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const spy = vi.spyOn(nfs, 'lstat');
    await new BoundedTranscriptReader({ fs: nfs }).read(file, { previews: false });
    const sessionFolder = path.join(projectDir(configDir, PROJECT), ID);
    expect(spy.mock.calls.map(([target]) => target)).toEqual([
      projectDir(configDir, PROJECT),
      file,
      sessionFolder,
    ]);
  });
});

describe('encoder output is always one safe segment', () => {
  it('never produces separators, dots or other special characters', () => {
    const hostile = [
      '../../..',
      '..\\..\\Windows\\System32',
      'C:\\..\\..',
      '/a/./b/../c',
      '\u0000/\u202E/\u2028',
      '\\\\?\\C:\\x',
      `/${'..'.repeat(300)}`,
    ];
    for (const input of hostile) expect(encodeProjectDirName(input)).toMatch(/^[A-Za-z0-9-]+$/);
  });

  it('holds for random input', () => {
    let seed = 42;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let round = 0; round < 500; round++) {
      const length = 1 + Math.floor(random() * 400);
      const input = Array.from({ length }, () =>
        String.fromCharCode(Math.floor(random() * 0x10000)),
      ).join('');
      expect(encodeProjectDirName(input)).toMatch(/^[A-Za-z0-9-]+$/);
    }
  });
});
