/**
 * Security: reads stay bounded whatever the file looks like. A transcript is never read beyond one head
 * and one tail window (verified by spying on every readRange call and counting the bytes returned), huge
 * single lines cannot force larger reads, caller-supplied windows are capped, and the sidecar and settings
 * files are read with fixed caps.
 */
import { mkdir, open, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ClaudeLayoutService,
  SETTINGS_MAX_BYTES,
} from '../../../src/adapters/claude/storage/layout';
import {
  BoundedTranscriptReader,
  CUSTOM_TITLE_SIDECAR_MAX_BYTES,
  DEFAULT_TRANSCRIPT_WINDOW_BYTES,
  MAX_TRANSCRIPT_WINDOW_BYTES,
} from '../../../src/adapters/claude/storage/transcript-reader';
import { toPlatformId } from '../../../src/adapters/platforms';
import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import { createTempDir, type TempDir } from '../../support/fakes';
import {
  TranscriptBuilder,
  projectDir,
  testUuid,
  transcriptPath,
  typicalSession,
  writeCustomTitleSidecar,
  writeTranscript,
} from '../../fixtures/transcripts/builder';
import { expectAwmError, testPlatform } from '../../fixtures/transcripts/support';

const PROJECT = '-work-app';
const ID = testUuid(31);
const WINDOW = DEFAULT_TRANSCRIPT_WINDOW_BYTES;

let tmp: TempDir;
let configDir: string;
let nfs: NodeFileSystem;

beforeEach(async () => {
  tmp = await createTempDir('awm-sec-claude-bounded-');
  configDir = path.join(tmp.path, 'account');
  nfs = new NodeFileSystem();
});

afterEach(async () => {
  await tmp.cleanup();
});

interface ReadLog {
  readonly calls: Array<{
    readonly target: string;
    readonly position: number;
    readonly length: number;
  }>;
  readonly bytesByTarget: Map<string, number>;
}

/** Records every readRange call and the number of bytes it really returned. */
function recordReads(fs: NodeFileSystem): ReadLog {
  const log: ReadLog = { calls: [], bytesByTarget: new Map() };
  const original = fs.readRange.bind(fs);
  vi.spyOn(fs, 'readRange').mockImplementation(async (target, position, length, options) => {
    log.calls.push({ target, position, length });
    const bytes = await original(target, position, length, options);
    log.bytesByTarget.set(target, (log.bytesByTarget.get(target) ?? 0) + bytes.length);
    return bytes;
  });
  return log;
}

/** Writes `head`, then `fillerBytes` of filler written in chunks, then `tail`. */
async function writeLargeFile(
  file: string,
  head: string,
  fillerBytes: number,
  fillerLine: string,
  tail: string,
): Promise<number> {
  await mkdir(path.dirname(file), { recursive: true });
  const handle = await open(file, 'w', 0o600);
  try {
    await handle.write(head);
    const chunk = fillerLine.repeat(Math.max(1, Math.floor((1024 * 1024) / fillerLine.length)));
    let written = 0;
    while (written < fillerBytes) {
      await handle.write(chunk);
      written += Buffer.byteLength(chunk);
    }
    await handle.write(tail);
  } finally {
    await handle.close();
  }
  return (await nfs.lstat(file))?.sizeBytes ?? 0;
}

describe('transcripts are read in at most two windows', () => {
  it('reads 2 x 64 KiB of a 12 MiB transcript and still finds head and tail metadata', async () => {
    const file = transcriptPath(configDir, PROJECT, ID);
    const head = new TranscriptBuilder({ sessionId: ID, cwd: '/work/app' })
      .user('Head prompt')
      .text();
    const tail = new TranscriptBuilder({ sessionId: ID })
      .customTitle('Tail title')
      .lastPrompt('Tail prompt')
      .text();
    const filler = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'f'.repeat(900) }] } })}\n`;
    const size = await writeLargeFile(file, head, 12 * 1024 * 1024, filler, tail);
    const log = recordReads(nfs);
    const metadata = await new BoundedTranscriptReader({ fs: nfs }).read(file, { previews: true });
    expect(log.calls).toEqual([
      { target: file, position: 0, length: WINDOW },
      { target: file, position: size - WINDOW, length: WINDOW },
    ]);
    expect(log.bytesByTarget.get(file)).toBe(2 * WINDOW);
    expect(metadata).toMatchObject({
      title: 'Tail title',
      firstPrompt: 'Head prompt',
      lastPrompt: 'Tail prompt',
      cwd: '/work/app',
      health: 'ok',
    });
  });

  it('stays bounded for one huge line without any newline (8 MiB)', async () => {
    const file = transcriptPath(configDir, PROJECT, ID);
    const size = await writeLargeFile(
      file,
      '{"type":"user","message":{"content":"',
      8 * 1024 * 1024,
      'z'.repeat(1024),
      '"}}',
    );
    const log = recordReads(nfs);
    const metadata = await new BoundedTranscriptReader({ fs: nfs }).read(file, { previews: true });
    expect(log.calls.map((call) => call.length)).toEqual([WINDOW, WINDOW]);
    expect(log.bytesByTarget.get(file)).toBe(2 * WINDOW);
    expect(size).toBeGreaterThan(8 * 1024 * 1024);
    expect(metadata).toEqual({
      sessionId: ID,
      isSidechain: false,
      hasConversation: false,
      health: 'corrupted',
    });
  });

  it('reads a huge first record partially and still uses the valid tail', async () => {
    const file = transcriptPath(configDir, PROJECT, ID);
    const head = '{"type":"user","message":{"content":"';
    const tail = `"}}\n${new TranscriptBuilder({ sessionId: ID }).assistant('reply').aiTitle('Tail AI').text()}`;
    await writeLargeFile(file, head, 3 * 1024 * 1024, 'q'.repeat(1024), tail);
    const log = recordReads(nfs);
    const metadata = await new BoundedTranscriptReader({ fs: nfs }).read(file, { previews: true });
    expect(log.bytesByTarget.get(file)).toBe(2 * WINDOW);
    expect(metadata).toMatchObject({ title: 'Tail AI', health: 'ok', hasConversation: true });
    expect(metadata).not.toHaveProperty('firstPrompt');
  });

  it('caps caller-supplied windows at 1 MiB and refuses larger ones before reading', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const log = recordReads(nfs);
    await expectAwmError(
      new BoundedTranscriptReader({ fs: nfs }).read(file, {
        previews: false,
        windowBytes: MAX_TRANSCRIPT_WINDOW_BYTES + 1,
      }),
      'AWM-VAL-001',
    );
    await expectAwmError(
      new BoundedTranscriptReader({ fs: nfs }).read(file, {
        previews: false,
        windowBytes: Number.MAX_SAFE_INTEGER,
      }),
      'AWM-VAL-001',
    );
    expect(log.calls).toEqual([]);
  });

  it('parses a window full of tiny records and deeply nested lines without failing', async () => {
    const nested = `${'['.repeat(20_000)}${']'.repeat(20_000)}`;
    const text = `${typicalSession(ID).text()}${`{}\n`.repeat(20_000)}${nested}\n${'{"a":'.repeat(5_000)}1${'}'.repeat(5_000)}\n`;
    const file = await writeTranscript(configDir, PROJECT, { sessionId: ID, text });
    const metadata = await new BoundedTranscriptReader({ fs: nfs }).read(file, { previews: true });
    expect(metadata).toMatchObject({
      sessionId: ID,
      health: 'ok',
      title: 'Synthetic feature work',
    });
  });
});

describe('sidecar and settings reads are capped', () => {
  it('never reads a custom-title sidecar larger than 16 KiB', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const sidecar = await writeCustomTitleSidecar(
      projectDir(configDir, PROJECT),
      ID,
      JSON.stringify({
        customTitle: 'Oversized',
        pad: 'p'.repeat(4 * CUSTOM_TITLE_SIDECAR_MAX_BYTES),
      }),
    );
    const log = recordReads(nfs);
    const metadata = await new BoundedTranscriptReader({ fs: nfs }).read(file, { previews: false });
    expect(metadata.title).toBe('Synthetic feature work');
    expect(log.calls.filter((call) => call.target === sidecar)).toEqual([]);
  });

  it('reads at most 16 KiB of a sidecar', async () => {
    const file = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const sidecar = await writeCustomTitleSidecar(projectDir(configDir, PROJECT), ID, {
      customTitle: 'Small',
    });
    const log = recordReads(nfs);
    await new BoundedTranscriptReader({ fs: nfs }).read(file, { previews: false });
    expect(log.calls.filter((call) => call.target === sidecar)).toEqual([
      { target: sidecar, position: 0, length: CUSTOM_TITLE_SIDECAR_MAX_BYTES },
    ]);
  });

  it('refuses to load a settings.json above 256 KiB', async () => {
    await mkdir(configDir, { recursive: true });
    await writeFile(
      path.join(configDir, 'settings.json'),
      `{"cleanupPeriodDays":9,"x":"${'x'.repeat(SETTINGS_MAX_BYTES)}"}`,
    );
    const spy = vi.spyOn(nfs, 'readText');
    const layout = new ClaudeLayoutService({
      fs: nfs,
      platform: testPlatform(toPlatformId(process.platform), path.join(tmp.path, 'home')),
    });
    expect(await layout.readCleanupPeriodDays(configDir)).toBeUndefined();
    expect(spy).toHaveBeenCalledWith(path.join(configDir, 'settings.json'), {
      maxBytes: SETTINGS_MAX_BYTES,
    });
    await expect(spy.mock.results[0]?.value).rejects.toMatchObject({ code: 'AWM-FS-008' });
  });
});
