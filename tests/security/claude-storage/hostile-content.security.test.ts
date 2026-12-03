/**
 * Security: transcript content is untrusted data. Hostile JSON ("__proto__", "constructor", "prototype"
 * keys) must not pollute any prototype or leak inherited values, text with control/bidi characters is
 * passed through as data but length-limited, identifiers and paths that do not fit are dropped, odd
 * restriction markers fail closed, and nothing read from a transcript is ever logged.
 */
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { UNRECOGNIZED_RESTRICTION_MARKER } from '../../../src/adapters/claude/storage/transcript-fields';
import { BoundedTranscriptReader } from '../../../src/adapters/claude/storage/transcript-reader';
import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import { createTempDir, type TempDir } from '../../support/fakes';
import {
  TranscriptBuilder,
  testUuid,
  typicalSession,
  writeTranscript,
} from '../../fixtures/transcripts/builder';
import { memoryLogger } from '../../fixtures/transcripts/support';

const PROJECT = '-work-app';
const ID = testUuid(41);
const ALLOWED_KEYS = new Set([
  'sessionId',
  'isSidechain',
  'title',
  'titleSource',
  'lastPrompt',
  'summary',
  'firstPrompt',
  'cwd',
  'gitBranch',
  'createdAt',
  'creatorVersion',
  'lastWriterVersion',
  'entrypoint',
  'tag',
  'owner',
  'hasConversation',
  'health',
]);

let tmp: TempDir;
let configDir: string;

beforeEach(async () => {
  tmp = await createTempDir('awm-sec-claude-hostile-');
  configDir = path.join(tmp.path, 'account');
});

afterEach(async () => {
  await tmp.cleanup();
  delete (Object.prototype as Record<string, unknown>).polluted;
});

async function readText(text: string, previews = true) {
  const file = await writeTranscript(configDir, PROJECT, { sessionId: ID, text });
  return new BoundedTranscriptReader({ fs: new NodeFileSystem() }).read(file, { previews });
}

describe('hostile JSON keys', () => {
  it('never pollutes Object.prototype nor picks up inherited values', async () => {
    const lines = [
      '{"__proto__":{"polluted":"yes","cwd":"/inherited"},"type":"user","message":{"content":"p"}}',
      '{"constructor":{"prototype":{"polluted":"yes"}},"type":"assistant","message":{"content":[]}}',
      '{"type":"custom-title","__proto__":{"customTitle":"Inherited title"}}',
      '{"type":"session-owner","__proto__":{"restricted":["ldr"]},"accountUuid":"acc","organizationUuid":"org","restricted":{"__proto__":{"0":"x"}}}',
      '{"type":"__proto__","__proto__":null}',
      '{"type":"prototype","prototype":{"polluted":"yes"}}',
    ];
    const metadata = await readText(`${lines.join('\n')}\n`);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
    expect(Object.getPrototypeOf(metadata)).toBe(Object.prototype);
    for (const key of Object.keys(metadata)) expect(ALLOWED_KEYS.has(key)).toBe(true);
    expect(metadata.cwd).toBeUndefined();
    expect(metadata.title).toBeUndefined();
    expect(metadata.owner).toEqual({
      accountUuid: 'acc',
      organizationUuid: 'org',
      restricted: [UNRECOGNIZED_RESTRICTION_MARKER],
    });
    expect(metadata.health).toBe('ok');
  });

  it('skips non-object JSON lines instead of failing', async () => {
    const text = `${typicalSession(ID).text()}[1,2,3]\n42\n"string"\nnull\ntrue\n`;
    const metadata = await readText(text);
    expect(metadata.health).toBe('ok');
    expect(metadata.title).toBe('Synthetic feature work');
  });
});

describe('text values are data, length-limited', () => {
  const hostile = '\u202eevil\u2066\u0000\u001b[31m\r\u0007';

  it('passes control and bidi characters through and cuts titles at 200 code points', async () => {
    const title = `${hostile}${'T'.repeat(1000)}`;
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user(`${hostile}${'P'.repeat(1000)}`)
      .assistant('a')
      .customTitle(title)
      .summary(`${hostile}${'S'.repeat(1000)}`)
      .tag(`${hostile}${'G'.repeat(1000)}`)
      .lastPrompt(`${hostile}${'L'.repeat(1000)}`);
    const metadata = await readText(builder.text());
    expect(metadata.title).toBe(title.slice(0, 200));
    expect(metadata.title?.startsWith('\u202eevil\u2066\u0000\u001b[31m')).toBe(true);
    expect(metadata.summary).toHaveLength(200);
    expect(metadata.tag).toHaveLength(200);
    expect([...(metadata.firstPrompt ?? '')]).toHaveLength(200);
    expect([...(metadata.lastPrompt ?? '')]).toHaveLength(200);
    expect(metadata.firstPrompt).toContain('\u202eevil\u2066\u0000');
  });

  it('never splits a surrogate pair when cutting', async () => {
    const title = '\u{1F600}'.repeat(300);
    const metadata = await readText(
      new TranscriptBuilder({ sessionId: ID }).user('p').customTitle(title).text(),
    );
    expect(metadata.title).toBe('\u{1F600}'.repeat(200));
  });

  it('drops identifiers longer than 100 characters or with unexpected characters', async () => {
    const builder = new TranscriptBuilder({
      sessionId: ID,
      version: `2.1.${'9'.repeat(200)}`,
      entrypoint: 'cli; rm -rf /',
    })
      .user('p')
      .sessionOwner({ accountUuid: 'a'.repeat(101), organizationUuid: 'org\nInjected: header' });
    const metadata = await readText(builder.text());
    expect(metadata.creatorVersion).toBeUndefined();
    expect(metadata.entrypoint).toBeUndefined();
    expect(metadata.owner).toEqual({ restricted: [] });
  });

  it('drops recorded working directories that are relative, contain NUL or are too long', async () => {
    for (const cwd of ['../../etc', 'relative/path', '/tmp/a\u0000b', `/${'d'.repeat(5000)}`]) {
      const metadata = await readText(
        `${JSON.stringify({ type: 'user', cwd, message: { content: 'p' } })}\n${JSON.stringify({ type: 'relocated', relocatedCwd: cwd })}\n`,
      );
      expect(metadata.cwd).toBeUndefined();
    }
  });

  it('keeps any odd restriction marker as a restriction (fail closed)', async () => {
    for (const restricted of [true, 1, { ldr: 1 }, ['ldr; drop'], ['x'.repeat(500)]]) {
      const builder = new TranscriptBuilder({ sessionId: ID })
        .user('p')
        .sessionOwner({ accountUuid: 'a', organizationUuid: 'o', restricted });
      const metadata = await readText(builder.text());
      expect(metadata.owner?.restricted).toEqual([UNRECOGNIZED_RESTRICTION_MARKER]);
    }
  });
});

describe('nothing read from a transcript is logged', () => {
  it('logs counts and codes only', async () => {
    const secret = 'sk-ant-synthetic-not-a-real-token';
    const text = [
      JSON.stringify({
        type: 'user',
        message: { content: `my prompt ${secret}` },
        cwd: '/Users/someone/secret-project',
      }),
      JSON.stringify({ type: 'custom-title', customTitle: `title ${secret}` }),
      `garbage line with ${secret}`,
    ].join('\n');
    const file = await writeTranscript(configDir, PROJECT, { sessionId: ID, text: `${text}\n` });
    const { logger, sink } = memoryLogger();
    await new BoundedTranscriptReader({ fs: new NodeFileSystem(), logger }).read(file, {
      previews: true,
    });
    const logged = sink.lines.map((entry) => entry.line).join('\n');
    expect(logged).not.toContain('synthetic-not-a-real-token');
    expect(logged).not.toContain('secret-project');
    expect(logged).not.toContain('my prompt');
    expect(logged).toContain('invalidLines=1');
  });
});
