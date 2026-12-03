/**
 * RegistryHistoryPolicyService wired with the real components on the real file system: FileRegistryStore
 * (registry file + lock in a temporary data root, one store per simulated VS Code window),
 * RegistryAccountService (managed account folders below a temporary home) and ClaudeLayoutService reading
 * settings.json variants. Everything lives in a fresh directory under os.tmpdir() that is removed
 * afterwards; the default account resolves to <temporary home>/.claude, never the real one, and the Claude
 * CLI is never run.
 */
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ClaudeLayoutService } from '../../../../src/adapters/claude/storage';
import { createPlatformAdapter, type PlatformAdapter } from '../../../../src/adapters/platforms';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import type { AccountRecord } from '../../../../src/domain/account';
import type { RegistryDocument } from '../../../../src/domain/registry';
import { NodeFileLock, NodeFileSystem } from '../../../../src/infrastructure/fs';
import { FileRegistryStore, REGISTRY_FILE_NAME } from '../../../../src/infrastructure/storage';
import { RegistryAccountService } from '../../../../src/modules/accounts';
import {
  GLOBAL_SHARING_SETTING,
  RegistryHistoryPolicyService,
  type RetentionInfo,
  type WorkspaceRef,
} from '../../../../src/modules/history';
import { ConfigurationExtensionSettings } from '../../../../src/modules/settings/extension-settings';
import {
  FakeClaudeRuntime,
  FakeSettingsPort,
  ScriptedAuthStatusRunner,
  createTempDir,
  fixedClock,
  sequentialIds,
  type TempDir,
} from '../../../support/fakes';

const T0 = '2026-12-02T12:00:00.000Z';
/** Never registered. */
const UNKNOWN_ACCOUNT = '00000000-0000-4000-8000-0000000000ff';

type ExpectedRetention = Omit<RetentionInfo, 'accountId'>;

const DEFAULT_ASSUMED: ExpectedRetention = { assumedDefault: true, warning: 'short' };

/** settings.json contents of one account folder each (undefined: the file does not exist). */
const SETTINGS_VARIANTS: ReadonlyArray<{
  readonly label: string;
  readonly settings: string | undefined;
  readonly expected: ExpectedRetention;
}> = [
  {
    label: 'Valid',
    settings: '{"cleanupPeriodDays": 120}',
    expected: { cleanupPeriodDays: 120, assumedDefault: false },
  },
  {
    label: 'Short',
    settings: '{\n  "cleanupPeriodDays": 14\n}\n',
    expected: { cleanupPeriodDays: 14, assumedDefault: false, warning: 'short' },
  },
  {
    label: 'Other keys',
    settings: JSON.stringify(
      {
        model: 'sonnet',
        permissions: { allow: ['Bash(npm test)'] },
        cleanupPeriodDays: 365,
        includeCoAuthoredBy: false,
      },
      null,
      2,
    ),
    expected: { cleanupPeriodDays: 365, assumedDefault: false },
  },
  {
    label: 'Byte order mark',
    settings: '﻿{"cleanupPeriodDays": 95}',
    expected: { cleanupPeriodDays: 95, assumedDefault: false },
  },
  { label: 'Invalid JSON', settings: '{"cleanupPeriodDays": 120,', expected: DEFAULT_ASSUMED },
  { label: 'Fraction', settings: '{"cleanupPeriodDays": 45.5}', expected: DEFAULT_ASSUMED },
  { label: 'Text value', settings: '{"cleanupPeriodDays": "120"}', expected: DEFAULT_ASSUMED },
  { label: 'Zero', settings: '{"cleanupPeriodDays": 0}', expected: DEFAULT_ASSUMED },
  {
    label: 'Other keys only',
    settings: '{"model": "sonnet", "theme": "dark"}',
    expected: DEFAULT_ASSUMED,
  },
  { label: 'Not an object', settings: '[{"cleanupPeriodDays": 120}]', expected: DEFAULT_ASSUMED },
  { label: 'No settings file', settings: undefined, expected: DEFAULT_ASSUMED },
];

let tmp: TempDir;
let home: string;
let platform: PlatformAdapter;
const windows: TestWindow[] = [];

interface TestWindow {
  readonly registry: FileRegistryStore;
  readonly settingsPort: FakeSettingsPort;
  readonly accounts: RegistryAccountService;
  readonly service: RegistryHistoryPolicyService;
  readonly sink: MemoryLogSink;
  /** onDidChange events of the history service. */
  readonly events: { count: number };
  dispose(): void;
}

/** One VS Code window: its own registry store, settings and services over the shared data root. */
function openWindow(idStart: number): TestWindow {
  const fs = new NodeFileSystem();
  const clock = fixedClock(T0);
  const sink = new MemoryLogSink(2000);
  const logger = createLogger(sink, { homeDir: home });
  const registry = new FileRegistryStore({
    fs,
    lock: new NodeFileLock(),
    clock,
    dataRoot: platform.dataRoot(),
    logger,
    // Change detection is driven explicitly through checkForChanges().
    pollIntervalMs: 600_000,
  });
  const settingsPort = new FakeSettingsPort();
  const settings = new ConfigurationExtensionSettings(settingsPort);
  const accounts = new RegistryAccountService({
    registry,
    fs,
    platform,
    settings,
    settingsPort,
    runtime: new FakeClaudeRuntime(),
    authStatus: new ScriptedAuthStatusRunner(),
    hostEnv: {},
    neutralCwd: path.join(platform.dataRoot(), 'probe'),
    clock,
    ids: sequentialIds(idStart),
    logger,
  });
  const service = new RegistryHistoryPolicyService({
    registry,
    accounts,
    layout: new ClaudeLayoutService({ fs, platform, logger }),
    settings,
    clock,
    ids: sequentialIds(idStart + 500),
    logger,
  });
  const events = { count: 0 };
  service.onDidChange(() => {
    events.count += 1;
  });
  const window: TestWindow = {
    registry,
    settingsPort,
    accounts,
    service,
    sink,
    events,
    dispose: () => {
      service.dispose();
      accounts.dispose();
      settings.dispose();
      registry.dispose();
    },
  };
  windows.push(window);
  return window;
}

beforeEach(async () => {
  tmp = await createTempDir('awm-history-it-');
  home = path.join(tmp.path, 'home');
  await mkdir(home);
  platform = createPlatformAdapter({ homeDir: home, env: {} });
  // Guard: every folder this test reads or writes, the default account's included, is inside tmp.
  for (const folder of [platform.defaultClaudeConfigDir(), platform.dataRoot()]) {
    expect(path.relative(tmp.path, folder).startsWith('..')).toBe(false);
  }
});

afterEach(async () => {
  for (const window of windows.splice(0)) window.dispose();
  await tmp.cleanup();
});

function folderOf(record: AccountRecord): string {
  if (record.configDir.kind !== 'custom') throw new Error('expected a custom account folder');
  return record.configDir.path;
}

async function makeWorkspace(name: string): Promise<WorkspaceRef> {
  const folder = path.join(tmp.path, 'work', name);
  await mkdir(folder, { recursive: true });
  const canonical = (await realpath(folder)).normalize('NFC');
  return { key: `folder:${canonical}`, path: canonical };
}

async function registryFile(): Promise<RegistryDocument> {
  const text = await readFile(path.join(platform.dataRoot(), REGISTRY_FILE_NAME), 'utf8');
  return JSON.parse(text) as RegistryDocument;
}

/** Every directory and file below `root` with the file contents (to prove nothing was written). */
async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const key = path.relative(root, full);
      if (entry.isDirectory()) {
        result[key] = '<dir>';
        await walk(full);
      } else {
        result[key] = await readFile(full, 'utf8');
      }
    }
  };
  await walk(root);
  return result;
}

function logText(window: TestWindow): string {
  return window.sink.lines.map((entry) => `${entry.level} ${entry.line}`).join('\n');
}

describe('retention on real account folders', () => {
  it('reads only cleanupPeriodDays from settings.json variants, without writing anything', async () => {
    const window = openWindow(1);
    const ids: string[] = [];
    for (const variant of SETTINGS_VARIANTS) {
      const record = await window.accounts.add({ label: variant.label, rememberIdentity: false });
      if (variant.settings !== undefined) {
        await writeFile(path.join(folderOf(record), 'settings.json'), variant.settings);
      }
      ids.push(record.id);
    }
    const personal = await window.accounts.import({
      label: 'Personal',
      configDir: { kind: 'default' },
      rememberIdentity: false,
    });
    await mkdir(platform.defaultClaudeConfigDir());
    await writeFile(
      path.join(platform.defaultClaudeConfigDir(), 'settings.json'),
      '{"cleanupPeriodDays": 200, "model": "opus"}',
    );
    const before = await snapshot(tmp.path);

    const infos = await window.service.retention([...ids, personal.id, UNKNOWN_ACCOUNT]);

    expect(infos).toEqual([
      ...SETTINGS_VARIANTS.map((variant, index) => ({
        accountId: ids[index],
        ...variant.expected,
      })),
      { accountId: personal.id, cleanupPeriodDays: 200, assumedDefault: false },
      { accountId: UNKNOWN_ACCOUNT, assumedDefault: true, warning: 'unreadable' },
    ]);
    expect(await snapshot(tmp.path)).toEqual(before);
    const log = logText(window);
    expect(log).toContain(`accountId=${UNKNOWN_ACCOUNT}, code=AWM-CFG-006`);
    expect(log).not.toContain('sonnet');
    expect(log).not.toContain('npm test');
    expect(log).not.toContain(tmp.path);
  });
});

describe('share grants in the registry file', () => {
  it('stores per-project grants the registry accepts, shares them with other windows and keeps them when an account is removed', async () => {
    const one = openWindow(1);
    const a = await one.accounts.add({ label: 'Client A', rememberIdentity: false });
    const b = await one.accounts.add({ label: 'Client B', rememberIdentity: false });
    const c = await one.accounts.add({ label: 'Client C', rememberIdentity: false });
    const billing = await makeWorkspace('billing');
    const website = await makeWorkspace('website');
    expect(await one.service.policyFor(billing)).toEqual({ mode: 'isolated' });
    one.events.count = 0;

    const grant = await one.service.enableProjectSharing(billing, [a.id, b.id, c.id]);
    expect((await registryFile()).shareGrants).toEqual([grant]);
    expect(one.events.count).toBe(1);

    const two = openWindow(101);
    expect(await two.service.policyFor(billing)).toEqual({ mode: 'per-project', grant });
    expect(await two.service.policyFor(website)).toEqual({ mode: 'isolated' });
    expect(await two.service.visibleAccounts(billing, b.id)).toEqual([b.id, a.id, c.id]);

    // Removing an account keeps the grant as stored; both windows leave the account out.
    await one.accounts.remove(c.id);
    expect((await registryFile()).shareGrants).toEqual([grant]);
    expect(one.events.count).toBe(2);
    expect(await one.service.visibleAccounts(billing, a.id)).toEqual([a.id, b.id]);
    await two.registry.checkForChanges();
    expect(two.events.count).toBe(1);
    expect(await two.service.isCrossAccountAllowed(billing, a.id, c.id)).toBe(false);
    expect(await two.service.isCrossAccountAllowed(billing, b.id, a.id)).toBe(true);
    expect(await two.service.isCrossAccountAllowed(website, b.id, a.id)).toBe(false);

    // Another window stops sharing; this window follows at its next change check.
    await two.service.disableProjectSharing(billing);
    expect((await registryFile()).shareGrants).toEqual([]);
    await one.registry.checkForChanges();
    expect(one.events.count).toBe(3);
    expect(await one.service.policyFor(billing)).toEqual({ mode: 'isolated' });
    expect(await one.service.visibleAccounts(billing, a.id)).toEqual([a.id]);
  });

  it('writes a global grant only while the User setting allows it, without workspace fields', async () => {
    const window = openWindow(1);
    const a = await window.accounts.add({ label: 'Client A', rememberIdentity: false });
    const b = await window.accounts.add({ label: 'Client B', rememberIdentity: false });
    const workspace = await makeWorkspace('anything');

    await expect(window.service.enableGlobalSharing([a.id, b.id])).rejects.toMatchObject({
      code: 'AWM-CMP-006',
      details: { reason: 'global-sharing-disabled' },
    });
    expect((await registryFile()).shareGrants).toEqual([]);

    await window.settingsPort.update(GLOBAL_SHARING_SETTING, true, 'global');
    const grant = await window.service.enableGlobalSharing([b.id, a.id]);
    const stored = (await registryFile()).shareGrants;
    expect(stored).toEqual([grant]);
    expect(stored[0]).not.toHaveProperty('workspaceKey');
    expect(stored[0]).not.toHaveProperty('workspacePath');
    expect(await window.service.visibleAccounts(workspace, a.id)).toEqual([a.id, b.id]);

    await window.settingsPort.update(GLOBAL_SHARING_SETTING, false, 'global');
    expect(await window.service.policyFor(workspace)).toEqual({ mode: 'isolated' });
    await window.service.disableGlobalSharing();
    expect((await registryFile()).shareGrants).toEqual([]);
  });
});
