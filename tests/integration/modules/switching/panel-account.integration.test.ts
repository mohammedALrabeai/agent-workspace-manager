/**
 * Panel account end to end with the REAL FileBackupService (manifests on disk in the temp data root),
 * the real RegistryAccountService and FileRegistryStore. VS Code settings are the shared FakeSettingsPort.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { BackupManifest } from '../../../../src/domain/transactions';
import { PANEL_BASELINE_KEY, PANEL_MARKER_KEY } from '../../../../src/modules/switching';
import { createRealEnvironment, type RealEnvironment } from './support/real-environment';

const PANEL_KEY = 'claudeCode.environmentVariables';
const FOO = { name: 'FOO', value: 'bar' };

let env: RealEnvironment;

beforeEach(async () => {
  env = await createRealEnvironment();
});

afterEach(async () => {
  await env.dispose();
});

function manifestsOnDisk(): BackupManifest[] {
  const root = path.join(env.dataRoot, 'backups');
  return readdirSync(root)
    .map(
      (id) =>
        JSON.parse(readFileSync(path.join(root, id, 'manifest.json'), 'utf8')) as BackupManifest,
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function customAccount(label: string): Promise<{ id: string; path: string }> {
  const record = await env.accounts.add({ label, rememberIdentity: false });
  if (record.configDir.kind !== 'custom') throw new Error('expected a managed folder');
  return { id: record.id, path: record.configDir.path };
}

describe('panel account with real backups', () => {
  it('records the baseline and every change on disk, and restores from them', async () => {
    const clientA = await customAccount('Client A');
    const clientB = await customAccount('Client B');
    env.settingsPort.set(PANEL_KEY, { globalValue: [FOO] });
    const panel = env.panelService();

    const first = await panel.apply(clientA.id);
    const second = await panel.apply(clientB.id);
    expect(env.settingsPort.inspect(PANEL_KEY).globalValue).toEqual([
      FOO,
      { name: 'CLAUDE_CONFIG_DIR', value: clientB.path },
    ]);

    const manifests = manifestsOnDisk();
    expect(manifests.map((manifest) => [manifest.operation, manifest.kind])).toEqual([
      ['settings.baseline', 'automatic'],
      ['settings.apply', 'automatic'],
      ['settings.apply', 'automatic'],
    ]);
    expect(manifests.map((manifest) => manifest.settings)).toEqual([
      [{ section: 'claudeCode', key: 'environmentVariables', scope: 'global', value: [FOO] }],
      [{ section: 'claudeCode', key: 'environmentVariables', scope: 'global', value: [FOO] }],
      [
        {
          section: 'claudeCode',
          key: 'environmentVariables',
          scope: 'global',
          value: [FOO, { name: 'CLAUDE_CONFIG_DIR', value: clientA.path }],
        },
      ],
    ]);
    expect(manifests[1]?.id).toBe(first.backupId);
    expect(manifests[2]?.id).toBe(second.backupId);
    expect(await env.backup.verify(second.backupId)).toMatchObject({ ok: true });

    await panel.restorePrevious();
    expect(env.settingsPort.inspect(PANEL_KEY).globalValue).toEqual([
      FOO,
      { name: 'CLAUDE_CONFIG_DIR', value: clientA.path },
    ]);
    expect(env.profileState.get(PANEL_MARKER_KEY)).toBeUndefined();
    await panel.restorePrevious();
    expect(env.settingsPort.inspect(PANEL_KEY).globalValue).toEqual([FOO]);
    expect(manifestsOnDisk().map((manifest) => manifest.operation)).toEqual([
      'settings.baseline',
      'settings.apply',
      'settings.apply',
      'settings.restore',
      'settings.restore',
    ]);
  });

  it('keeps the baseline through retention when its id is protected', async () => {
    const clientA = await customAccount('Client A');
    const panel = env.panelService();
    await panel.apply(clientA.id);
    for (let i = 0; i < 3; i++) {
      env.clock.advance(1000);
      await panel.apply(clientA.id);
    }
    await panel.restorePrevious();
    const removed = await env.backup.applyRetention({
      maxAutomaticBackups: 1,
      maxAgeDays: 0,
      protectedBackupIds: panel.protectedBackupIds(),
    });
    const baselineId = String(env.profileState.get(PANEL_BASELINE_KEY));
    expect(removed).not.toContain(baselineId);
    expect(manifestsOnDisk().map((manifest) => manifest.id)).toContain(baselineId);
    env.settingsPort.set(PANEL_KEY, {
      globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: clientA.path }],
    });
    await panel.restorePrevious();
    expect(env.settingsPort.inspect(PANEL_KEY).globalValue).toBeUndefined();
  });

  it('changes nothing when the backup cannot be written', async () => {
    const clientA = await customAccount('Client A');
    await env.fs.mkdirp(env.dataRoot);
    writeFileSync(path.join(env.dataRoot, 'backups'), 'not a folder');
    env.settingsPort.set(PANEL_KEY, { globalValue: [FOO] });
    const error: unknown = await env
      .panelService()
      .apply(clientA.id)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AwmError);
    expect((error as AwmError).code).toBe('AWM-BAK-001');
    expect(env.settingsPort.writes).toEqual([]);
    expect(env.settingsPort.inspect(PANEL_KEY).globalValue).toEqual([FOO]);
    expect(env.profileState.get(PANEL_MARKER_KEY)).toBeUndefined();
  });

  it('names the panel account in the window state after applying it', async () => {
    const clientA = await customAccount('Client A');
    const app = env.folder('client-app');
    await env.bindings.assign(app, clientA.id);
    env.workspace.change(app);
    const window = env.windowService();
    const before = await window.initialize();
    expect(before.conflicts).toEqual([{ kind: 'panel-mismatch' }]);
    await env.panelService().apply(clientA.id);
    const after = await window.refresh();
    expect(after.panel).toEqual({
      source: 'profile-setting',
      configDir: clientA.path,
      accountId: clientA.id,
      appliedByExtension: true,
    });
    expect(after.targets[1]).toEqual({ target: 'gui-profile', verification: 'unverifiable' });
    expect(after.conflicts).toEqual([]);
  });
});
