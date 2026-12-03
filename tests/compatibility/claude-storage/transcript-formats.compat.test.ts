/**
 * Compatibility: transcript shapes written by different Claude Code versions (SESSION_STORAGE_RESEARCH.md
 * §3, §6.5). 2.1.221 writes no session-owner records; 2.1.332+ re-append owner, title and prompt metadata;
 * older sessions start with legacy summary records; future versions may add record types. The reader must
 * read all of them tolerantly. Every transcript here is synthetic.
 */
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BoundedTranscriptReader } from '../../../src/adapters/claude/storage/transcript-reader';
import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import { createTempDir, type TempDir } from '../../support/fakes';
import { TranscriptBuilder, testUuid, writeTranscript } from '../../fixtures/transcripts/builder';

const PROJECT = '-work-app';
const ID = testUuid(71);

let tmp: TempDir;
let configDir: string;

beforeEach(async () => {
  tmp = await createTempDir('awm-compat-claude-formats-');
  configDir = path.join(tmp.path, 'account');
});

afterEach(async () => {
  await tmp.cleanup();
});

async function read(content: TranscriptBuilder | string, previews = true) {
  const file = await writeTranscript(
    configDir,
    PROJECT,
    typeof content === 'string' ? { sessionId: ID, text: content } : content,
  );
  return new BoundedTranscriptReader({ fs: new NodeFileSystem() }).read(file, { previews });
}

describe('version-specific shapes', () => {
  it('2.1.221: no session-owner, no AI title', async () => {
    const builder = new TranscriptBuilder({ sessionId: ID, version: '2.1.221', entrypoint: 'cli' })
      .user('Old CLI prompt')
      .assistant('reply');
    const metadata = await read(builder);
    expect(metadata).toMatchObject({
      creatorVersion: '2.1.221',
      lastWriterVersion: '2.1.221',
      health: 'ok',
    });
    expect(metadata).not.toHaveProperty('owner');
    expect(metadata).not.toHaveProperty('title');
  });

  it('2.1.334 (VS Code entry point): owner with limited-retention marker, AI title, last prompt', async () => {
    const builder = new TranscriptBuilder({
      sessionId: ID,
      version: '2.1.334',
      entrypoint: 'claude-vscode',
    })
      .fileHistorySnapshot()
      .record({ type: 'permission-mode', permissionMode: 'default', sessionId: ID })
      .user('Panel prompt', { permissionMode: 'default', promptId: 'p1' })
      .assistant('reply', { requestId: 'req_synthetic', effort: 'medium' })
      .aiTitle('Panel session')
      .lastPrompt('Panel prompt')
      .sessionOwner({
        accountUuid: testUuid(5, '55555555'),
        organizationUuid: testUuid(6, '66666666'),
        restricted: ['ldr'],
      });
    expect(await read(builder)).toMatchObject({
      title: 'Panel session',
      titleSource: 'ai',
      entrypoint: 'claude-vscode',
      lastPrompt: 'Panel prompt',
      firstPrompt: 'Panel prompt',
      owner: {
        accountUuid: testUuid(5, '55555555'),
        organizationUuid: testUuid(6, '66666666'),
        restricted: ['ldr'],
      },
      health: 'ok',
    });
  });

  it('keeps placeholder owner ids of non-claude.ai sign-ins as reported', async () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .sessionOwner({
        accountUuid: 'ANTHROPIC_PROFILE',
        organizationUuid: testUuid(6, '66666666'),
        via: 'console',
      });
    expect((await read(builder)).owner).toEqual({
      accountUuid: 'ANTHROPIC_PROFILE',
      organizationUuid: testUuid(6, '66666666'),
      restricted: [],
    });
  });

  it('legacy sessions that start with summary records', async () => {
    const text = [
      JSON.stringify({
        type: 'summary',
        summary: 'Legacy summary title',
        leafUuid: testUuid(1, 'bbbbbbbb'),
      }),
      ...new TranscriptBuilder({ sessionId: ID, version: '1.0.80' })
        .user('Legacy prompt')
        .assistant('reply')
        .text()
        .trimEnd()
        .split('\n'),
    ].join('\n');
    const metadata = await read(`${text}\n`);
    expect(metadata).toMatchObject({
      summary: 'Legacy summary title',
      firstPrompt: 'Legacy prompt',
      health: 'ok',
    });
    expect(metadata).not.toHaveProperty('title');
  });

  it('ignores record types it does not know (future versions)', async () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .record({ type: 'quantum-checkpoint', payload: { a: 1 } })
      .user('Future prompt')
      .record({ type: 'custom-title-v2', title: 'not used' })
      .assistant('reply');
    expect(await read(builder)).toMatchObject({ firstPrompt: 'Future prompt', health: 'ok' });
  });

  it('marks subagent (sidechain) transcripts', async () => {
    const builder = new TranscriptBuilder({ sessionId: ID, isSidechain: true })
      .user('Subagent task')
      .assistant('done');
    expect((await read(builder)).isSidechain).toBe(true);
  });

  it('keeps a Windows working directory recorded by a Windows session', async () => {
    const builder = new TranscriptBuilder({ sessionId: ID, cwd: 'C:\\Users\\Dev\\My Project' })
      .user('p')
      .assistant('a');
    expect((await read(builder)).cwd).toBe('C:\\Users\\Dev\\My Project');
  });

  it('prefers the relocated cwd after /cd moved the session', async () => {
    const builder = new TranscriptBuilder({ sessionId: ID, cwd: '/work/old' })
      .user('p')
      .assistant('a')
      .relocated('/work/new');
    expect((await read(builder)).cwd).toBe('/work/new');
  });

  it('honours a tag cleared later (SDK tagSession with null or "")', async () => {
    expect(
      await read(new TranscriptBuilder({ sessionId: ID }).user('p').tag('release').tag('')),
    ).not.toHaveProperty('tag');
    expect(
      await read(new TranscriptBuilder({ sessionId: ID }).user('p').tag('release').tag(null)),
    ).not.toHaveProperty('tag');
    expect(
      (await read(new TranscriptBuilder({ sessionId: ID }).user('p').tag('').tag('release'))).tag,
    ).toBe('release');
  });
});

describe('encoding variations', () => {
  it('reads CRLF line endings', async () => {
    const text = new TranscriptBuilder({ sessionId: ID })
      .user('Windows prompt')
      .assistant('a')
      .aiTitle('CRLF')
      .text()
      .replace(/\n/g, '\r\n');
    expect(await read(text)).toMatchObject({
      title: 'CRLF',
      firstPrompt: 'Windows prompt',
      health: 'ok',
    });
  });

  it('reads a file that starts with a byte order mark', async () => {
    const text = `\uFEFF${new TranscriptBuilder({ sessionId: ID }).user('BOM prompt').assistant('a').text()}`;
    expect(await read(text)).toMatchObject({ firstPrompt: 'BOM prompt', health: 'ok' });
  });

  it('reads multi-byte text cut at a window boundary', async () => {
    const arabic = '\u0645\u0634\u0631\u0648\u0639 ';
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user(`${arabic.repeat(10)}`)
      .aiTitle(arabic.trim());
    for (let index = 0; index < 60; index++) builder.assistant(arabic.repeat(37));
    builder.customTitle(`${arabic.trim()} \u0623\u062d\u0645\u062f`);
    const file = await writeTranscript(configDir, PROJECT, builder);
    const metadata = await new BoundedTranscriptReader({ fs: new NodeFileSystem() }).read(file, {
      previews: true,
      windowBytes: 1001,
    });
    expect(metadata).toMatchObject({
      title: `${arabic.trim()} \u0623\u062d\u0645\u062f`,
      firstPrompt: arabic.repeat(10).trim(),
      health: 'ok',
    });
  });
});
