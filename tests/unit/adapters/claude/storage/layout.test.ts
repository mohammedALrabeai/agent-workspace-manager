/**
 * ClaudeLayoutService: config-dir resolution, session artifacts on a real (temp) file system and the
 * allow-listed retention setting.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ClaudeLayoutService,
  SETTINGS_MAX_BYTES,
  cleanupPeriodDaysOf,
} from '../../../../../src/adapters/claude/storage/layout';
import { toPlatformId } from '../../../../../src/adapters/platforms';
import { NodeFileSystem } from '../../../../../src/infrastructure/fs/node-file-system';
import { createTempDir, type TempDir } from '../../../../support/fakes';
import {
  createFileHistoryDir,
  createSessionSidecarDirs,
  projectDir,
  testUuid,
  typicalSession,
  writeTranscript,
} from '../../../../fixtures/transcripts/builder';
import { MemoryFileSystem } from '../../../../fixtures/transcripts/memory-file-system';
import {
  expectAwmError,
  expectThrownAwmError,
  memoryLogger,
  testPlatform,
} from '../../../../fixtures/transcripts/support';

const PROJECT = '-work-app';
const ID = testUuid(7);
const HOST = toPlatformId(process.platform);

let tmp: TempDir;
let configDir: string;
let nfs: NodeFileSystem;

beforeEach(async () => {
  tmp = await createTempDir('awm-claude-layout-');
  configDir = path.join(tmp.path, 'accounts', 'client-a');
  nfs = new NodeFileSystem();
});

afterEach(async () => {
  await tmp.cleanup();
});

function hostLayout(logger = memoryLogger().logger): ClaudeLayoutService {
  return new ClaudeLayoutService({
    fs: nfs,
    platform: testPlatform(HOST, path.join(tmp.path, 'home')),
    logger,
  });
}

describe('configDirPath', () => {
  it.each([
    ['linux', '/home/tester', '/home/tester/.claude'],
    ['darwin', '/Users/Tester', '/Users/Tester/.claude'],
    ['win32', 'C:\\Users\\Tester', 'C:\\Users\\Tester\\.claude'],
  ] as const)('resolves the default account to the %s default dir', (platform, home, expected) => {
    const layout = new ClaudeLayoutService({ fs: nfs, platform: testPlatform(platform, home) });
    expect(layout.configDirPath({ kind: 'default' })).toBe(expected);
  });

  it('returns a custom dir as the exact stored string (ADR-0009)', () => {
    const layout = new ClaudeLayoutService({
      fs: nfs,
      platform: testPlatform('darwin', '/Users/Tester'),
    });
    const exact = '/Users/Tester/.claude-clients/client-a/';
    expect(layout.configDirPath({ kind: 'custom', path: exact })).toBe(exact);
    const nfd = '/Users/Tester/.claude-clients/cafe\u0301';
    expect(layout.configDirPath({ kind: 'custom', path: nfd })).toBe(nfd);
  });

  it.each(['', 'relative/dir', '~/.claude', './.claude'])(
    'refuses the custom value %j with AWM-CFG-002',
    (value) => {
      const layout = new ClaudeLayoutService({
        fs: nfs,
        platform: testPlatform('linux', '/home/tester'),
      });
      expectThrownAwmError(
        () => layout.configDirPath({ kind: 'custom', path: value }),
        'AWM-CFG-002',
      );
    },
  );

  it('applies Windows rules on Windows', () => {
    const layout = new ClaudeLayoutService({
      fs: nfs,
      platform: testPlatform('win32', 'C:\\Users\\Tester'),
    });
    expect(layout.configDirPath({ kind: 'custom', path: 'D:\\claude\\client-a' })).toBe(
      'D:\\claude\\client-a',
    );
    expectThrownAwmError(
      () => layout.configDirPath({ kind: 'custom', path: 'D:claude' }),
      'AWM-CFG-002',
    );
  });
});

describe('projectsDir and pure helpers', () => {
  it('joins projects/ with the platform separator', () => {
    const posix = new ClaudeLayoutService({
      fs: nfs,
      platform: testPlatform('linux', '/home/tester'),
    });
    const windows = new ClaudeLayoutService({
      fs: nfs,
      platform: testPlatform('win32', 'C:\\Users\\Tester'),
    });
    expect(posix.projectsDir('/home/tester/.claude')).toBe('/home/tester/.claude/projects');
    expect(windows.projectsDir('C:\\Users\\Tester\\.claude')).toBe(
      'C:\\Users\\Tester\\.claude\\projects',
    );
  });

  it('refuses a relative config dir with AWM-VAL-001', () => {
    expectThrownAwmError(() => hostLayout().projectsDir('relative'), 'AWM-VAL-001');
  });

  it('delegates folder naming and file-name checks', () => {
    const layout = hostLayout();
    expect(layout.encodeProjectDirName('/Users/me/work/my_app')).toBe('-Users-me-work-my-app');
    expect(layout.projectDirNameCandidates('/Users/me/work/app')).toEqual({
      exact: '-Users-me-work-app',
    });
    expect(layout.isTranscriptFileName(`${ID}.jsonl`)).toBe(true);
    expect(layout.isTranscriptFileName(`agent-${ID}.jsonl`)).toBe(false);
  });
});

describe('sessionArtifacts', () => {
  it('returns the transcript alone when nothing else exists', async () => {
    const transcript = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    expect(await hostLayout().sessionArtifacts(configDir, PROJECT, ID)).toEqual({
      transcript,
      sidecarDirs: [],
    });
  });

  it('lists the subagents and tool-results folders but never mcp-tasks', async () => {
    const transcript = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const [subagents, toolResults] = await createSessionSidecarDirs(
      projectDir(configDir, PROJECT),
      ID,
      ['subagents', 'tool-results', 'mcp-tasks'],
    );
    expect(await hostLayout().sessionArtifacts(configDir, PROJECT, ID)).toEqual({
      transcript,
      sidecarDirs: [subagents, toolResults],
    });
  });

  it('lists only the sidecar folders that exist', async () => {
    await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const [toolResults] = await createSessionSidecarDirs(projectDir(configDir, PROJECT), ID, [
      'tool-results',
    ]);
    expect((await hostLayout().sessionArtifacts(configDir, PROJECT, ID)).sidecarDirs).toEqual([
      toolResults,
    ]);
  });

  it('includes the checkpoint folder when it is a real directory', async () => {
    const transcript = await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const fileHistoryDir = await createFileHistoryDir(configDir, ID);
    expect(await hostLayout().sessionArtifacts(configDir, PROJECT, ID)).toEqual({
      transcript,
      sidecarDirs: [],
      fileHistoryDir,
    });
  });

  it('ignores a file-history entry of the session that is not a folder', async () => {
    await writeTranscript(configDir, PROJECT, typicalSession(ID));
    await mkdir(path.join(configDir, 'file-history'), { recursive: true });
    await writeFile(path.join(configDir, 'file-history', ID), 'not a folder');
    expect(await hostLayout().sessionArtifacts(configDir, PROJECT, ID)).not.toHaveProperty(
      'fileHistoryDir',
    );
  });

  it('ignores sidecar entries that are files, and a session "folder" that is a file', async () => {
    await writeTranscript(configDir, PROJECT, typicalSession(ID));
    const sessionFolder = path.join(projectDir(configDir, PROJECT), ID);
    await mkdir(sessionFolder, { recursive: true });
    await writeFile(path.join(sessionFolder, 'subagents'), 'file, not folder');
    expect((await hostLayout().sessionArtifacts(configDir, PROJECT, ID)).sidecarDirs).toEqual([]);
    const other = testUuid(8);
    await writeTranscript(configDir, PROJECT, typicalSession(other));
    await writeFile(path.join(projectDir(configDir, PROJECT), other), 'file, not folder');
    expect((await hostLayout().sessionArtifacts(configDir, PROJECT, other)).sidecarDirs).toEqual(
      [],
    );
  });

  it('reports a missing transcript or project folder as AWM-SES-001', async () => {
    await mkdir(projectDir(configDir, PROJECT), { recursive: true });
    await expectAwmError(hostLayout().sessionArtifacts(configDir, PROJECT, ID), 'AWM-SES-001');
    await expectAwmError(
      hostLayout().sessionArtifacts(configDir, '-other-project', ID),
      'AWM-SES-001',
    );
  });

  it('refuses a transcript path that is a folder with AWM-FS-002', async () => {
    await mkdir(path.join(projectDir(configDir, PROJECT), `${ID}.jsonl`), { recursive: true });
    await expectAwmError(hostLayout().sessionArtifacts(configDir, PROJECT, ID), 'AWM-FS-002');
  });

  it.each([
    ['a non-uuid session id', PROJECT, 'not-a-uuid'],
    ['a traversing session id', PROJECT, `../${ID}`],
    ['a traversing project folder', '..', ID],
    ['a nested project folder', `${PROJECT}/nested`, ID],
  ])('refuses %s before touching the file system', async (_label, folder, id) => {
    const spy = vi.spyOn(nfs, 'lstat');
    await expectAwmError(hostLayout().sessionArtifacts(configDir, folder, id), 'AWM-VAL-001');
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses a relative config dir', async () => {
    await expectAwmError(hostLayout().sessionArtifacts('relative', PROJECT, ID), 'AWM-VAL-001');
  });
});

describe('readCleanupPeriodDays', () => {
  async function writeSettings(content: string): Promise<void> {
    await mkdir(configDir, { recursive: true });
    await writeFile(path.join(configDir, 'settings.json'), content);
  }

  it('returns a valid cleanupPeriodDays and ignores every other key', async () => {
    await writeSettings(
      JSON.stringify({ cleanupPeriodDays: 90, env: { SECRET_VALUE: 'x' }, hooks: {} }),
    );
    expect(await hostLayout().readCleanupPeriodDays(configDir)).toBe(90);
  });

  it('reads settings.json with a 256 KiB cap', async () => {
    await writeSettings('{"cleanupPeriodDays":7}');
    const spy = vi.spyOn(nfs, 'readText');
    await hostLayout().readCleanupPeriodDays(configDir);
    expect(spy).toHaveBeenCalledWith(path.join(configDir, 'settings.json'), {
      maxBytes: SETTINGS_MAX_BYTES,
    });
    expect(SETTINGS_MAX_BYTES).toBe(256 * 1024);
  });

  it('is undefined for a missing file, an oversized file and a folder', async () => {
    expect(await hostLayout().readCleanupPeriodDays(configDir)).toBeUndefined();
    await writeSettings(`{"cleanupPeriodDays":5,"pad":"${'p'.repeat(SETTINGS_MAX_BYTES)}"}`);
    expect(await hostLayout().readCleanupPeriodDays(configDir)).toBeUndefined();
    const folderConfig = path.join(tmp.path, 'folder-config');
    await mkdir(path.join(folderConfig, 'settings.json'), { recursive: true });
    expect(await hostLayout().readCleanupPeriodDays(folderConfig)).toBeUndefined();
  });

  it('logs only the error code, never the settings content or path', async () => {
    await writeSettings(
      `{"cleanupPeriodDays":5,"apiKeyHelper":"secret-helper","pad":"${'p'.repeat(SETTINGS_MAX_BYTES)}"}`,
    );
    const { logger, sink } = memoryLogger();
    await hostLayout(logger).readCleanupPeriodDays(configDir);
    const logged = sink.lines.map((entry) => entry.line).join('\n');
    expect(logged).toContain('AWM-FS-008');
    expect(logged).not.toContain('secret-helper');
    expect(logged).not.toContain(configDir);
  });

  it('refuses a relative config dir with AWM-VAL-001', async () => {
    await expectAwmError(hostLayout().readCleanupPeriodDays('relative'), 'AWM-VAL-001');
  });
});

describe('readCleanupPeriodDays with a linked settings.json (in-memory file system)', () => {
  const config = '/home/tester/.claude-clients/client-a';
  const settings = `${config}/settings.json`;

  function memoryLayout(fs: MemoryFileSystem, logger = memoryLogger().logger): ClaudeLayoutService {
    return new ClaudeLayoutService({ fs, platform: testPlatform('linux', '/home/tester'), logger });
  }

  it('follows a link into a dotfiles folder', async () => {
    const fs = new MemoryFileSystem()
      .file('/home/tester/dotfiles/claude/settings.json', '{"cleanupPeriodDays":45}')
      .link(settings, 'symlink', '/home/tester/dotfiles/claude/settings.json');
    expect(await memoryLayout(fs).readCleanupPeriodDays(config)).toBe(45);
  });

  it.each([
    '/home/tester/.claude/.credentials.json',
    '/home/tester/.claude.json',
    '/home/tester/secrets/oauth-cache.json',
    '/home/tester/.env',
  ])('never reads a settings.json that resolves to the protected file %s', async (target) => {
    const fs = new MemoryFileSystem()
      .file(target, '{"cleanupPeriodDays":5}')
      .link(settings, 'symlink', target);
    const { logger, sink } = memoryLogger();
    expect(await memoryLayout(fs, logger).readCleanupPeriodDays(config)).toBeUndefined();
    expect(fs.calls.filter((call) => call.op === 'readText')).toEqual([]);
    const logged = sink.lines.map((entry) => entry.line).join('\n');
    expect(logged).toContain('links to a protected file');
    expect(logged).not.toContain(target);
  });

  it('is undefined for a dangling link', async () => {
    const fs = new MemoryFileSystem().link(settings, 'symlink', '/nowhere/settings.json');
    expect(await memoryLayout(fs).readCleanupPeriodDays(config)).toBeUndefined();
  });
});

describe('cleanupPeriodDaysOf', () => {
  it.each([
    ['{"cleanupPeriodDays":30}', 30],
    ['{"cleanupPeriodDays":1}', 1],
    ['{"cleanupPeriodDays":3650}', 3650],
    ['\uFEFF{"cleanupPeriodDays":14}', 14],
    ['{"cleanupPeriodDays":0}', undefined],
    ['{"cleanupPeriodDays":-5}', undefined],
    ['{"cleanupPeriodDays":1.5}', undefined],
    ['{"cleanupPeriodDays":"30"}', undefined],
    ['{"cleanupPeriodDays":null}', undefined],
    ['{"cleanupPeriodDays":true}', undefined],
    ['{"other":30}', undefined],
    ['{"nested":{"cleanupPeriodDays":30}}', undefined],
    ['{"__proto__":{"cleanupPeriodDays":30}}', undefined],
    ['[{"cleanupPeriodDays":30}]', undefined],
    ['30', undefined],
    ['null', undefined],
    ['{"cleanupPeriodDays":30,', undefined],
    ['', undefined],
  ])('%s -> %s', (text, expected) => {
    expect(cleanupPeriodDaysOf(text)).toBe(expected);
  });
});
