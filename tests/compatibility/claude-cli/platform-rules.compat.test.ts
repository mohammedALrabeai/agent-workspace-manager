/**
 * Platform-specific rules of the CLI adapter, simulated on any host through injected platform values
 * (COMPATIBILITY_MATRIX.md "Simulated"): config-dir validation, environment-name case rules, transcript
 * containment and executable sources on macOS, Linux and Windows.
 */
import { describe, expect, it } from 'vitest';
import { installSource } from '../../../src/adapters/claude/cli/discovery';
import {
  buildAccountEnvironment,
  configDirProblem,
  detectEnvironmentFindings,
} from '../../../src/adapters/claude/cli/environment';
import { DefaultLaunchSpecBuilder } from '../../../src/adapters/claude/cli/launch-specs';
import { createPlatformAdapter, type PlatformId } from '../../../src/adapters/platforms';
import { AwmError } from '../../../src/core/errors';
import type { ConfigDirRef } from '../../../src/domain/account';

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('CLAUDE_CONFIG_DIR values per platform', () => {
  it.each<[PlatformId, string, string | undefined]>([
    ['darwin', '/Users/dev/.claude-clients/a', undefined],
    ['darwin', '/Users/dev/.claude-clients/a/', undefined],
    ['linux', '/home/dev/.claude-clients/a', undefined],
    ['linux', 'C:\\Users\\dev', 'relative'],
    ['win32', 'C:\\Users\\dev\\.claude-clients\\a', undefined],
    ['win32', 'c:/Users/dev/.claude-clients/a', undefined],
    ['win32', '\\\\server\\share\\claude\\a', undefined],
    ['win32', '\\\\?\\C:\\Users\\dev\\.claude-clients\\a', undefined],
    ['win32', 'C:Users\\dev', 'relative'],
    ['win32', '\\Users\\dev', 'relative'],
    ['win32', '/Users/dev', 'relative'],
    ['win32', '~\\.claude', 'tilde'],
  ])('%s: %j -> %s', (platform, value, problem) => {
    expect(configDirProblem(value, platform)).toBe(problem);
  });

  it('passes every accepted spelling through verbatim', () => {
    for (const path of ['c:/Users/dev/a', '\\\\?\\C:\\Users\\dev\\a', 'C:\\Users\\dev\\a\\']) {
      const { overlay } = buildAccountEnvironment(
        { kind: 'custom', path },
        {},
        { purpose: 'status', platform: 'win32' },
      );
      expect(overlay.CLAUDE_CONFIG_DIR).toBe(path);
    }
  });
});

describe('environment variable names', () => {
  const host = { Anthropic_Api_Key: 'x', claude_code_use_vertex: '1', ClaudeCode: '1' };

  it('are case-insensitive on Windows', () => {
    expect(detectEnvironmentFindings(host, 'win32').map((finding) => finding.variable)).toEqual([
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDECODE',
    ]);
  });

  it.each<PlatformId>(['darwin', 'linux'])('are case-sensitive on %s', (platform) => {
    expect(detectEnvironmentFindings(host, platform)).toEqual([]);
  });
});

describe('fork transcript containment per platform', () => {
  const cases: ReadonlyArray<[PlatformId, string, string, string, boolean]> = [
    // platform, home, target config dir, transcript, refused (inside the target folder)
    [
      'darwin',
      '/Users/dev',
      '/Users/dev/.claude-clients/b',
      `/Users/Dev/.claude-clients/B/projects/p/${SESSION}.jsonl`,
      true,
    ],
    [
      'darwin',
      '/Users/dev',
      '/Users/dev/.claude-clients/b/',
      `/Users/dev/.claude-clients/b/projects/p/${SESSION}.jsonl`,
      true,
    ],
    [
      'darwin',
      '/Users/dev',
      '/Users/dev/.claude-clients/b',
      `/Users/dev/.claude-clients/bb/projects/p/${SESSION}.jsonl`,
      false,
    ],
    [
      'linux',
      '/home/dev',
      '/home/dev/.claude-clients/b',
      `/home/dev/.claude-clients/B/projects/p/${SESSION}.jsonl`,
      false,
    ],
    [
      'linux',
      '/home/dev',
      '/home/dev/.claude-clients/b',
      `/home/dev/.claude-clients/b/projects/p/${SESSION}.jsonl`,
      true,
    ],
    [
      'win32',
      'C:\\Users\\dev',
      'C:\\Users\\dev\\.claude-clients\\b',
      `c:\\users\\DEV\\.claude-clients\\b\\projects\\p\\${SESSION}.jsonl`,
      true,
    ],
    [
      'win32',
      'C:\\Users\\dev',
      'C:\\Users\\dev\\.claude-clients\\b',
      `C:/Users/dev/.claude-clients/b/projects/p/${SESSION}.jsonl`,
      true,
    ],
    [
      'win32',
      'C:\\Users\\dev',
      'C:\\Users\\dev\\.claude-clients\\b',
      `D:\\Users\\dev\\.claude-clients\\b\\projects\\p\\${SESSION}.jsonl`,
      false,
    ],
  ];

  it.each(cases)(
    '%s: target %j, transcript %j',
    (platform, home, targetDir, transcript, refused) => {
      const builder = new DefaultLaunchSpecBuilder({
        hostEnv: {},
        platform: createPlatformAdapter({ platform, homeDir: home, env: {} }),
        settings: () => ({ skipIdeAutoInstall: false }),
        configDirPath: (account) => (account.kind === 'custom' ? account.path : `${home}/.claude`),
      });
      const target: ConfigDirRef = { kind: 'custom', path: targetDir };
      const exe = platform === 'win32' ? 'C:\\Tools\\claude.exe' : '/usr/local/bin/claude';
      const cwd = platform === 'win32' ? 'C:\\work' : `${home}/work`;
      const build = () => builder.forkFromTranscript(exe, target, 'B', transcript, cwd);
      if (refused) {
        expect(build).toThrow(AwmError);
      } else {
        expect(build().args).toEqual(['--resume', transcript, '--fork-session']);
      }
    },
  );
});

describe("executable sources of each platform's install locations", () => {
  it.each<[PlatformId, string, readonly string[]]>([
    [
      'darwin',
      '/Users/dev',
      ['native-installer', 'legacy-local', 'homebrew', 'homebrew', 'npm-global'],
    ],
    ['linux', '/home/dev', ['native-installer', 'legacy-local', 'npm-global', 'system', 'system']],
    ['win32', 'C:\\Users\\dev', ['native-installer', 'npm-global']],
  ])('%s', (platform, home, sources) => {
    const adapter = createPlatformAdapter({ platform, homeDir: home, env: {} });
    expect(adapter.claudeInstallCandidates().map((path) => installSource(path, platform))).toEqual(
      sources,
    );
  });
});
