import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  INSPECTION_CHUNK_BYTES,
  inspectSourceTranscript,
} from '../../../../src/modules/sessions/source-inspection';
import { expectAwmError } from '../../../fixtures/transcripts/support';
import { FaultyFileSystem } from '../recovery/recovery-test-support';

let dir: string;
let fs: FaultyFileSystem;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'awm-inspection-'));
  fs = new FaultyFileSystem(new NodeFileSystem());
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function inspect(file: string) {
  const before = await fs.lstat(file);
  if (before === undefined) throw new Error('missing');
  return inspectSourceTranscript(fs, file, before);
}

describe('inspectSourceTranscript', () => {
  it('returns size, modification time and SHA-256 of exactly the bytes it scanned', async () => {
    const file = path.join(dir, 'session.jsonl');
    const owner = JSON.stringify({
      type: 'session-owner',
      organizationUuid: 'org-1',
      restricted: ['ldr'],
    });
    // Larger than one chunk, with the ownership record across the chunk boundary region.
    const filler = `${JSON.stringify({ type: 'assistant', text: 'x'.repeat(1000) })}\n`;
    const text = `${filler.repeat(Math.ceil(INSPECTION_CHUNK_BYTES / filler.length))}${owner}\n${filler.repeat(50)}`;
    await writeFile(file, text);
    const mtimeBefore = (await stat(file)).mtimeMs;

    const inspection = await inspect(file);

    expect(inspection.identity).toEqual({
      sizeBytes: Buffer.byteLength(text),
      mtimeMs: mtimeBefore,
      sha256: createHash('sha256').update(text).digest('hex'),
    });
    expect(inspection.ownership).toEqual({
      restricted: ['ldr'],
      organizationUuids: ['org-1'],
      hybridOrganizationUuids: [],
    });
    expect(fs.callsTo('readRange').length).toBeGreaterThan(2);
    // Read without following links, and never written.
    expect(
      fs
        .callsTo('readRange')
        .every((args) => (args[3] as { noFollow?: boolean } | undefined)?.noFollow === true),
    ).toBe(true);
    expect(await readFile(file, 'utf8')).toBe(text);
    expect((await stat(file)).mtimeMs).toBe(mtimeBefore);
  });

  it('handles an empty transcript', async () => {
    const file = path.join(dir, 'empty.jsonl');
    await writeFile(file, '');
    const inspection = await inspect(file);
    expect(inspection.identity.sizeBytes).toBe(0);
    expect(inspection.identity.sha256).toBe(createHash('sha256').digest('hex'));
    expect(inspection.ownership.restricted).toEqual([]);
  });

  it('refuses a file that was replaced or removed while it was read', async () => {
    const file = path.join(dir, 'session.jsonl');
    await writeFile(file, 'original\n');
    const before = await fs.lstat(file);
    if (before === undefined) throw new Error('missing');
    await writeFile(path.join(dir, 'other'), 'other\n');
    await rename(path.join(dir, 'other'), file);
    const replaced = await expectAwmError(inspectSourceTranscript(fs, file, before), 'AWM-FS-002');
    expect(replaced.details.reason).toBe('replaced-while-read');

    const current = await fs.lstat(file);
    if (current === undefined) throw new Error('missing');
    fs.onCall('lstat', () => rm(file), { when: (args) => args[0] === file });
    await expectAwmError(inspectSourceTranscript(fs, file, current), 'AWM-FS-002');
  });

  it('propagates read errors', async () => {
    const file = path.join(dir, 'session.jsonl');
    await writeFile(file, 'x\n');
    const before = await fs.lstat(file);
    if (before === undefined) throw new Error('missing');
    await rm(file);
    await expectAwmError(inspectSourceTranscript(fs, file, before), 'AWM-FS-001');
  });
});
