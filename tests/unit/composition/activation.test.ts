/**
 * activate() / deactivate() of src/extension.ts in the vscode fake. HOME and USERPROFILE point at a folder
 * under os.tmpdir() (checked before every test), CLAUDE_CONFIG_DIR and the agent-session markers are
 * removed, and NodeProcessRunner.run is replaced: nothing outside the temp folder is touched and no
 * process is ever started.
 */
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import type * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { AwmError } from '../../../src/core/errors';
import {
  activate,
  deactivate,
  TEST_MODE_VARIABLE,
  WALKTHROUGH_SHOWN_KEY,
} from '../../../src/extension';
import { NodeProcessRunner } from '../../../src/infrastructure/process';
import { FileBackupService } from '../../../src/modules/backup';
import { JournalTransactionManager } from '../../../src/modules/recovery';
import { DefaultWindowAccountService } from '../../../src/modules/switching';
import { COMMANDS, VIEWS, WALKTHROUGH } from '../../../src/shared/ids';
import { createTempDir, type TempDir } from '../../support/fakes';
import { createFakeExtensionContext, ExtensionMode, fake, UIKind } from '../../support/vscode-fake';

type FakeContext = ReturnType<typeof createFakeExtensionContext>;
type MessageLevel = 'info' | 'warning' | 'error';

const OPEN_WALKTHROUGH = 'workbench.action.openWalkthrough';
/** No such process exists (above every platform's pid range, below the 32-bit limit). */
const DEAD_PID = 2_147_483_646;
const JOURNAL_ID = '00000000-0000-4000-8000-00000000c001';
const BACKUP_ID = '00000000-0000-4000-8000-00000000b001';

let tmp: TempDir;
let home: string;
let dataRoot: string;
let processes: MockInstance<NodeProcessRunner['run']>;

beforeEach(async () => {
  fake.reset();
  tmp = await createTempDir('awm-activation-');
  home = join(await realpath(tmp.path), 'home');
  dataRoot = join(home, '.agent-workspace-manager');
  await mkdir(home);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  for (const name of ['CLAUDE_CONFIG_DIR', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv(TEST_MODE_VARIABLE, '1');
  // The code under test must only ever see the temporary home folder.
  expect(os.homedir()).toBe(home);
  processes = vi
    .spyOn(NodeProcessRunner.prototype, 'run')
    .mockRejectedValue(new Error('unit tests start no process'));
});

afterEach(async () => {
  await deactivate();
  vi.unstubAllEnvs();
  await tmp.cleanup();
});

function newContext(): FakeContext {
  return createFakeExtensionContext(join(home, '..', 'storage'));
}

function run(context: FakeContext) {
  return activate(context as unknown as vscode.ExtensionContext);
}

function messages(level: MessageLevel) {
  return fake.state.messages.filter((entry) => entry.level === level);
}

function executed(command: string) {
  return fake.state.executedCommands.filter((entry) => entry.command === command);
}

describe('activate', () => {
  it('returns the test API only when AWM_TEST_MODE is 1', async () => {
    const api = await run(newContext());
    expect(api?.services.dataRoot).toBe(dataRoot);
    expect(api?.views).toBeDefined();
    await deactivate();

    vi.stubEnv(TEST_MODE_VARIABLE, 'true');
    expect(await run(newContext())).toBeUndefined();
    await deactivate();

    vi.stubEnv(TEST_MODE_VARIABLE, undefined);
    expect(await run(newContext())).toBeUndefined();
  });

  it('never returns the test API outside the VS Code test harness, whatever the environment says', async () => {
    for (const mode of [ExtensionMode.Production, ExtensionMode.Development]) {
      const context = createFakeExtensionContext(join(home, '..', 'storage'), mode);
      expect(await run(context)).toBeUndefined();
      await deactivate();
    }
  });

  it('registers the views, commands and status bar and starts no process', async () => {
    const api = await run(newContext());
    expect(api).toBeDefined();
    for (const id of Object.values(COMMANDS)) expect(fake.state.commands.has(id), id).toBe(true);
    for (const id of Object.values(VIEWS)) expect(fake.state.treeProviders.has(id), id).toBe(true);
    expect(fake.state.statusBarItems).toHaveLength(1);
    expect(fake.state.outputChannels.map((channel) => channel.name)).toEqual([
      'Agent Workspace Manager',
    ]);
    // A fresh profile has nothing to report.
    expect(fake.state.messages).toEqual([]);
    expect(processes).not.toHaveBeenCalled();
    expect((await stat(dataRoot)).isDirectory()).toBe(true);
  });

  it('opens the getting-started walkthrough once per profile', async () => {
    const context = newContext();
    await run(context);
    expect(executed(OPEN_WALKTHROUGH)).toEqual([
      { command: OPEN_WALKTHROUGH, args: [WALKTHROUGH, false] },
    ]);
    expect(context.globalState.get(WALKTHROUGH_SHOWN_KEY)).toBe(true);

    await run(context);
    expect(executed(OPEN_WALKTHROUGH)).toHaveLength(1);
    // The second activation closed the first one.
    expect(fake.state.outputChannels.map((channel) => channel.disposed)).toEqual([true, false]);
  });

  it('survives a failing window initialization and goes on with start-up', async () => {
    const initialize = vi
      .spyOn(DefaultWindowAccountService.prototype, 'initialize')
      .mockRejectedValue(new AwmError('AWM-INT-001', { details: { reason: 'test-failure' } }));
    const context = newContext();
    const api = await run(context);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(api).toBeDefined();
    expect(messages('error')).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('(AWM-INT-001)') as unknown,
        items: ['Show Details'],
      }),
    ]);
    expect(
      fake.state.outputLines.some(
        (line) => line.startsWith('error') && line.includes('AWM-INT-001'),
      ),
    ).toBe(true);
    expect(context.globalState.get(WALKTHROUGH_SHOWN_KEY)).toBe(true);
    expect(fake.state.commands.has(COMMANDS.switchAccount)).toBe(true);
  });

  it('offers to recover an interrupted operation and never rolls it back by itself', async () => {
    const created = join(home, 'created-by-the-operation');
    await mkdir(created);
    const journalFile = join(dataRoot, 'journals', `${JOURNAL_ID}.json`);
    const journal = JSON.stringify({
      schemaVersion: 1,
      id: JOURNAL_ID,
      operation: 'session.import',
      status: 'running',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:01.000Z',
      backupId: BACKUP_ID,
      ownerPid: DEAD_PID,
      steps: [
        {
          index: 0,
          action: 'fs.mkdir',
          description: 'Create a folder',
          params: { path: created },
          status: 'done',
        },
      ],
    });
    await mkdir(join(dataRoot, 'journals'), { recursive: true });
    await writeFile(journalFile, journal);
    const rollback = vi.spyOn(JournalTransactionManager.prototype, 'rollback');
    const retention = vi.spyOn(FileBackupService.prototype, 'applyRetention');
    // The user clicks the notification's action, then dismisses the list of operations.
    fake.queueAnswers('Recover Operations');

    await run(newContext());
    expect(messages('warning')).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('(AWM-TX-001)') as unknown,
        items: ['Recover Operations'],
      }),
    );
    await vi.waitFor(() => expect(executed(COMMANDS.recoveryRecover)).toHaveLength(1));
    await vi.waitFor(() => expect(retention).toHaveBeenCalledTimes(1));
    expect(retention.mock.calls[0]?.[0]).toEqual({
      maxAutomaticBackups: 20,
      maxAgeDays: 30,
      protectedBackupIds: [BACKUP_ID],
    });
    expect(rollback).not.toHaveBeenCalled();
    expect(await readFile(journalFile, 'utf8')).toBe(journal);
    expect((await stat(created)).isDirectory()).toBe(true);
  });

  it('reports a registry that could not be loaded, with Restore Backup and Show Logs', async () => {
    await mkdir(dataRoot, { recursive: true });
    await writeFile(join(dataRoot, 'registry.json'), '{ "schemaVersion": 1, broken');
    fake.queueAnswers('Show Logs');

    await run(newContext());
    expect(messages('warning')).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('(AWM-CFG-004)') as unknown,
        items: ['Restore Backup', 'Show Logs'],
      }),
    );
    await vi.waitFor(() => expect(fake.state.outputChannels[0]?.shown).toEqual([undefined]));
    // The damaged file was kept aside, never overwritten.
    expect((await readdir(dataRoot)).some((name) => name.startsWith('registry.corrupt-'))).toBe(
      true,
    );
  });

  it('offers no backup restore for a registry written by a newer version, and leaves the file alone', async () => {
    await mkdir(dataRoot, { recursive: true });
    const newer = JSON.stringify({ schemaVersion: 2, revision: 4, future: true });
    await writeFile(join(dataRoot, 'registry.json'), newer);

    await run(newContext());
    expect(messages('warning')).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('(AWM-CFG-004)') as unknown,
        items: ['Show Logs'],
      }),
    );
    expect(await readFile(join(dataRoot, 'registry.json'), 'utf8')).toBe(newer);
    expect((await readdir(dataRoot)).some((name) => name.startsWith('registry.corrupt-'))).toBe(
      false,
    );
  });

  it('only logs a failing backup retention', async () => {
    vi.spyOn(FileBackupService.prototype, 'applyRetention').mockRejectedValue(
      new AwmError('AWM-FS-002', { details: { reason: 'test-failure' } }),
    );
    expect(await run(newContext())).toBeDefined();
    await vi.waitFor(() =>
      expect(fake.state.outputLines.some((line) => line.includes('Backup retention failed'))).toBe(
        true,
      ),
    );
    expect(fake.state.messages).toEqual([]);
  });

  it('runs a remote window in limited mode: views and commands, no window account', async () => {
    fake.state.remoteName = 'ssh-remote';
    const initialize = vi.spyOn(DefaultWindowAccountService.prototype, 'initialize');
    const context = newContext();
    expect(await run(context)).toBeDefined();
    expect(initialize).not.toHaveBeenCalled();
    expect(fake.state.commands.has(COMMANDS.switchAccount)).toBe(true);
    expect(messages('info')).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('Remote windows (ssh-remote)') as unknown,
      }),
    ]);
    expect(context.globalState.get(WALKTHROUGH_SHOWN_KEY)).toBeUndefined();
    expect(processes).not.toHaveBeenCalled();
  });

  it('runs VS Code for the Web in limited mode', async () => {
    fake.state.uiKind = UIKind.Web;
    const initialize = vi.spyOn(DefaultWindowAccountService.prototype, 'initialize');
    expect(await run(newContext())).toBeDefined();
    expect(initialize).not.toHaveBeenCalled();
    expect(messages('info')).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('VS Code for the Web is not supported') as unknown,
      }),
    ]);
  });

  it('never throws, even when the services cannot be built', async () => {
    vi.stubEnv('HOME', 'relative-home');
    vi.stubEnv('USERPROFILE', 'relative-home');
    await expect(run(newContext())).resolves.toBeUndefined();
    expect(messages('warning')).toEqual([
      expect.objectContaining({ message: expect.stringContaining('(AWM-VAL-001)') as unknown }),
    ]);
    expect(fake.state.commands.size).toBe(0);
  });
});

describe('deactivate', () => {
  it('disposes the UI and the services and withdraws this window from presence', async () => {
    const api = await run(newContext());
    const services = api?.services;
    if (services === undefined) throw new Error('the test API is missing');
    const account = await services.accounts.add({ label: 'Client A', rememberIdentity: false });
    await services.accounts.setDefault(account.id);
    const windows = join(dataRoot, 'windows');
    // The registry change selects the default account, which publishes this window's record.
    await vi.waitFor(async () => expect(await readdir(windows)).toHaveLength(1), {
      timeout: 5000,
    });

    await deactivate();
    expect(await readdir(windows)).toEqual([]);
    expect(fake.state.commands.size).toBe(0);
    expect(fake.state.treeProviders.size).toBe(0);
    expect(fake.state.statusBarItems[0]?.disposed).toBe(true);
    expect(fake.state.outputChannels[0]?.disposed).toBe(true);
    expect(processes).not.toHaveBeenCalled();
    // Idempotent.
    await expect(deactivate()).resolves.toBeUndefined();
  });
});
