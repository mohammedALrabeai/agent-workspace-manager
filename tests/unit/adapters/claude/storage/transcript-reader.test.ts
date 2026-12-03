/**
 * BoundedTranscriptReader against synthetic transcripts in a temp directory (real NodeFileSystem), plus an
 * in-memory file system for fault injection.
 */
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BoundedTranscriptReader,
  CUSTOM_TITLE_SIDECAR_MAX_BYTES,
  DEFAULT_TRANSCRIPT_WINDOW_BYTES,
  MAX_TRANSCRIPT_WINDOW_BYTES,
} from '../../../../../src/adapters/claude/storage/transcript-reader';
import { AwmError } from '../../../../../src/core/errors';
import { NodeFileSystem } from '../../../../../src/infrastructure/fs/node-file-system';
import { createTempDir, type TempDir } from '../../../../support/fakes';
import {
  TranscriptBuilder,
  projectDir,
  testUuid,
  typicalSession,
  writeCustomTitleSidecar,
  writeTranscript,
} from '../../../../fixtures/transcripts/builder';
import { MemoryFileSystem } from '../../../../fixtures/transcripts/memory-file-system';
import { expectAwmError, memoryLogger } from '../../../../fixtures/transcripts/support';

const PROJECT = '-work-app';
const ID = testUuid(1);
const WINDOW = 1024;

let tmp: TempDir;
let configDir: string;
let nfs: NodeFileSystem;

beforeEach(async () => {
  tmp = await createTempDir('awm-claude-reader-');
  configDir = path.join(tmp.path, 'account-a');
  nfs = new NodeFileSystem();
});

afterEach(async () => {
  await tmp.cleanup();
});

function newReader(options: { cacheEntries?: number } = {}): BoundedTranscriptReader {
  return new BoundedTranscriptReader({ fs: nfs, ...options });
}

/** A transcript larger than two windows: head and tail separated by padding. */
function largeSession(id = ID): TranscriptBuilder {
  return new TranscriptBuilder({
    sessionId: id,
    cwd: '/work/app',
    version: '2.1.330',
    gitBranch: 'start',
  })
    .user('First synthetic prompt')
    .customTitle('Head custom title')
    .aiTitle('Head AI title')
    .assistant('first reply')
    .padTo(5 * WINDOW, 200)
    .aiTitle('Tail AI title')
    .lastPrompt('Latest synthetic prompt')
    .summary('Synthetic summary')
    .record({ type: 'assistant', gitBranch: 'end', version: '2.1.334', message: { content: [] } });
}

describe('small transcripts (one read)', () => {
  it('derives the metadata of a typical session', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const metadata = await newReader().read(file, { previews: true });
    expect(metadata).toEqual({
      sessionId: ID,
      isSidechain: false,
      title: 'Synthetic feature work',
      titleSource: 'ai',
      lastPrompt: 'Add a synthetic feature to the demo app',
      firstPrompt: 'Add a synthetic feature to the demo app',
      cwd: '/work/app',
      gitBranch: 'main',
      createdAt: '2026-11-30T10:00:01.000Z',
      creatorVersion: '2.1.334',
      lastWriterVersion: '2.1.334',
      entrypoint: 'cli',
      owner: {
        accountUuid: testUuid(1, '11111111'),
        organizationUuid: testUuid(2, '22222222'),
        restricted: [],
      },
      hasConversation: true,
      health: 'ok',
    });
  });

  it('reads the file once, with O_NOFOLLOW', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const spy = vi.spyOn(nfs, 'readRange');
    await newReader().read(file, { previews: false });
    const transcriptReads = spy.mock.calls.filter(([target]) => target === file);
    expect(transcriptReads).toHaveLength(1);
    expect(transcriptReads[0]?.slice(1)).toEqual([
      0,
      (await nfs.lstat(file))?.sizeBytes,
      { noFollow: true },
    ]);
  });

  it('omits prompt previews when previews are disabled', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const metadata = await newReader().read(file, { previews: false });
    expect(metadata).not.toHaveProperty('firstPrompt');
    expect(metadata).not.toHaveProperty('lastPrompt');
    expect(metadata.title).toBe('Synthetic feature work');
  });

  it('reports an empty file as empty without reading it', async () => {
    const file = await writeTranscript(configDir, PROJECT, { sessionId: ID, text: '' });
    const spy = vi.spyOn(nfs, 'readRange');
    const metadata = await newReader().read(file, { previews: true });
    expect(metadata).toEqual({
      sessionId: ID,
      isSidechain: false,
      hasConversation: false,
      health: 'empty',
    });
    expect(spy.mock.calls.filter(([target]) => target === file)).toHaveLength(0);
  });

  it('keeps the session id letter case of the file name', async () => {
    const upper = ID.toUpperCase();
    const file = await writeTranscript(configDir, PROJECT, typicalSession(upper));
    expect((await newReader().read(file, { previews: false })).sessionId).toBe(upper);
  });
});

describe('large transcripts (head and tail windows)', () => {
  it('reads exactly one head and one tail window', async () => {
    const file = await writeTranscript(configDir, PROJECT, largeSession());
    const size = (await nfs.lstat(file))?.sizeBytes ?? 0;
    expect(size).toBeGreaterThan(2 * WINDOW);
    const spy = vi.spyOn(nfs, 'readRange');
    await newReader().read(file, { previews: true, windowBytes: WINDOW });
    expect(
      spy.mock.calls.filter(([target]) => target === file).map((call) => call.slice(1)),
    ).toEqual([
      [0, WINDOW, { noFollow: true }],
      [size - WINDOW, WINDOW, { noFollow: true }],
    ]);
  });

  it('derives head values from the head and current values from the tail', async () => {
    const file = await writeTranscript(configDir, PROJECT, largeSession());
    const metadata = await newReader().read(file, { previews: true, windowBytes: WINDOW });
    expect(metadata).toMatchObject({
      title: 'Head custom title',
      titleSource: 'custom',
      firstPrompt: 'First synthetic prompt',
      lastPrompt: 'Latest synthetic prompt',
      summary: 'Synthetic summary',
      cwd: '/work/app',
      gitBranch: 'end',
      creatorVersion: '2.1.330',
      lastWriterVersion: '2.1.334',
      health: 'ok',
    });
  });

  it('unites the hybrid organizations of the head and tail windows, never the padding between them', async () => {
    const headOrg = testUuid(1, '33333333');
    const middleOrg = testUuid(2, '33333333');
    const tailOrg = testUuid(3, '33333333');
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user('First synthetic prompt')
      .hybridOrganization({ organizationUuid: headOrg })
      .padTo(3 * WINDOW, 200)
      .hybridOrganization({ organizationUuid: middleOrg })
      .padTo(6 * WINDOW, 200)
      .hybridOrganization({ organizationUuid: tailOrg, accountUuid: testUuid(4, '11111111') })
      .hybridOrganization({ organizationUuid: headOrg })
      .sessionOwner({ accountUuid: testUuid(4, '11111111'), organizationUuid: tailOrg });
    const file = await writeTranscript(configDir, PROJECT, builder);
    const metadata = await newReader().read(file, { previews: false, windowBytes: WINDOW });
    expect(metadata.hybridOrganizationUuids).toEqual([headOrg, tailOrg]);
    expect(metadata.owner).toEqual({
      accountUuid: testUuid(4, '11111111'),
      organizationUuid: tailOrg,
      restricted: [],
    });
    const small = await writeTranscript(
      configDir,
      PROJECT,
      typicalSession(testUuid(2)).hybridOrganization({ organizationUuid: middleOrg }),
    );
    expect((await newReader().read(small, { previews: false })).hybridOrganizationUuids).toEqual([
      middleOrg,
    ]);
  });

  it('uses the default 64 KiB window', async () => {
    const file = await writeTranscript(
      configDir,
      PROJECT,
      largeSession().padTo(3 * DEFAULT_TRANSCRIPT_WINDOW_BYTES, 4000),
    );
    const spy = vi.spyOn(nfs, 'readRange');
    await newReader().read(file, { previews: false });
    const lengths = spy.mock.calls
      .filter(([target]) => target === file)
      .map(([, , length]) => length);
    expect(lengths).toEqual([DEFAULT_TRANSCRIPT_WINDOW_BYTES, DEFAULT_TRANSCRIPT_WINDOW_BYTES]);
  });

  it('reads a file of exactly two windows in one piece', async () => {
    const builder = new TranscriptBuilder({ sessionId: ID }).user('p');
    const filler = 2 * WINDOW - builder.byteLength() - 1;
    const text = `${builder.text()}${'x'.repeat(filler)}\n`;
    expect(Buffer.byteLength(text)).toBe(2 * WINDOW);
    const file = await writeTranscript(configDir, PROJECT, { sessionId: ID, text });
    const spy = vi.spyOn(nfs, 'readRange');
    const metadata = await newReader().read(file, { previews: false, windowBytes: WINDOW });
    expect(
      spy.mock.calls.filter(([target]) => target === file).map((call) => call.slice(1, 3)),
    ).toEqual([[0, 2 * WINDOW]]);
    expect(metadata.health).toBe('ok');
  });
});

describe('custom-title sidecar', () => {
  it('is used when the tail has no custom title', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    await writeCustomTitleSidecar(projectDir(configDir, PROJECT), ID, {
      customTitle: 'Renamed in the panel',
    });
    expect(await newReader().read(file, { previews: false })).toMatchObject({
      title: 'Renamed in the panel',
      titleSource: 'custom',
    });
  });

  it('loses to a custom-title record in the tail', async () => {
    const file = await writeTranscript(
      configDir,
      PROJECT,
      typicalSession(ID).customTitle('Renamed with /rename'),
    );
    await writeCustomTitleSidecar(projectDir(configDir, PROJECT), ID, {
      customTitle: 'Panel name',
    });
    const spy = vi.spyOn(nfs, 'lstat');
    expect((await newReader().read(file, { previews: false })).title).toBe('Renamed with /rename');
    expect(spy.mock.calls.some(([target]) => target.endsWith('custom-title.json'))).toBe(false);
  });

  it('beats a custom-title record that only appears in the head window', async () => {
    const file = await writeTranscript(configDir, PROJECT, largeSession());
    await writeCustomTitleSidecar(projectDir(configDir, PROJECT), ID, {
      customTitle: 'Sidecar title',
    });
    const metadata = await newReader().read(file, { previews: false, windowBytes: WINDOW });
    expect(metadata.title).toBe('Sidecar title');
  });

  it('is read with one bounded O_NOFOLLOW read', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const sidecar = await writeCustomTitleSidecar(projectDir(configDir, PROJECT), ID, {
      customTitle: 'Bounded',
    });
    const spy = vi.spyOn(nfs, 'readRange');
    await newReader().read(file, { previews: false });
    expect(
      spy.mock.calls.filter(([target]) => target === sidecar).map((call) => call.slice(1)),
    ).toEqual([[0, CUSTOM_TITLE_SIDECAR_MAX_BYTES, { noFollow: true }]]);
  });

  it.each([
    [
      'larger than 16 KiB',
      JSON.stringify({
        customTitle: 'Too big',
        padding: 'p'.repeat(CUSTOM_TITLE_SIDECAR_MAX_BYTES),
      }),
    ],
    ['not JSON', 'customTitle = nope'],
    ['without customTitle', JSON.stringify({ by: 'user' })],
  ])('is ignored when %s', async (_label, content) => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    await writeCustomTitleSidecar(projectDir(configDir, PROJECT), ID, content);
    expect(await newReader().read(file, { previews: false })).toMatchObject({
      title: 'Synthetic feature work',
      titleSource: 'ai',
    });
  });

  it('is ignored when the sidecar path is a folder', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    await mkdir(path.join(projectDir(configDir, PROJECT), ID, 'custom-title.json'), {
      recursive: true,
    });
    expect((await newReader().read(file, { previews: false })).titleSource).toBe('ai');
  });

  it('is ignored when the session folder is a file', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    await writeFile(path.join(projectDir(configDir, PROJECT), ID), 'not a folder');
    expect((await newReader().read(file, { previews: false })).titleSource).toBe('ai');
  });
});

describe('cache', () => {
  it('serves an unchanged file from the cache without reading it again', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const reader = newReader();
    const first = await reader.read(file, { previews: false });
    const spy = vi.spyOn(nfs, 'readRange');
    const second = await reader.read(file, { previews: false });
    expect(second).toEqual(first);
    expect(spy.mock.calls.filter(([target]) => target === file)).toHaveLength(0);
  });

  it('re-reads a file that changed (size/mtime)', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const reader = newReader();
    await reader.read(file, { previews: false });
    await appendFile(
      file,
      `${JSON.stringify({ type: 'custom-title', customTitle: 'Appended', sessionId: ID })}\n`,
    );
    expect((await reader.read(file, { previews: false })).title).toBe('Appended');
  });

  it('keeps separate entries per previews setting and window size', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const reader = newReader();
    expect((await reader.read(file, { previews: false })).firstPrompt).toBeUndefined();
    expect((await reader.read(file, { previews: true })).firstPrompt).toBe(
      'Add a synthetic feature to the demo app',
    );
    const spy = vi.spyOn(nfs, 'readRange');
    await reader.read(file, { previews: true, windowBytes: 512 });
    expect(spy.mock.calls.filter(([target]) => target === file).length).toBeGreaterThan(0);
  });

  it('looks up the sidecar title again on a cache hit', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const reader = newReader();
    expect((await reader.read(file, { previews: false })).title).toBe('Synthetic feature work');
    await writeCustomTitleSidecar(projectDir(configDir, PROJECT), ID, {
      customTitle: 'Renamed later',
    });
    expect((await reader.read(file, { previews: false })).title).toBe('Renamed later');
  });

  it('evicts the least recently used entry', async () => {
    const [a, b] = [testUuid(11), testUuid(12)];
    const fileA = await writeTranscript(configDir, PROJECT, typicalSession(a));
    const fileB = await writeTranscript(configDir, PROJECT, typicalSession(b));
    const reader = newReader({ cacheEntries: 1 });
    await reader.read(fileA, { previews: false });
    await reader.read(fileB, { previews: false });
    const spy = vi.spyOn(nfs, 'readRange');
    await reader.read(fileA, { previews: false });
    expect(spy.mock.calls.filter(([target]) => target === fileA)).toHaveLength(1);
  });

  it('refuses an invalid cache size', () => {
    expect(() => newReader({ cacheEntries: 0 })).toThrow(AwmError);
  });
});

describe('input validation and errors', () => {
  it.each([0, -1, 1.5, MAX_TRANSCRIPT_WINDOW_BYTES + 1, Number.NaN])(
    'refuses windowBytes %s',
    async (windowBytes) => {
      const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
      await expectAwmError(newReader().read(file, { previews: false, windowBytes }), 'AWM-VAL-001');
    },
  );

  it('accepts the largest allowed window', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const metadata = await newReader().read(file, {
      previews: false,
      windowBytes: MAX_TRANSCRIPT_WINDOW_BYTES,
    });
    expect(metadata.health).toBe('ok');
  });

  it.each([
    ['a relative path', `projects/${PROJECT}/${ID}.jsonl`],
    ['a subagent transcript', `/abs/projects/${PROJECT}/${ID}/subagents/agent-abc.jsonl`],
    ['a superseded copy', `/abs/projects/${PROJECT}/${ID}.jsonl.superseded-1764590000000`],
    ['a non-uuid name', `/abs/projects/${PROJECT}/notes.jsonl`],
    ['an empty path', ''],
  ])('refuses %s before any file access', async (_label, filePath) => {
    const spy = vi.spyOn(nfs, 'lstat');
    const error = await expectAwmError(
      newReader().read(filePath, { previews: false }),
      'AWM-VAL-001',
    );
    expect(error.details).toEqual({ field: 'transcriptPath', reason: 'not-a-transcript-path' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('reports a missing transcript and a missing project folder as AWM-SES-001', async () => {
    await mkdir(projectDir(configDir, PROJECT), { recursive: true });
    await expectAwmError(
      newReader().read(path.join(projectDir(configDir, PROJECT), `${ID}.jsonl`), {
        previews: false,
      }),
      'AWM-SES-001',
    );
    await expectAwmError(
      newReader().read(path.join(configDir, 'projects', 'absent', `${ID}.jsonl`), {
        previews: false,
      }),
      'AWM-SES-001',
    );
  });

  it('refuses a folder named like a transcript with AWM-FS-002', async () => {
    const folder = path.join(projectDir(configDir, PROJECT), `${ID}.jsonl`);
    await mkdir(folder, { recursive: true });
    const error = await expectAwmError(newReader().read(folder, { previews: false }), 'AWM-FS-002');
    expect(error.details).toEqual({ reason: 'not-a-regular-file' });
  });
});

describe('read failures (in-memory file system)', () => {
  const folder = '/cfg/projects/-work-app';
  const file = `${folder}/${ID}.jsonl`;

  function memoryReader(
    fs: MemoryFileSystem,
    logger = memoryLogger().logger,
  ): BoundedTranscriptReader {
    return new BoundedTranscriptReader({ fs, platform: 'linux', logger });
  }

  function memoryFs(): MemoryFileSystem {
    return new MemoryFileSystem().dir(folder).file(file, typicalSession(ID).text());
  }

  it('maps a transcript that vanished after the check to AWM-SES-001', async () => {
    const fs = memoryFs();
    const vanished = new AwmError('AWM-FS-001', { details: { errno: 'ENOENT' } });
    vi.spyOn(fs, 'readRange').mockRejectedValueOnce(vanished);
    const error = await expectAwmError(
      memoryReader(fs).read(file, { previews: false }),
      'AWM-SES-001',
    );
    expect(error.details).toEqual({ reason: 'transcript-vanished' });
    expect(error.cause).toBe(vanished);
  });

  it('refuses the read when an earlier check fails (failure injected on the folder)', async () => {
    const fs = memoryFs().failNext(folder, new AwmError('AWM-PERM-001'));
    await expectAwmError(memoryReader(fs).read(file, { previews: false }), 'AWM-PERM-001');
    expect(fs.callsFor(file)).toEqual([]);
  });

  it('passes other read failures through as AwmErrors', async () => {
    const fs = memoryFs();
    vi.spyOn(fs, 'readRange').mockRejectedValueOnce(
      Object.assign(new Error('denied'), { code: 'EACCES' }),
    );
    await expectAwmError(memoryReader(fs).read(file, { previews: false }), 'AWM-PERM-001');
    vi.spyOn(fs, 'readRange').mockRejectedValueOnce(new AwmError('AWM-FS-005'));
    await expectAwmError(memoryReader(fs).read(file, { previews: false }), 'AWM-FS-005');
    vi.spyOn(fs, 'readRange').mockRejectedValueOnce(new Error('unexpected'));
    await expectAwmError(memoryReader(fs).read(file, { previews: false }), 'AWM-FS-002');
  });

  it('treats an unreadable sidecar as absent and logs only an error code', async () => {
    const sidecarFolder = `${folder}/${ID}`;
    const sidecar = `${sidecarFolder}/custom-title.json`;
    const fs = memoryFs().dir(sidecarFolder).file(sidecar, '{"customTitle":"Secret title"}');
    vi.spyOn(fs, 'readRange').mockImplementation(async (target, position, length) => {
      if (target === sidecar) throw new AwmError('AWM-PERM-001');
      return MemoryFileSystem.prototype.readRange.call(fs, target, position, length, {
        noFollow: true,
      });
    });
    const { logger, sink } = memoryLogger();
    const metadata = await memoryReader(fs, logger).read(file, { previews: false });
    expect(metadata.titleSource).toBe('ai');
    const logged = sink.lines.map((entry) => entry.line).join('\n');
    expect(logged).toContain('AWM-PERM-001');
    expect(logged).not.toContain('Secret title');
    expect(logged).not.toContain(sidecar);
  });

  it('notes ignored sidecars (links, special files) without logging paths', async () => {
    const sidecarFolder = `${folder}/${ID}`;
    const fs = memoryFs().link(sidecarFolder, 'junction');
    const { logger, sink } = memoryLogger();
    await memoryReader(fs, logger).read(file, { previews: false });
    expect(sink.lines.map((entry) => entry.line)).toEqual([
      expect.stringContaining('Custom title sidecar ignored {reason=link}'),
    ]);
  });

  it('logs counts of unparseable lines, never their content', async () => {
    const fs = new MemoryFileSystem()
      .dir(folder)
      .file(file, `${typicalSession(ID).text()}secret-unparseable-text\n`);
    const { logger, sink } = memoryLogger();
    const metadata = await memoryReader(fs, logger).read(file, { previews: true });
    expect(metadata.health).toBe('ok');
    const logged = sink.lines.map((entry) => entry.line).join('\n');
    expect(logged).toContain('invalidLines=1');
    expect(logged).not.toContain('secret-unparseable-text');
    expect(logged).not.toContain('Add a synthetic feature');
  });
});
