import { describe, expect, it, vi } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { DiscoveredFolder } from '../../../../src/modules/accounts';
import {
  accountRecord,
  createAccountHarness,
  type AccountHarness,
} from './support/account-harness';
import type { MemoryFileSystem } from './support/memory-file-system';

const HOME = '/home/tester';
const ROOT = `${HOME}/.claude-clients`;
const PANEL = 'claudeCode.environmentVariables';

function memfsOf(h: AccountHarness): MemoryFileSystem {
  if (h.memfs === undefined) throw new Error('in-memory file system expected');
  return h.memfs;
}

function custom(path: string): DiscoveredFolder['configDir'] {
  return { kind: 'custom', path };
}

describe('RegistryAccountService.discover', () => {
  it('finds nothing in an empty home folder', async () => {
    const h = createAccountHarness();
    expect(await h.service.discover()).toEqual([]);
  });

  it('finds the default account through ~/.claude or ~/.claude.json', async () => {
    const withFolder = createAccountHarness();
    memfsOf(withFolder).addDirectory(`${HOME}/.claude`);
    expect(await withFolder.service.discover()).toEqual([
      {
        configDir: { kind: 'default' },
        displayPath: '~/.claude',
        sources: ['default-account'],
        looksLikeClaudeConfig: false,
        alreadyManaged: false,
      },
    ]);
    const withConfigFile = createAccountHarness();
    memfsOf(withConfigFile).addFile(`${HOME}/.claude.json`, '{"secret":"never read"}');
    const [found] = await withConfigFile.service.discover();
    expect(found).toMatchObject({ configDir: { kind: 'default' }, looksLikeClaudeConfig: true });
  });

  it('lists folders of the accounts root and of ~/.claude-profiles with marker checks', async () => {
    const h = createAccountHarness();
    memfsOf(h)
      .addDirectory(`${ROOT}/with-projects/projects`)
      .addFile(`${ROOT}/with-settings/settings.json`, '{}')
      .addFile(`${ROOT}/with-global/.claude.json`, '{}')
      .addDirectory(`${ROOT}/empty`)
      .addDirectory(`${ROOT}/.hidden`)
      .addFile(`${ROOT}/notes.txt`)
      .addDirectory('/data/elsewhere')
      .addSymlink(`${ROOT}/linked`, '/data/elsewhere')
      .addSymlink(`${ROOT}/dangling`, '/data/gone')
      .addSymlink(`${ROOT}/file-link`, `${ROOT}/notes.txt`)
      .addDirectory(`${HOME}/.claude-profiles/work/projects`);
    const found = await h.service.discover();
    expect(found.map((f) => [f.displayPath, f.sources, f.looksLikeClaudeConfig])).toEqual([
      ['~/.claude-clients/empty', ['accounts-root'], false],
      ['~/.claude-clients/linked', ['accounts-root'], false],
      ['~/.claude-clients/with-global', ['accounts-root'], true],
      ['~/.claude-clients/with-projects', ['accounts-root'], true],
      ['~/.claude-clients/with-settings', ['accounts-root'], true],
      ['~/.claude-profiles/work', ['other-tool-profiles'], true],
    ]);
    expect(found[1]?.configDir).toEqual(custom(`${ROOT}/linked`));
  });

  it('scans the configured accounts root and the default one, and skips an unusable setting with a log entry', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory('/srv/accounts/one').addDirectory(`${ROOT}/default-root-child`);
    await h.setAccountsRoot('/srv/accounts');
    const both = await h.service.discover();
    expect(both.map((f) => [f.displayPath, f.sources])).toEqual([
      ['/srv/accounts/one', ['accounts-root']],
      ['~/.claude-clients/default-root-child', ['accounts-root']],
    ]);
    await h.setAccountsRoot('~/.claude-clients/');
    expect((await h.service.discover()).map((f) => f.displayPath)).toEqual([
      '~/.claude-clients/default-root-child',
    ]);
    await h.setAccountsRoot('relative/root');
    expect((await h.service.discover()).map((f) => f.displayPath)).toEqual([
      '~/.claude-clients/default-root-child',
    ]);
    expect(h.logText()).toContain('The accounts root setting is not usable; discovery skips it');
    expect(h.logText()).toContain('Account folder discovery finished {found=1, managed=0}');
  });

  it('reads CLAUDE_CONFIG_DIR from the panel setting, the terminal setting and the inherited environment', async () => {
    const h = createAccountHarness({
      hostEnv: { CLAUDE_CONFIG_DIR: `${HOME}/from-env`, PATH: '/usr/bin' },
    });
    memfsOf(h)
      .addDirectory(`${HOME}/from-panel/projects`)
      .addDirectory(`${HOME}/from-terminal`)
      .addDirectory(`${HOME}/from-env`)
      .addDirectory(`${HOME}/workspace-only`);
    h.settingsPort.set(PANEL, {
      globalValue: [
        { name: 'OTHER', value: `${HOME}/ignored` },
        { name: 'CLAUDE_CONFIG_DIR', value: `${HOME}/from-panel` },
        'not an entry',
      ],
      workspaceValue: [{ name: 'CLAUDE_CONFIG_DIR', value: `${HOME}/workspace-only` }],
    });
    h.settingsPort.set('terminal.integrated.env.linux', {
      globalValue: { CLAUDE_CONFIG_DIR: `${HOME}/from-terminal`, EDITOR: 'vim' },
    });
    h.settingsPort.set('terminal.integrated.env.osx', {
      globalValue: { CLAUDE_CONFIG_DIR: `${HOME}/workspace-only` },
    });
    const found = await h.service.discover();
    expect(found).toEqual([
      {
        configDir: custom(`${HOME}/from-panel`),
        displayPath: '~/from-panel',
        sources: ['claude-panel-setting'],
        looksLikeClaudeConfig: true,
        alreadyManaged: false,
      },
      {
        configDir: custom(`${HOME}/from-terminal`),
        displayPath: '~/from-terminal',
        sources: ['terminal-setting'],
        looksLikeClaudeConfig: false,
        alreadyManaged: false,
      },
      {
        configDir: custom(`${HOME}/from-env`),
        displayPath: '~/from-env',
        sources: ['inherited-environment'],
        looksLikeClaudeConfig: false,
        alreadyManaged: false,
      },
    ]);
  });

  it('ignores empty, relative and "~" values with a log entry, and skips folders that do not exist', async () => {
    const h = createAccountHarness({ hostEnv: { CLAUDE_CONFIG_DIR: '' } });
    h.settingsPort.set(PANEL, {
      globalValue: [
        { name: 'CLAUDE_CONFIG_DIR', value: 'relative/dir' },
        { name: 'CLAUDE_CONFIG_DIR', value: '~/tilde' },
        { name: 'CLAUDE_CONFIG_DIR', value: 42 },
        { name: 'CLAUDE_CONFIG_DIR', value: `${HOME}/missing` },
      ],
    });
    h.settingsPort.set('terminal.integrated.env.linux', {
      globalValue: { CLAUDE_CONFIG_DIR: null },
    });
    expect(await h.service.discover()).toEqual([]);
    const log = h.logText();
    for (const reason of ['relative', 'tilde', 'not-a-string', 'empty']) {
      expect(log).toContain(`reason=${reason}`);
    }
    expect(log).toContain('source=inherited-environment');
    expect(log).toContain('A configured CLAUDE_CONFIG_DIR folder does not exist');
    expect(log).not.toContain('missing}');
  });

  it('ignores settings with unexpected shapes', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory(`${HOME}/acct`);
    h.settingsPort.set(PANEL, { globalValue: { CLAUDE_CONFIG_DIR: `${HOME}/acct` } });
    h.settingsPort.set('terminal.integrated.env.linux', { globalValue: [`${HOME}/acct`] });
    expect(await h.service.discover()).toEqual([]);
    h.settingsPort.set(PANEL, {
      globalValue: [{ name: 42, value: `${HOME}/acct` }, { value: `${HOME}/acct` }, null],
    });
    expect(await h.service.discover()).toEqual([]);
  });

  it('merges sources per folder and keeps the spelling Claude Code is launched with', async () => {
    const h = createAccountHarness({ hostEnv: { CLAUDE_CONFIG_DIR: `${ROOT}/work` } });
    memfsOf(h).addDirectory(`${ROOT}/work`);
    h.settingsPort.set(PANEL, {
      globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: `${ROOT}/work/` }],
    });
    expect(await h.service.discover()).toEqual([
      {
        // The exact value is kept for launching; the display form is normalized by the path service.
        configDir: custom(`${ROOT}/work/`),
        displayPath: '~/.claude-clients/work',
        sources: ['accounts-root', 'claude-panel-setting', 'inherited-environment'],
        looksLikeClaudeConfig: false,
        alreadyManaged: false,
      },
    ]);
  });

  it('lists a source once even when it names the same folder twice', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory(`${HOME}/acct`);
    h.settingsPort.set(PANEL, {
      globalValue: [
        { name: 'CLAUDE_CONFIG_DIR', value: `${HOME}/acct` },
        { name: 'CLAUDE_CONFIG_DIR', value: `${HOME}/./acct` },
      ],
    });
    const found = await h.service.discover();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      configDir: custom(`${HOME}/acct`),
      sources: ['claude-panel-setting'],
    });
  });

  it('marks folders and the default account that are already managed (by canonical key)', async () => {
    const h = createAccountHarness({
      registry: {
        accounts: [
          accountRecord({
            id: '00000000-0000-4000-8000-000000000101',
            configDir: { kind: 'default' },
          }),
          accountRecord({
            id: '00000000-0000-4000-8000-000000000102',
            configDir: { kind: 'custom', path: '/data/real-work' },
          }),
        ],
      },
    });
    memfsOf(h)
      .addDirectory(`${HOME}/.claude`)
      .addDirectory('/data/real-work')
      .addSymlink(`${ROOT}/work`, '/data/real-work')
      .addDirectory(`${ROOT}/new`);
    const found = await h.service.discover();
    expect(found.map((f) => [f.displayPath, f.alreadyManaged])).toEqual([
      ['~/.claude', true],
      ['~/.claude-clients/new', false],
      ['~/.claude-clients/work', true],
    ]);
  });

  it('keeps going when one source fails, and logs it', async () => {
    const h = createAccountHarness();
    const fs = memfsOf(h);
    fs.addDirectory(`${ROOT}/one`).addDirectory(`${HOME}/.claude`);
    const readdir = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation(async (path) => {
      if (path === ROOT) throw new AwmError('AWM-PERM-001');
      return readdir(path);
    });
    vi.spyOn(fs, 'lstat').mockRejectedValue(new AwmError('AWM-PERM-001'));
    const found = await h.service.discover();
    expect(found.map((f) => f.displayPath)).toEqual(['~/.claude']);
    expect(found[0]?.looksLikeClaudeConfig).toBe(false);
    expect(h.logText()).toContain('source=accounts-root');
    expect(h.logText()).toContain('code=AWM-PERM-001');
  });

  it('survives a home folder that cannot be determined', async () => {
    const h = createAccountHarness({ hostEnv: { CLAUDE_CONFIG_DIR: '/srv/acct' } });
    memfsOf(h).addDirectory('/srv/acct');
    await h.setAccountsRoot('/srv/none');
    const unavailable = new AwmError('AWM-VAL-001', { details: { reason: 'home-unavailable' } });
    vi.spyOn(h.platform.paths, 'homeDir').mockImplementation(() => {
      throw unavailable;
    });
    vi.spyOn(h.platform, 'defaultClaudeConfigDir').mockImplementation(() => {
      throw unavailable;
    });
    const found = await h.service.discover();
    expect(found.map((f) => f.configDir)).toEqual([custom('/srv/acct')]);
    expect(h.logText()).toContain('source=default-account');
    expect(h.logText()).toContain('source=other-tool-profiles');
  });

  it('follows Windows rules: case-insensitive variable names, the .windows terminal key, backslashes', async () => {
    const home = 'C:\\Users\\Tester';
    const h = createAccountHarness({
      platform: 'win32',
      hostEnv: { Claude_Config_Dir: 'D:\\Accounts\\env' },
    });
    memfsOf(h)
      .addDirectory(`${home}\\.claude-clients\\work`)
      .addDirectory('D:\\Accounts\\env')
      .addDirectory('D:\\Accounts\\terminal')
      .addDirectory('D:\\Accounts\\panel');
    h.settingsPort.set(PANEL, {
      globalValue: [{ name: 'claude_config_dir', value: 'D:\\Accounts\\panel' }],
    });
    h.settingsPort.set('terminal.integrated.env.windows', {
      globalValue: { CLAUDE_CONFIG_DIR: 'D:\\Accounts\\terminal' },
    });
    h.settingsPort.set('terminal.integrated.env.linux', {
      globalValue: { CLAUDE_CONFIG_DIR: '/home/x' },
    });
    const found = await h.service.discover();
    expect(found.map((f) => [f.displayPath, f.sources[0]])).toEqual([
      ['~\\.claude-clients\\work', 'accounts-root'],
      ['D:\\Accounts\\panel', 'claude-panel-setting'],
      ['D:\\Accounts\\terminal', 'terminal-setting'],
      ['D:\\Accounts\\env', 'inherited-environment'],
    ]);
  });

  it('uses the macOS terminal key on macOS', async () => {
    const h = createAccountHarness({ platform: 'darwin' });
    memfsOf(h).addDirectory('/Users/Tester/mac');
    h.settingsPort.set('terminal.integrated.env.osx', {
      globalValue: { CLAUDE_CONFIG_DIR: '/Users/Tester/mac' },
    });
    expect((await h.service.discover()).map((f) => f.displayPath)).toEqual(['~/mac']);
  });
});
