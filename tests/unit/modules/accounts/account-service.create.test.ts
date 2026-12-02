import { describe, expect, it, vi } from 'vitest';

import { AwmError, type ErrorCode } from '../../../../src/core/errors';
import type { FileStat } from '../../../../src/infrastructure/fs/types';
import {
  createAccountHarness,
  accountRecord,
  T0,
  type AccountHarness,
} from './support/account-harness';
import type { MemoryFileSystem } from './support/memory-file-system';

const ROOT = '/home/tester/.claude-clients';

async function rejection(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected an AwmError');
}

async function expectCode(promise: Promise<unknown>, code: ErrorCode): Promise<AwmError> {
  const error = await rejection(promise);
  expect(error.code).toBe(code);
  return error;
}

function memfsOf(h: AccountHarness): MemoryFileSystem {
  if (h.memfs === undefined) throw new Error('in-memory file system expected');
  return h.memfs;
}

const DIRECTORY: FileStat = {
  type: 'directory',
  sizeBytes: 0,
  mtimeMs: 0,
  birthtimeMs: 0,
  mode: 0o40700,
  dev: 1,
  ino: 9,
};

describe('RegistryAccountService.add', () => {
  it('creates an owner-only folder under the default accounts root and stores its realpath', async () => {
    const h = createAccountHarness();
    const fs = memfsOf(h);
    const record = await h.service.add({
      label: '  Client   A ',
      color: 'blue',
      rememberIdentity: true,
    });
    expect(record).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      label: 'Client A',
      color: 'blue',
      configDir: { kind: 'custom', path: `${ROOT}/client-a` },
      rememberIdentity: true,
      managedDirectory: true,
      createdAt: T0,
      updatedAt: T0,
    });
    expect(fs.modeOf(`${ROOT}/client-a`)).toBe(0o700);
    expect(fs.modeOf(ROOT)).toBe(0o700);
    expect(await fs.readdir(`${ROOT}/client-a`)).toEqual([]);
    expect((await h.registry.read()).accounts).toEqual([record]);
    expect(h.authStatus.calls).toEqual([]);
    expect(fs.forbiddenCalls).toEqual([]);
  });

  it('treats anything but an explicit true as no consent to remember identity values', async () => {
    const h = createAccountHarness();
    const input = { label: 'Client', rememberIdentity: 'yes' } as unknown as Parameters<
      typeof h.service.add
    >[0];
    expect((await h.service.add(input)).rememberIdentity).toBe(false);
  });

  it('enforces 0700 even when the process umask would weaken the mode, and keeps an existing root as it is', async () => {
    const h = createAccountHarness();
    const fs = memfsOf(h);
    fs.addDirectory(ROOT, 0o755);
    const mkdirp = fs.mkdirp.bind(fs);
    vi.spyOn(fs, 'mkdirp').mockImplementation((path, mode) =>
      mkdirp(path, (mode ?? 0o700) & 0o500),
    );
    const record = await h.service.add({ label: 'Client', rememberIdentity: false });
    expect(fs.modeOf(record.configDir.kind === 'custom' ? record.configDir.path : '')).toBe(0o700);
    expect(fs.modeOf(ROOT)).toBe(0o755);
  });

  it('uses the accounts.root setting and expands a leading "~"', async () => {
    const h = createAccountHarness();
    await h.setAccountsRoot('~/clients');
    const first = await h.service.add({ label: 'Alpha', rememberIdentity: false });
    expect(first.configDir).toEqual({ kind: 'custom', path: '/home/tester/clients/alpha' });
    await h.setAccountsRoot('/srv/accounts');
    const second = await h.service.add({ label: 'Beta', rememberIdentity: false });
    expect(second.configDir).toEqual({ kind: 'custom', path: '/srv/accounts/beta' });
  });

  it('refuses a relative accounts root and a root inside the extension data folder', async () => {
    const h = createAccountHarness();
    await h.setAccountsRoot('accounts');
    await expectCode(h.service.add({ label: 'A', rememberIdentity: false }), 'AWM-VAL-001');
    await h.setAccountsRoot('~/.agent-workspace-manager/accounts');
    const error = await expectCode(
      h.service.add({ label: 'A', rememberIdentity: false }),
      'AWM-CFG-002',
    );
    expect(error.details.reason).toBe('inside-data-root');
    expect(await memfsOf(h).exists('/home/tester/.agent-workspace-manager')).toBe(false);
    expect(h.registry.writes).toBe(0);
  });

  it('picks the next free name when a folder or file already uses the slug', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory(`${ROOT}/client-a`).addFile(`${ROOT}/client-a-2`);
    const record = await h.service.add({ label: 'Client A', rememberIdentity: false });
    expect(record.configDir).toEqual({ kind: 'custom', path: `${ROOT}/client-a-3` });
  });

  it('never reuses the folder of a registered account whose folder was deleted', async () => {
    const h = createAccountHarness({
      registry: {
        accounts: [
          accountRecord({
            id: '00000000-0000-4000-8000-0000000000aa',
            label: 'Old',
            configDir: { kind: 'custom', path: `${ROOT}/client-a` },
          }),
        ],
      },
    });
    const record = await h.service.add({ label: 'Client A', rememberIdentity: false });
    expect(record.configDir).toEqual({ kind: 'custom', path: `${ROOT}/client-a-2` });
  });

  it('skips a name that another process creates after the root was listed', async () => {
    const h = createAccountHarness();
    const fs = memfsOf(h);
    fs.addDirectory(`${ROOT}/client-a`);
    vi.spyOn(fs, 'readdir').mockResolvedValueOnce([]);
    const record = await h.service.add({ label: 'Client A', rememberIdentity: false });
    expect(record.configDir).toEqual({ kind: 'custom', path: `${ROOT}/client-a-2` });
  });

  it('skips a folder that is not empty right after creation (created concurrently by someone else)', async () => {
    const h = createAccountHarness();
    const fs = memfsOf(h);
    const mkdirp = fs.mkdirp.bind(fs);
    vi.spyOn(fs, 'mkdirp').mockImplementation(async (path, mode) => {
      await mkdirp(path, mode);
      if (path.endsWith('client-a')) fs.addFile(`${path}/.claude.json`, '{}');
    });
    const record = await h.service.add({ label: 'Client A', rememberIdentity: false });
    expect(record.configDir).toEqual({ kind: 'custom', path: `${ROOT}/client-a-2` });
    expect(fs.contentOf(`${ROOT}/client-a/.claude.json`)).toBe('{}');
  });

  it('gives up with AWM-FS-010 when every candidate name keeps being taken', async () => {
    const h = createAccountHarness();
    vi.spyOn(memfsOf(h), 'lstat').mockResolvedValue(DIRECTORY);
    const error = await expectCode(
      h.service.add({ label: 'Busy', rememberIdentity: false }),
      'AWM-FS-010',
    );
    expect(error.details.reason).toBe('no-free-folder-name');
    expect(h.registry.writes).toBe(0);
  });

  it('uses "account" for labels without ASCII letters and validates labels and colors', async () => {
    const h = createAccountHarness();
    const arabic = await h.service.add({
      label: '\u062d\u0633\u0627\u0628 \u0627\u0644\u0639\u0645\u0644',
      rememberIdentity: false,
    });
    expect(arabic.configDir).toEqual({ kind: 'custom', path: `${ROOT}/account` });
    expect(arabic.label).toBe('\u062d\u0633\u0627\u0628 \u0627\u0644\u0639\u0645\u0644');
    await expectCode(h.service.add({ label: '   ', rememberIdentity: false }), 'AWM-VAL-001');
    const color = await expectCode(
      h.service.add({ label: 'X', color: 'chartreuse' as never, rememberIdentity: false }),
      'AWM-VAL-001',
    );
    expect(color.details).toEqual({ field: 'color', reason: 'unknown-color' });
  });

  it('refuses a folder that another window registered meanwhile (AWM-CFG-005)', async () => {
    const existing = accountRecord({
      id: '00000000-0000-4000-8000-0000000000bb',
      label: 'Registered elsewhere',
      configDir: { kind: 'custom', path: `${ROOT}/client-a` },
    });
    const h = createAccountHarness({ registry: { accounts: [existing] } });
    const stale = { ...(await h.registry.read()), accounts: [] };
    vi.spyOn(h.registry, 'read').mockResolvedValueOnce(stale);
    const error = await expectCode(
      h.service.add({ label: 'Client A', rememberIdentity: false }),
      'AWM-CFG-005',
    );
    expect(error.params).toEqual({ label: 'Registered elsewhere' });
    expect((await h.registry.read()).accounts).toEqual([existing]);
  });

  it('creates accounts one at a time, so parallel requests never share a folder', async () => {
    const h = createAccountHarness();
    const [a, b] = await Promise.all([
      h.service.add({ label: 'Client A', rememberIdentity: false }),
      h.service.add({ label: 'Client A', rememberIdentity: false }),
    ]);
    expect([a.configDir, b.configDir]).toEqual([
      { kind: 'custom', path: `${ROOT}/client-a` },
      { kind: 'custom', path: `${ROOT}/client-a-2` },
    ]);
  });

  it('keeps serving requests after a failed one', async () => {
    const h = createAccountHarness();
    const failed = h.service.add({ label: '', rememberIdentity: false });
    const next = h.service.add({ label: 'After', rememberIdentity: false });
    await expectCode(failed, 'AWM-VAL-001');
    expect((await next).label).toBe('After');
  });

  it('stores the physical folder when the accounts root is a link', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory('/data/accounts').addSymlink(ROOT, '/data/accounts');
    const record = await h.service.add({ label: 'Linked', rememberIdentity: false });
    expect(record.configDir).toEqual({ kind: 'custom', path: '/data/accounts/linked' });
  });

  it('follows Windows path rules', async () => {
    const h = createAccountHarness({ platform: 'win32' });
    const record = await h.service.add({ label: 'Client A', rememberIdentity: false });
    expect(record.configDir).toEqual({
      kind: 'custom',
      path: 'C:\\Users\\Tester\\.claude-clients\\client-a',
    });
  });

  it('never names a folder after a Windows device (CON, NUL, COM1, ...)', async () => {
    const windows = createAccountHarness({ platform: 'win32' });
    const names: string[] = [];
    for (const label of ['CON', 'nul', 'Com1', 'LPT9', 'aux']) {
      const record = await windows.service.add({ label, rememberIdentity: false });
      names.push(
        record.configDir.kind === 'custom'
          ? windows.platform.paths.toDisplayPath(record.configDir.path)
          : '',
      );
    }
    expect(names).toEqual([
      '~\\.claude-clients\\con-2',
      '~\\.claude-clients\\nul-2',
      '~\\.claude-clients\\com1-2',
      '~\\.claude-clients\\lpt9-2',
      '~\\.claude-clients\\aux-2',
    ]);
    const linux = createAccountHarness();
    expect((await linux.service.add({ label: 'CON', rememberIdentity: false })).configDir).toEqual({
      kind: 'custom',
      path: `${ROOT}/con`,
    });
  });
});

describe('RegistryAccountService.import', () => {
  it('registers the default account once (CLAUDE_CONFIG_DIR unset) without running the CLI', async () => {
    const h = createAccountHarness();
    const record = await h.service.import({
      label: 'Personal',
      configDir: { kind: 'default' },
      rememberIdentity: false,
    });
    expect(record).toMatchObject({
      configDir: { kind: 'default' },
      managedDirectory: false,
      label: 'Personal',
    });
    const error = await expectCode(
      h.service.import({ label: 'Again', configDir: { kind: 'default' }, rememberIdentity: false }),
      'AWM-CFG-005',
    );
    expect(error.params).toEqual({ label: 'Personal' });
    expect(error.details.reason).toBe('default-account');
    expect(h.authStatus.calls).toEqual([]);
  });

  it('keeps the exact spelling of an existing folder (trailing slash, NFC) and never moves it', async () => {
    const h = createAccountHarness();
    const nfc = '/home/tester/\u0645\u0634\u0627\u0631\u064a\u0639-\u0623\u062d\u0645\u062f';
    memfsOf(h).addDirectory('/home/tester/work').addDirectory(nfc);
    const slash = await h.service.import({
      label: 'Work',
      configDir: { kind: 'custom', path: '/home/tester/work/' },
      color: 'green',
      rememberIdentity: true,
    });
    expect(slash).toMatchObject({
      configDir: { kind: 'custom', path: '/home/tester/work/' },
      managedDirectory: false,
      color: 'green',
      rememberIdentity: true,
    });
    const arabic = await h.service.import({
      label: 'Arabic',
      configDir: { kind: 'custom', path: nfc.normalize('NFD') },
      rememberIdentity: false,
    });
    expect(arabic.configDir).toEqual({ kind: 'custom', path: nfc });
    expect(memfsOf(h).forbiddenCalls).toEqual([]);
  });

  it('accepts a linked folder as spelled and detects the same folder through another spelling', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory('/data/real').addSymlink('/home/tester/link', '/data/real');
    const linked = await h.service.import({
      label: 'Linked',
      configDir: { kind: 'custom', path: '/home/tester/link' },
      rememberIdentity: false,
    });
    expect(linked.configDir).toEqual({ kind: 'custom', path: '/home/tester/link' });
    for (const path of ['/data/real', '/data/real/', '/data/../data/real']) {
      const error = await expectCode(
        h.service.import({
          label: 'Same',
          configDir: { kind: 'custom', path },
          rememberIdentity: false,
        }),
        'AWM-CFG-005',
      );
      expect(error.details.reason).toBe('same-folder');
    }
  });

  it('requires an existing folder (AWM-CFG-001) and reports unreadable ones', async () => {
    const h = createAccountHarness();
    const fs = memfsOf(h);
    fs.addFile('/home/tester/file.txt');
    const missing = await expectCode(
      h.service.import({
        label: 'M',
        configDir: { kind: 'custom', path: '/home/tester/gone' },
        rememberIdentity: false,
      }),
      'AWM-CFG-001',
    );
    expect(missing.details.reason).toBe('missing');
    const file = await expectCode(
      h.service.import({
        label: 'F',
        configDir: { kind: 'custom', path: '/home/tester/file.txt' },
        rememberIdentity: false,
      }),
      'AWM-CFG-001',
    );
    expect(file.details.reason).toBe('not-directory');
    vi.spyOn(fs, 'stat').mockRejectedValueOnce(new AwmError('AWM-PERM-001'));
    await expectCode(
      h.service.import({
        label: 'P',
        configDir: { kind: 'custom', path: '/home/tester/locked' },
        rememberIdentity: false,
      }),
      'AWM-PERM-001',
    );
    expect(h.registry.writes).toBe(0);
  });

  it('rejects relative, "~" and empty values (Claude Code would resolve them against its cwd)', async () => {
    const h = createAccountHarness();
    for (const path of ['relative/dir', '~/work', '', 'C:\\Users\\Tester']) {
      await expectCode(
        h.service.import({
          label: 'X',
          configDir: { kind: 'custom', path },
          rememberIdentity: false,
        }),
        'AWM-VAL-001',
      );
    }
  });

  it('refuses the home folder, its ancestors, a volume root and the extension data folder', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory('/home/tester/.agent-workspace-manager/probe');
    const cases: Array<[string, string]> = [
      ['/home/tester', 'home-folder'],
      ['/home/tester/', 'home-folder'],
      ['/home', 'home-folder'],
      ['/', 'volume-root'],
      ['/home/tester/.agent-workspace-manager', 'inside-data-root'],
      ['/home/tester/.agent-workspace-manager/probe', 'inside-data-root'],
    ];
    for (const [path, reason] of cases) {
      const error = await expectCode(
        h.service.import({
          label: 'X',
          configDir: { kind: 'custom', path },
          rememberIdentity: false,
        }),
        'AWM-CFG-002',
      );
      expect(error.details.reason).toBe(reason);
    }
  });

  it('compares folders by their spelling when they cannot be resolved', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory('/srv/work');
    vi.spyOn(h.platform.paths, 'canonicalize').mockRejectedValue(new AwmError('AWM-PERM-001'));
    await h.service.import({
      label: 'Work',
      configDir: { kind: 'custom', path: '/srv/work' },
      rememberIdentity: false,
    });
    await expectCode(
      h.service.import({
        label: 'Again',
        configDir: { kind: 'custom', path: '/srv/./work/' },
        rememberIdentity: false,
      }),
      'AWM-CFG-005',
    );
    expect(h.logText()).toContain('A folder could not be resolved; it is compared by its spelling');
  });

  it('still imports when the home folder cannot be determined (nothing to compare against)', async () => {
    const h = createAccountHarness();
    memfsOf(h).addDirectory('/srv/work');
    vi.spyOn(h.platform.paths, 'homeDir').mockImplementation(() => {
      throw new AwmError('AWM-VAL-001', { details: { reason: 'home-unavailable' } });
    });
    const record = await h.service.import({
      label: 'Work',
      configDir: { kind: 'custom', path: '/srv/work' },
      rememberIdentity: false,
    });
    expect(record.configDir).toEqual({ kind: 'custom', path: '/srv/work' });
  });

  it('compares folders case-insensitively on macOS', async () => {
    const h = createAccountHarness({ platform: 'darwin' });
    memfsOf(h).addDirectory('/Users/Tester/Work');
    await h.service.import({
      label: 'Work',
      configDir: { kind: 'custom', path: '/Users/Tester/Work' },
      rememberIdentity: false,
    });
    await expectCode(
      h.service.import({
        label: 'Again',
        configDir: { kind: 'custom', path: '/users/tester/work' },
        rememberIdentity: false,
      }),
      'AWM-CFG-005',
    );
  });

  it('follows Windows rules: drive letters, separators and case', async () => {
    const h = createAccountHarness({ platform: 'win32' });
    memfsOf(h).addDirectory('C:\\Users\\Tester\\Work');
    const record = await h.service.import({
      label: 'Work',
      configDir: { kind: 'custom', path: 'C:/Users/Tester/Work' },
      rememberIdentity: false,
    });
    expect(record.configDir).toEqual({ kind: 'custom', path: 'C:/Users/Tester/Work' });
    await expectCode(
      h.service.import({
        label: 'Again',
        configDir: { kind: 'custom', path: 'c:\\users\\tester\\work' },
        rememberIdentity: false,
      }),
      'AWM-CFG-005',
    );
    await expectCode(
      h.service.import({
        label: 'Home',
        configDir: { kind: 'custom', path: 'C:\\Users\\Tester' },
        rememberIdentity: false,
      }),
      'AWM-CFG-002',
    );
    await expectCode(
      h.service.import({
        label: 'Posix',
        configDir: { kind: 'custom', path: '/home/tester' },
        rememberIdentity: false,
      }),
      'AWM-VAL-001',
    );
  });
});
