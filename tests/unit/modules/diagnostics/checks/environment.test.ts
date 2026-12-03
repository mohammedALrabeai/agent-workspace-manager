import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../../src/core/errors';
import {
  mentionsConfigDir,
  SHELL_PROFILE_MAX_BYTES,
  shellProfilePaths,
} from '../../../../../src/modules/diagnostics';
import { ENVIRONMENT_CHECKS } from '../../../../../src/modules/diagnostics/checks/environment';
import { environmentInfo, FakeExtensionHostEnvironment } from '../../../../support/fakes';
import { createHarness, type DiagnosticsHarness } from '../support/diagnostics-harness';

function withEnv(h: DiagnosticsHarness, vars: Record<string, string | undefined>): void {
  h.deps = { ...h.deps, hostEnv: new FakeExtensionHostEnvironment(vars) };
}

describe('environment checks', () => {
  it('lists its checks in report order', () => {
    expect(ENVIRONMENT_CHECKS.map((check) => check.id)).toEqual([
      'env.supported',
      'env.inherited-config-dir',
      'env.credential-override',
      'env.secure-storage-redirect',
      'env.project-dir-override',
      'env.subprocess-scrub',
      'shell.exports-config-dir',
    ]);
  });

  describe('env.supported', () => {
    it('is ok for a local VS Code window', async () => {
      const h = createHarness();
      expect(await h.run('env.supported')).toEqual([
        { severity: 'ok', params: { appName: 'Visual Studio Code' } },
      ]);
    });

    it('informs about untested forks', async () => {
      const h = createHarness();
      h.deps = { ...h.deps, environment: environmentInfo({ appName: 'Cursor' }) };
      expect(await h.run('env.supported')).toEqual([
        { severity: 'info', params: { appName: 'Cursor', reason: 'fork-untested' } },
      ]);
    });

    it('is an error (AWM-CMP-005) for web and remote windows', async () => {
      const h = createHarness();
      h.deps = { ...h.deps, environment: environmentInfo({ uiKind: 'web' }) };
      expect(await h.run('env.supported')).toEqual([
        {
          severity: 'error',
          params: { appName: 'Visual Studio Code', reason: 'web' },
          errorCode: 'AWM-CMP-005',
        },
      ]);
      h.deps = { ...h.deps, environment: environmentInfo({ remoteName: 'ssh-remote' }) };
      expect(await h.run('env.supported')).toEqual([
        {
          severity: 'error',
          params: { appName: 'Visual Studio Code', reason: 'remote', remoteName: 'ssh-remote' },
          errorCode: 'AWM-CMP-005',
        },
      ]);
    });

    it('warns (AWM-CMP-005) for a workspace with non-file folders', async () => {
      const h = createHarness();
      h.workspace.change({ kind: 'folder', folders: [], hasNonFileFolders: true });
      expect(await h.run('env.supported')).toEqual([
        {
          severity: 'warning',
          params: { appName: 'Visual Studio Code', reason: 'non-file-workspace' },
          errorCode: 'AWM-CMP-005',
        },
      ]);
    });
  });

  describe('env.inherited-config-dir', () => {
    it('is ok when VS Code did not inherit CLAUDE_CONFIG_DIR', async () => {
      const h = createHarness();
      expect(await h.run('env.inherited-config-dir')).toEqual([
        { severity: 'ok', params: { variable: 'CLAUDE_CONFIG_DIR' } },
      ]);
    });

    it('warns (AWM-CFG-003) about an inherited absolute value, without the value', async () => {
      const h = createHarness();
      withEnv(h, { CLAUDE_CONFIG_DIR: '/home/tester/.claude-clients/secret-client' });
      const results = await h.run('env.inherited-config-dir');
      expect(results).toEqual([
        {
          severity: 'warning',
          params: { variable: 'CLAUDE_CONFIG_DIR', valid: true },
          errorCode: 'AWM-CFG-003',
        },
      ]);
      expect(JSON.stringify(results)).not.toContain('secret-client');
    });

    it.each([
      ['', 'empty'],
      ['relative/dir', 'relative'],
      ['~/.claude', 'tilde'],
    ])('classifies the unusable value %j as %s (AWM-CFG-002)', async (value, problem) => {
      const h = createHarness();
      withEnv(h, { CLAUDE_CONFIG_DIR: value });
      expect(await h.run('env.inherited-config-dir')).toEqual([
        {
          severity: 'warning',
          params: { variable: 'CLAUDE_CONFIG_DIR', valid: false, problem },
          errorCode: 'AWM-CFG-002',
        },
      ]);
    });

    it('matches variable names case-insensitively on Windows only', async () => {
      const windows = createHarness({ platform: 'win32' });
      withEnv(windows, { claude_config_dir: 'relative' });
      expect((await windows.run('env.inherited-config-dir'))[0]?.params).toEqual({
        variable: 'CLAUDE_CONFIG_DIR',
        valid: false,
        problem: 'relative',
      });
      const linux = createHarness({ platform: 'linux' });
      withEnv(linux, { claude_config_dir: 'relative' });
      expect((await linux.run('env.inherited-config-dir'))[0]?.severity).toBe('ok');
    });
  });

  describe('env.credential-override', () => {
    it('is ok without credential variables', async () => {
      const h = createHarness();
      expect(await h.run('env.credential-override')).toEqual([
        { severity: 'ok', params: { count: 0 } },
      ]);
    });

    it('reports one warning (AWM-AUTH-007) per variable name, never its value', async () => {
      const h = createHarness();
      withEnv(h, {
        ANTHROPIC_API_KEY: 'sk-ant-api03-SECRETSECRETSECRET',
        CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret-value',
        ANTHROPIC_ORGANIZATION_ID: 'org-secret-value',
        CLAUDE_CODE_USE_BEDROCK: '1',
        UNRELATED: 'x',
      });
      const results = await h.run('env.credential-override');
      expect(results).toEqual([
        {
          severity: 'warning',
          params: { variable: 'ANTHROPIC_API_KEY', kind: 'credential' },
          errorCode: 'AWM-AUTH-007',
        },
        {
          severity: 'warning',
          params: { variable: 'CLAUDE_CODE_OAUTH_TOKEN', kind: 'credential' },
          errorCode: 'AWM-AUTH-007',
        },
        {
          severity: 'warning',
          params: { variable: 'ANTHROPIC_ORGANIZATION_ID', kind: 'credential' },
          errorCode: 'AWM-AUTH-007',
        },
        {
          severity: 'warning',
          params: { variable: 'CLAUDE_CODE_USE_BEDROCK', kind: 'provider' },
          errorCode: 'AWM-AUTH-007',
        },
      ]);
      const text = JSON.stringify(results);
      for (const secret of ['SECRETSECRET', 'oauth-secret-value', 'org-secret-value']) {
        expect(text).not.toContain(secret);
      }
    });

    it('detects an empty credential variable (present means set) and Windows spellings', async () => {
      const h = createHarness({ platform: 'win32' });
      withEnv(h, { anthropic_auth_token: '', Anthropic_Organization_Id: 'x' });
      const variables = (await h.run('env.credential-override')).map((r) => r.params.variable);
      expect(variables).toEqual(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_ORGANIZATION_ID']);
    });

    it('ignores variables whose value is not a string', async () => {
      const h = createHarness();
      withEnv(h, { ANTHROPIC_ORGANIZATION_ID: undefined });
      expect((await h.run('env.credential-override'))[0]?.severity).toBe('ok');
    });
  });

  describe('env.secure-storage-redirect', () => {
    it('is ok when the variable is absent', async () => {
      const h = createHarness();
      expect(await h.run('env.secure-storage-redirect')).toEqual([
        { severity: 'ok', params: { variable: 'CLAUDE_SECURESTORAGE_CONFIG_DIR' } },
      ]);
    });

    it.each([
      ['', true],
      ['/somewhere/else', false],
    ])('warns for the value %j (empty: %s)', async (value, empty) => {
      const h = createHarness();
      withEnv(h, { CLAUDE_SECURESTORAGE_CONFIG_DIR: value });
      expect(await h.run('env.secure-storage-redirect')).toEqual([
        {
          severity: 'warning',
          params: { variable: 'CLAUDE_SECURESTORAGE_CONFIG_DIR', empty },
          errorCode: 'AWM-AUTH-007',
        },
      ]);
    });
  });

  describe('env.project-dir-override and env.subprocess-scrub', () => {
    it('are ok when the variables are absent', async () => {
      const h = createHarness();
      expect(await h.run('env.project-dir-override')).toEqual([
        { severity: 'ok', params: { variable: 'CLAUDE_CODE_PROJECT_DIR_NAME' } },
      ]);
      expect(await h.run('env.subprocess-scrub')).toEqual([
        { severity: 'ok', params: { variable: 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB' } },
      ]);
    });

    it('report the variables by name when present', async () => {
      const h = createHarness();
      withEnv(h, { CLAUDE_CODE_PROJECT_DIR_NAME: 'shared', CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' });
      expect(await h.run('env.project-dir-override')).toEqual([
        { severity: 'warning', params: { variable: 'CLAUDE_CODE_PROJECT_DIR_NAME' } },
      ]);
      expect(await h.run('env.subprocess-scrub')).toEqual([
        { severity: 'info', params: { variable: 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB' } },
      ]);
    });
  });

  describe('shell.exports-config-dir', () => {
    it('is ok when no start-up file mentions CLAUDE_CONFIG_DIR', async () => {
      const h = createHarness();
      h.fs.file(h.inHome('.zshrc'), 'export PATH="$HOME/bin:$PATH"\n');
      h.fs.file(
        h.inHome('.bashrc'),
        '# export CLAUDE_CONFIG_DIR=~/.claude-old\n   #CLAUDE_CONFIG_DIR\n',
      );
      expect(await h.run('shell.exports-config-dir')).toEqual([
        { severity: 'ok', params: { scanned: 2, skipped: 0 } },
      ]);
    });

    it('reports only the display path of every file that sets it (AWM-CFG-003)', async () => {
      const h = createHarness();
      h.fs.file(h.inHome('.zshrc'), 'export CLAUDE_CONFIG_DIR="$HOME/.claude-clients/work"\n');
      h.fs.file(h.inHome('.config', 'fish', 'config.fish'), 'set -gx claude_config_dir /x\n');
      h.fs.file(
        h.inHome('.config', 'powershell', 'profile.ps1'),
        '$env:CLAUDE_CONFIG_DIR = "C:\\x"',
      );
      const results = await h.run('shell.exports-config-dir');
      expect(results).toEqual([
        { severity: 'warning', params: { file: '~/.zshrc' }, errorCode: 'AWM-CFG-003' },
        {
          severity: 'warning',
          params: { file: '~/.config/fish/config.fish' },
          errorCode: 'AWM-CFG-003',
        },
        {
          severity: 'warning',
          params: { file: '~/.config/powershell/profile.ps1' },
          errorCode: 'AWM-CFG-003',
        },
      ]);
      expect(JSON.stringify(results)).not.toContain('claude-clients/work');
    });

    it('skips oversized and unreadable files without failing', async () => {
      const h = createHarness();
      h.fs.file(
        h.inHome('.profile'),
        `export CLAUDE_CONFIG_DIR=/x\n${'#'.repeat(SHELL_PROFILE_MAX_BYTES)}`,
      );
      h.fs.file(h.inHome('.bashrc'), 'CLAUDE_CONFIG_DIR=/x');
      h.fs.fail(h.inHome('.bashrc'), new AwmError('AWM-PERM-001'));
      h.fs.dir(h.inHome('.zshenv'));
      expect(await h.run('shell.exports-config-dir')).toEqual([
        { severity: 'ok', params: { scanned: 0, skipped: 3 } },
      ]);
    });

    it('searches the PowerShell profiles in Documents and OneDrive on Windows', async () => {
      const h = createHarness({ platform: 'win32' });
      h.fs.file(
        h.inHome('OneDrive', 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
        '[Environment]::SetEnvironmentVariable("CLAUDE_CONFIG_DIR", "C:\\a")\r\n',
      );
      expect(await h.run('shell.exports-config-dir')).toEqual([
        {
          severity: 'warning',
          params: {
            file: '~\\OneDrive\\Documents\\WindowsPowerShell\\Microsoft.PowerShell_profile.ps1',
          },
          errorCode: 'AWM-CFG-003',
        },
      ]);
    });

    it('fails as a whole (isolated by the service) when the home folder is unknown', async () => {
      const h = createHarness();
      h.deps = {
        ...h.deps,
        platform: {
          info: h.platform.info,
          paths: {
            ...h.platform.paths,
            homeDir: () => {
              throw new AwmError('AWM-VAL-001', { details: { reason: 'home-unavailable' } });
            },
          },
        },
      };
      await expect(h.run('shell.exports-config-dir')).rejects.toMatchObject({
        code: 'AWM-VAL-001',
      });
    });
  });
});

describe('shellProfilePaths', () => {
  it('lists POSIX start-up files and the platform PowerShell profiles', () => {
    expect(shellProfilePaths('/home/u', 'linux')).toEqual([
      '/home/u/.zshenv',
      '/home/u/.zprofile',
      '/home/u/.zshrc',
      '/home/u/.zlogin',
      '/home/u/.bash_profile',
      '/home/u/.bash_login',
      '/home/u/.bashrc',
      '/home/u/.profile',
      '/home/u/.config/fish/config.fish',
      '/home/u/.config/powershell/Microsoft.PowerShell_profile.ps1',
      '/home/u/.config/powershell/Microsoft.VSCode_profile.ps1',
      '/home/u/.config/powershell/profile.ps1',
    ]);
    const windows = shellProfilePaths('C:\\Users\\u', 'win32');
    expect(windows).toContain('C:\\Users\\u\\.bashrc');
    expect(windows).toContain(
      'C:\\Users\\u\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1',
    );
    expect(windows).toContain('C:\\Users\\u\\Documents\\WindowsPowerShell\\profile.ps1');
    expect(windows).toContain(
      'C:\\Users\\u\\OneDrive\\Documents\\PowerShell\\Microsoft.VSCode_profile.ps1',
    );
    expect(windows).toHaveLength(9 + 12);
  });
});

describe('mentionsConfigDir', () => {
  it.each([
    ['export CLAUDE_CONFIG_DIR=/x', true],
    ['  setenv claude_config_dir /x', true],
    ['echo ok # CLAUDE_CONFIG_DIR in a trailing comment', true],
    ['# export CLAUDE_CONFIG_DIR=/x', false],
    ['\t#CLAUDE_CONFIG_DIR', false],
    ['line one\r\nline two\rexport CLAUDE_CONFIG_DIR=/y', true],
    ['CLAUDE_CONFIG', false],
    ['', false],
  ])('%j -> %s', (text, expected) => {
    expect(mentionsConfigDir(text)).toBe(expected);
  });
});
