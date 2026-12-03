/**
 * Compatibility: the layout and the reader follow the injected platform's path rules, so the Windows layout
 * (drive letters, UNC, junctions, backslashes) is verified on any host, and folder names match Claude Code's
 * rule for the path shapes each platform produces (SESSION_STORAGE_RESEARCH.md §2.2 platform notes).
 */
import { describe, expect, it } from 'vitest';

import { ClaudeLayoutService } from '../../../src/adapters/claude/storage/layout';
import {
  encodeProjectDirName,
  matchesProjectDirName,
  projectDirNameCandidates,
} from '../../../src/adapters/claude/storage/project-dir-name';
import { BoundedTranscriptReader } from '../../../src/adapters/claude/storage/transcript-reader';
import { MemoryFileSystem } from '../../fixtures/transcripts/memory-file-system';
import { testUuid, typicalSession } from '../../fixtures/transcripts/builder';
import { testPlatform } from '../../fixtures/transcripts/support';

const ID = testUuid(61);

describe('Windows layout (path.win32 rules on any host)', () => {
  const home = 'C:\\Users\\Tester';
  const config = `${home}\\.claude`;
  const folderName = encodeProjectDirName('C:\\Work\\My App');
  const folder = `${config}\\projects\\${folderName}`;
  const transcript = `${folder}\\${ID}.jsonl`;

  function windowsFs(): MemoryFileSystem {
    return new MemoryFileSystem()
      .dir(folder)
      .file(transcript, typicalSession(ID, { cwd: 'C:\\Work\\My App' }).text())
      .dir(`${folder}\\${ID}`)
      .dir(`${folder}\\${ID}\\subagents`)
      .dir(`${folder}\\${ID}\\tool-results`)
      .file(`${folder}\\${ID}\\custom-title.json`, '{"customTitle":"Windows rename"}')
      .dir(`${config}\\file-history`)
      .dir(`${config}\\file-history\\${ID}`);
  }

  it('uses %USERPROFILE%\\.claude for the default account and the "C--" folder naming', () => {
    const layout = new ClaudeLayoutService({
      fs: windowsFs(),
      platform: testPlatform('win32', home),
    });
    expect(layout.configDirPath({ kind: 'default' })).toBe(config);
    expect(layout.projectsDir(config)).toBe(`${config}\\projects`);
    expect(folderName).toBe('C--Work-My-App');
  });

  it('lists the session artifacts with backslash paths', async () => {
    const layout = new ClaudeLayoutService({
      fs: windowsFs(),
      platform: testPlatform('win32', home),
    });
    expect(await layout.sessionArtifacts(config, folderName, ID)).toEqual({
      transcript,
      sidecarDirs: [`${folder}\\${ID}\\subagents`, `${folder}\\${ID}\\tool-results`],
      fileHistoryDir: `${config}\\file-history\\${ID}`,
    });
  });

  it('reads a Windows transcript path, its windows and its sidecar', async () => {
    const fs = windowsFs();
    const reader = new BoundedTranscriptReader({ fs, platform: 'win32' });
    const metadata = await reader.read(transcript, { previews: false });
    expect(metadata).toMatchObject({
      sessionId: ID,
      title: 'Windows rename',
      titleSource: 'custom',
      cwd: 'C:\\Work\\My App',
    });
    expect(fs.calls.filter((call) => call.op === 'readRange').map((call) => call.path)).toEqual([
      transcript,
      `${folder}\\${ID}\\custom-title.json`,
    ]);
  });

  it('accepts forward slashes in a Windows transcript path', async () => {
    const fs = new MemoryFileSystem()
      .dir('C:/cfg/projects/C--x')
      .file(`C:/cfg/projects/C--x/${ID}.jsonl`, typicalSession(ID).text());
    const metadata = await new BoundedTranscriptReader({ fs, platform: 'win32' }).read(
      `C:/cfg/projects/C--x/${ID}.jsonl`,
      {
        previews: false,
      },
    );
    expect(metadata.health).toBe('ok');
  });

  it('reads a custom config dir on a UNC share', () => {
    const layout = new ClaudeLayoutService({
      fs: new MemoryFileSystem(),
      platform: testPlatform('win32', home),
    });
    const unc = '\\\\server\\share\\claude\\client-a';
    expect(layout.configDirPath({ kind: 'custom', path: unc })).toBe(unc);
    expect(layout.projectsDir(unc)).toBe(`${unc}\\projects`);
  });
});

describe('POSIX layouts', () => {
  it.each([
    ['darwin', '/Users/Tester'],
    ['linux', '/home/tester'],
  ] as const)('%s: default dir under the home folder, forward slashes', (platform, home) => {
    const layout = new ClaudeLayoutService({
      fs: new MemoryFileSystem(),
      platform: testPlatform(platform, home),
    });
    expect(layout.configDirPath({ kind: 'default' })).toBe(`${home}/.claude`);
    expect(layout.projectsDir(`${home}/.claude`)).toBe(`${home}/.claude/projects`);
  });
});

describe('folder names for platform path shapes', () => {
  it('macOS: the physical /private/tmp path gets its own name (realpath happens before encoding)', () => {
    expect(encodeProjectDirName('/private/tmp/work')).toBe('-private-tmp-work');
    expect(encodeProjectDirName('/tmp/work')).toBe('-tmp-work');
  });

  it('Windows: drive-letter case is kept by the rule (C-- vs c--) and only folds on lookup', () => {
    const upper = projectDirNameCandidates('C:\\Users\\Dev\\app');
    const lower = projectDirNameCandidates('c:\\Users\\Dev\\app');
    expect(upper.exact).toBe('C--Users-Dev-app');
    expect(lower.exact).toBe('c--Users-Dev-app');
    expect(matchesProjectDirName(lower.exact, upper)).toBe(false);
    expect(matchesProjectDirName(lower.exact, upper, true)).toBe(true);
  });

  it('WSL and Windows views of one folder get different names', () => {
    expect(encodeProjectDirName('/mnt/c/Users/Dev/app')).toBe('-mnt-c-Users-Dev-app');
    expect(encodeProjectDirName('C:\\Users\\Dev\\app')).toBe('C--Users-Dev-app');
  });

  it('Windows: long paths produce names of at most ~207 characters', () => {
    const deep = `C:\\Users\\Dev\\${'Very Long Folder Name\\'.repeat(15)}repo`;
    const name = encodeProjectDirName(deep);
    expect(name.startsWith('C--Users-Dev-Very-Long-Folder-Name-')).toBe(true);
    expect(name.length).toBeGreaterThan(200);
    expect(name.length).toBeLessThanOrEqual(207);
  });

  it('a long-name folder created by another hash implementation is still found by its prefix (2.1.224+)', () => {
    const candidates = projectDirNameCandidates(`/Users/dev/${'nested-folder/'.repeat(20)}repo`);
    const fromOtherBuild = `${candidates.longNamePrefix ?? ''}-${(123456789).toString(36)}`;
    expect(fromOtherBuild).not.toBe(candidates.exact);
    expect(matchesProjectDirName(fromOtherBuild, candidates)).toBe(true);
  });
});
