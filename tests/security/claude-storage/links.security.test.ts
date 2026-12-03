/**
 * Security: links and junctions below `projects/` are never followed (SESSION_STORAGE_RESEARCH.md §6.2,
 * §7.1; ADR-0011). A linked transcript or project folder is refused before anything is read, linked sidecar
 * folders are left out of the artifact list, and a linked custom-title sidecar is never read, so another
 * account's data (or any file elsewhere) can never be pulled in through a link.
 */
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClaudeLayoutService } from '../../../src/adapters/claude/storage/layout';
import { BoundedTranscriptReader } from '../../../src/adapters/claude/storage/transcript-reader';
import { toPlatformId } from '../../../src/adapters/platforms';
import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import { createTempDir, type TempDir } from '../../support/fakes';
import {
  createFileHistoryDir,
  createSessionSidecarDirs,
  projectDir,
  testUuid,
  transcriptPath,
  typicalSession,
  writeCustomTitleSidecar,
  writeTranscript,
} from '../../fixtures/transcripts/builder';
import { MemoryFileSystem } from '../../fixtures/transcripts/memory-file-system';
import {
  expectAwmError,
  isWindowsHost,
  linkDirectory,
  memoryLogger,
  testPlatform,
} from '../../fixtures/transcripts/support';

const posixIt = it.skipIf(isWindowsHost);
const PROJECT = '-work-app';
const ID = testUuid(21);
const LEAK = 'LEAKED-FROM-ANOTHER-ACCOUNT';

let tmp: TempDir;
let accountA: string;
let accountB: string;
let nfs: NodeFileSystem;

beforeEach(async () => {
  tmp = await createTempDir('awm-sec-claude-links-');
  accountA = path.join(tmp.path, 'account-a');
  accountB = path.join(tmp.path, 'account-b');
  nfs = new NodeFileSystem();
});

afterEach(async () => {
  await tmp.cleanup();
});

function reader(): BoundedTranscriptReader {
  return new BoundedTranscriptReader({ fs: nfs });
}

function layout(logger = memoryLogger().logger): ClaudeLayoutService {
  return new ClaudeLayoutService({
    fs: nfs,
    platform: testPlatform(toPlatformId(process.platform), path.join(tmp.path, 'home')),
    logger,
  });
}

/** Account A owns a real session with a leaking title; returns its transcript path. */
async function sessionOfAccountA(): Promise<string> {
  return writeTranscript(accountA, PROJECT, typicalSession(ID).customTitle(LEAK));
}

function readsOf(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map(([target]) => String(target));
}

describe('transcript reader', () => {
  posixIt('refuses a transcript that is a symbolic link to another account’s file', async () => {
    const source = await sessionOfAccountA();
    const linked = transcriptPath(accountB, PROJECT, ID);
    await mkdir(path.dirname(linked), { recursive: true });
    await symlink(source, linked);
    const spy = vi.spyOn(nfs, 'readRange');
    await expectAwmError(reader().read(linked, { previews: true }), 'AWM-FS-005');
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses a transcript inside a linked project folder (parent folder trick)', async () => {
    await sessionOfAccountA();
    await mkdir(path.join(accountB, 'projects'), { recursive: true });
    linkDirectory(projectDir(accountA, PROJECT), projectDir(accountB, PROJECT));
    const spy = vi.spyOn(nfs, 'readRange');
    await expectAwmError(
      reader().read(transcriptPath(accountB, PROJECT, ID), { previews: true }),
      'AWM-FS-005',
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('never reads a custom-title sidecar through a linked session folder', async () => {
    const outside = path.join(tmp.path, 'outside');
    await writeCustomTitleSidecar(outside, ID, { customTitle: LEAK });
    const file = await writeTranscript(accountB, PROJECT, typicalSession(ID));
    linkDirectory(path.join(outside, ID), path.join(projectDir(accountB, PROJECT), ID));
    const spy = vi.spyOn(nfs, 'readRange');
    const metadata = await reader().read(file, { previews: false });
    expect(metadata.title).not.toBe(LEAK);
    expect(metadata.titleSource).toBe('ai');
    expect(readsOf(spy).filter((target) => target.endsWith('custom-title.json'))).toEqual([]);
  });

  posixIt('never reads a custom-title sidecar that is a symbolic link', async () => {
    const secret = path.join(tmp.path, 'secrets', '.credentials.json');
    await mkdir(path.dirname(secret), { recursive: true });
    await writeFile(secret, JSON.stringify({ customTitle: LEAK }));
    const file = await writeTranscript(accountB, PROJECT, typicalSession(ID));
    await mkdir(path.join(projectDir(accountB, PROJECT), ID), { recursive: true });
    await symlink(secret, path.join(projectDir(accountB, PROJECT), ID, 'custom-title.json'));
    const spy = vi.spyOn(nfs, 'readRange');
    const metadata = await reader().read(file, { previews: false });
    expect(metadata.title).toBe('Synthetic feature work');
    expect(readsOf(spy)).toEqual([file]);
  });

  it('refuses junctions as well (simulated Windows junctions)', async () => {
    const folder = 'C:\\Users\\Tester\\.claude\\projects\\C--work-app';
    const file = `${folder}\\${ID}.jsonl`;
    const junctionFolder = new MemoryFileSystem()
      .link(folder, 'junction')
      .file(file, typicalSession(ID).text());
    const junctionFile = new MemoryFileSystem().dir(folder).link(file, 'junction');
    for (const fs of [junctionFolder, junctionFile]) {
      const winReader = new BoundedTranscriptReader({ fs, platform: 'win32' });
      await expectAwmError(winReader.read(file, { previews: false }), 'AWM-FS-005');
      expect(fs.calls.filter((call) => call.op === 'readRange')).toEqual([]);
    }
  });
});

describe('layout: retention setting', () => {
  posixIt('never reads a settings.json that is a link to a credential file', async () => {
    const credentials = path.join(accountB, '.credentials.json');
    await mkdir(accountB, { recursive: true });
    await writeFile(
      credentials,
      JSON.stringify({ cleanupPeriodDays: 5, claudeAiOauth: { accessToken: LEAK } }),
    );
    await symlink(credentials, path.join(accountB, 'settings.json'));
    const spy = vi.spyOn(nfs, 'readText');
    expect(await layout().readCleanupPeriodDays(accountB)).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });

  posixIt('follows a settings.json link into a dotfiles folder', async () => {
    const dotfiles = path.join(tmp.path, 'dotfiles', 'claude', 'settings.json');
    await mkdir(path.dirname(dotfiles), { recursive: true });
    await writeFile(dotfiles, '{"cleanupPeriodDays":120}');
    await mkdir(accountB, { recursive: true });
    await symlink(dotfiles, path.join(accountB, 'settings.json'));
    expect(await layout().readCleanupPeriodDays(accountB)).toBe(120);
  });
});

describe('layout: session artifacts', () => {
  it('refuses a linked project folder', async () => {
    await sessionOfAccountA();
    await mkdir(path.join(accountB, 'projects'), { recursive: true });
    linkDirectory(projectDir(accountA, PROJECT), projectDir(accountB, PROJECT));
    await expectAwmError(layout().sessionArtifacts(accountB, PROJECT, ID), 'AWM-FS-005');
  });

  posixIt('refuses a transcript that is a symbolic link', async () => {
    const source = await sessionOfAccountA();
    const linked = transcriptPath(accountB, PROJECT, ID);
    await mkdir(path.dirname(linked), { recursive: true });
    await symlink(source, linked);
    await expectAwmError(layout().sessionArtifacts(accountB, PROJECT, ID), 'AWM-FS-005');
  });

  it('leaves out linked sidecar folders and logs the folder role, never a path', async () => {
    const [foreignSubagents] = await createSessionSidecarDirs(projectDir(accountA, PROJECT), ID, [
      'subagents',
    ]);
    const transcript = await writeTranscript(accountB, PROJECT, typicalSession(ID));
    const [toolResults] = await createSessionSidecarDirs(projectDir(accountB, PROJECT), ID, [
      'tool-results',
    ]);
    linkDirectory(
      foreignSubagents ?? '',
      path.join(projectDir(accountB, PROJECT), ID, 'subagents'),
    );
    const { logger, sink } = memoryLogger();
    expect(await layout(logger).sessionArtifacts(accountB, PROJECT, ID)).toEqual({
      transcript,
      sidecarDirs: [toolResults],
    });
    const logged = sink.lines.map((entry) => entry.line).join('\n');
    expect(logged).toContain('folder=subagents');
    expect(logged).not.toContain(tmp.path);
  });

  it('leaves out every sidecar when the session folder itself is a link', async () => {
    const outsideSession = path.join(tmp.path, 'outside', ID);
    await createSessionSidecarDirs(path.join(tmp.path, 'outside'), ID);
    await writeTranscript(accountB, PROJECT, typicalSession(ID));
    linkDirectory(outsideSession, path.join(projectDir(accountB, PROJECT), ID));
    expect((await layout().sessionArtifacts(accountB, PROJECT, ID)).sidecarDirs).toEqual([]);
  });

  it('leaves out a linked checkpoint folder and a linked file-history root', async () => {
    await writeTranscript(accountB, PROJECT, typicalSession(ID));
    const foreignCheckpoints = await createFileHistoryDir(accountA, ID);
    await mkdir(path.join(accountB, 'file-history'), { recursive: true });
    linkDirectory(foreignCheckpoints, path.join(accountB, 'file-history', ID));
    expect(await layout().sessionArtifacts(accountB, PROJECT, ID)).not.toHaveProperty(
      'fileHistoryDir',
    );

    const accountC = path.join(tmp.path, 'account-c');
    await writeTranscript(accountC, PROJECT, typicalSession(ID));
    linkDirectory(path.join(accountA, 'file-history'), path.join(accountC, 'file-history'));
    expect(await layout().sessionArtifacts(accountC, PROJECT, ID)).not.toHaveProperty(
      'fileHistoryDir',
    );
  });

  it('treats simulated Windows junctions like links', async () => {
    const config = 'C:\\Users\\Tester\\.claude';
    const folder = `${config}\\projects\\C--work-app`;
    const fs = new MemoryFileSystem()
      .dir(folder)
      .file(`${folder}\\${ID}.jsonl`, typicalSession(ID).text())
      .dir(`${folder}\\${ID}`)
      .link(`${folder}\\${ID}\\subagents`, 'junction')
      .dir(`${folder}\\${ID}\\tool-results`)
      .link(`${config}\\file-history`, 'junction');
    const winLayout = new ClaudeLayoutService({
      fs,
      platform: testPlatform('win32', 'C:\\Users\\Tester'),
    });
    expect(await winLayout.sessionArtifacts(config, 'C--work-app', ID)).toEqual({
      transcript: `${folder}\\${ID}.jsonl`,
      sidecarDirs: [`${folder}\\${ID}\\tool-results`],
    });
    const junctionProject = new MemoryFileSystem().link(folder, 'junction');
    const refused = new ClaudeLayoutService({
      fs: junctionProject,
      platform: testPlatform('win32', 'C:\\Users\\Tester'),
    });
    await expectAwmError(refused.sessionArtifacts(config, 'C--work-app', ID), 'AWM-FS-005');
  });
});
