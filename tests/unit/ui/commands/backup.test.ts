import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS } from '../../../../src/shared/ids';
import { descriptionProblem, isRestorableSetting } from '../../../../src/ui/commands/backup';
import { AwmError } from '../../../../src/core/errors';
import {
  fake,
  window as fakeWindow,
  workspace as fakeWorkspace,
} from '../../../support/vscode-fake';
import {
  BACKUP_1,
  DATA_ROOT,
  JOURNAL_1,
  backupSummary,
  journal,
  manifest,
} from './support/fake-services';
import { createHarness, detailOf, spyWarnings, value, type Harness } from './support/harness';

const ENV_VALUE = [{ name: 'CLAUDE_CONFIG_DIR', value: '/home/tester/.claude-clients/client-a' }];

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

describe('backup.create', () => {
  it('backs up the registry file and the User value of the panel setting', async () => {
    h.services.settingsPort.set('claudeCode.environmentVariables', {
      globalValue: ENV_VALUE,
      workspaceValue: [],
    });
    fake.queueAnswers('  Before   cleanup ', 'Open Backups Folder');
    await h.run(COMMANDS.backupCreate);
    expect(h.services.backup.create).toHaveBeenCalledWith({
      kind: 'manual',
      operation: 'manual',
      description: 'Before cleanup',
      paths: [`${DATA_ROOT}/registry.json`],
      settings: [
        { section: 'claudeCode', key: 'environmentVariables', scope: 'global', value: ENV_VALUE },
      ],
    });
    expect(h.messages()[0]).toMatchObject({
      message: 'Backup created. Files saved: 1.',
      items: ['Open Backups Folder'],
    });
    expect((h.executed('revealFileInOS')[0]?.args[0] as { fsPath: string }).fsPath).toBe(
      `${DATA_ROOT}/backups`,
    );
  });

  it('uses a default description and records an unset setting as undefined', async () => {
    fake.queueAnswers('');
    await h.run(COMMANDS.backupCreate);
    expect(h.services.backup.create).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'Manual backup',
        settings: [
          { section: 'claudeCode', key: 'environmentVariables', scope: 'global', value: undefined },
        ],
      }),
    );
  });

  it('validates the description and does nothing when cancelled', async () => {
    expect(descriptionProblem('ok')).toBeUndefined();
    expect(descriptionProblem('bad\u202etext')).toContain('text-direction');
    expect(descriptionProblem('x'.repeat(201))).toBe('Use at most 200 characters.');
    fake.queueAnswers('bad\u0007bell');
    await h.run(COMMANDS.backupCreate);
    expect(h.lastMessage()?.level).toBe('warning');
    await h.run(COMMANDS.backupCreate);
    expect(h.services.backup.create).not.toHaveBeenCalled();
  });
});

describe('backup.restore', () => {
  beforeEach(() => {
    h.services.backup.summaries = [backupSummary()];
    h.services.backup.get.mockResolvedValue(
      manifest({
        files: [
          {
            relativePath: '0/registry.json',
            originalPath: `${DATA_ROOT}/registry.json`,
            sha256: 'a'.repeat(64),
            sizeBytes: 10,
          },
          {
            relativePath: '1/other.json',
            originalPath: '/home/tester/other.json',
            sha256: 'b'.repeat(64),
            sizeBytes: 10,
          },
        ],
        links: [{ originalPath: '/home/tester/link', target: '/somewhere', linkType: 'symlink' }],
        settings: [
          { section: 'claudeCode', key: 'environmentVariables', scope: 'global', value: ENV_VALUE },
          {
            section: 'claudeCode',
            key: 'environmentVariables',
            scope: 'workspace',
            value: ENV_VALUE,
          },
          { section: 'terminal', key: 'integrated.shell', scope: 'global', value: '/bin/evil' },
        ],
      }),
    );
  });

  it('previews the items, confirms and restores only the selected paths and allowed settings', async () => {
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    const warnings = spyWarnings();
    h.services.backup.restore.mockResolvedValueOnce({
      restoredFiles: 1,
      restoredLinks: 0,
      quarantined: ['/q/1'],
      skipped: [],
      settings: (await h.services.backup.get(BACKUP_1)).settings,
    });
    fake.queueAnswers(
      value(BACKUP_1),
      [
        value({ kind: 'path', path: `${DATA_ROOT}/registry.json` }),
        value({ kind: 'setting', index: 0 }),
      ],
      'Restore',
    );
    await h.run(COMMANDS.backupRestore);
    const preview = quickPick.mock.calls[1]?.[0] as Array<{
      label: string;
      description: string;
      picked: boolean;
    }>;
    expect(preview.map((item) => [item.label, item.description])).toEqual([
      ['~/.agent-workspace-manager/registry.json', 'file'],
      ['~/other.json', 'file'],
      ['~/link', 'link'],
      ['claudeCode.environmentVariables', 'User setting'],
    ]);
    expect(preview.every((item) => item.picked)).toBe(true);
    expect(warnings.mock.calls[0]?.[0]).toMatch(/^Restore the selected items from the backup of /);
    expect(detailOf(warnings)).toContain('Items selected: 2.');
    expect(detailOf(warnings)).toContain('nothing is deleted');
    expect(detailOf(warnings)).toContain('User settings');
    expect(h.services.backup.restore).toHaveBeenCalledWith(BACKUP_1, {
      onlyPaths: [`${DATA_ROOT}/registry.json`],
      preserveCurrent: true,
    });
    expect(h.services.settingsPort.writes).toEqual([
      { key: 'claudeCode.environmentVariables', value: ENV_VALUE, scope: 'global' },
    ]);
    expect(fake.state.settingWrites).toEqual([]);
    expect(h.views.refreshAccounts).toHaveBeenCalled();
    expect(h.views.refreshWorkspaces).toHaveBeenCalled();
    expect(h.views.refreshTools).toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe(
      'Backup restored. Files and links restored: 1. Items moved to the quarantine folder: 1. Settings restored: 1.',
    );
  });

  it('restores everything without a path filter when every path stays selected', async () => {
    fake.queueAnswers(
      value(BACKUP_1),
      [
        value({ kind: 'path', path: `${DATA_ROOT}/registry.json` }),
        value({ kind: 'path', path: '/home/tester/other.json' }),
        value({ kind: 'path', path: '/home/tester/link' }),
      ],
      'Restore',
    );
    await h.run(COMMANDS.backupRestore);
    expect(h.services.backup.restore).toHaveBeenCalledWith(BACKUP_1, { preserveCurrent: true });
    expect(h.services.settingsPort.writes).toEqual([]);
  });

  it('reports a settings write failure as AWM-CFG-008', async () => {
    h.services.backup.restore.mockResolvedValueOnce({
      restoredFiles: 0,
      restoredLinks: 0,
      quarantined: [],
      skipped: [],
      settings: (await h.services.backup.get(BACKUP_1)).settings,
    });
    h.services.settingsPort.failWrites = true;
    fake.queueAnswers(value(BACKUP_1), [value({ kind: 'setting', index: 0 })], 'Restore');
    await h.run(COMMANDS.backupRestore);
    expect(h.lastMessage()).toMatchObject({
      level: 'error',
      items: ['Restore Backup', 'Show Details'],
    });
    expect(h.lastMessage()?.message).toContain('(AWM-CFG-008)');
    // The files were restored before the settings failed: the views still re-read everything.
    expect(h.views.refreshAccounts).toHaveBeenCalled();
    expect(h.views.refreshTools).toHaveBeenCalled();
  });

  it('refreshes the views even when the restore itself fails', async () => {
    h.services.backup.restore.mockRejectedValueOnce(new AwmError('AWM-BAK-002'));
    fake.queueAnswers(value(BACKUP_1), [value({ kind: 'setting', index: 0 })], 'Restore');
    await h.run(COMMANDS.backupRestore);
    expect(h.lastMessage()?.level).toBe('error');
    expect(h.services.settingsPort.writes).toEqual([]);
    expect(h.views.refreshAccounts).toHaveBeenCalled();
    expect(h.views.refreshWorkspaces).toHaveBeenCalled();
    expect(h.views.refreshTools).toHaveBeenCalled();
  });

  it('never writes settings entries that are not allowed, even if selected', async () => {
    h.services.backup.restore.mockResolvedValueOnce({
      restoredFiles: 0,
      restoredLinks: 0,
      quarantined: [],
      skipped: [],
      settings: (await h.services.backup.get(BACKUP_1)).settings,
    });
    fake.queueAnswers(
      value(BACKUP_1),
      [value({ kind: 'setting', index: 1 }), value({ kind: 'setting', index: 2 })],
      'Restore',
    );
    await h.run(COMMANDS.backupRestore);
    expect(h.services.settingsPort.writes).toEqual([]);
    expect(h.lastMessage()?.message).toContain('Settings restored: 0.');
  });

  it('reports skipped items with the logs as follow-up', async () => {
    h.services.backup.restore.mockResolvedValueOnce({
      restoredFiles: 1,
      restoredLinks: 1,
      quarantined: [],
      skipped: ['/x'],
      settings: [],
    });
    fake.queueAnswers(
      value(BACKUP_1),
      [value({ kind: 'path', path: '/home/tester/other.json' })],
      'Restore',
    );
    await h.run(COMMANDS.backupRestore);
    expect(h.lastMessage()).toMatchObject({
      level: 'warning',
      message:
        'Backup partly restored. Files and links restored: 2. Items that could not be restored: 1.',
      items: ['Show Logs'],
    });
  });

  it('stops at every cancellation point', async () => {
    await h.run(COMMANDS.backupRestore);
    fake.queueAnswers(value(BACKUP_1));
    await h.run(COMMANDS.backupRestore);
    fake.queueAnswers(value(BACKUP_1), []);
    await h.run(COMMANDS.backupRestore);
    fake.queueAnswers(value(BACKUP_1), [value({ kind: 'setting', index: 0 })]);
    await h.run(COMMANDS.backupRestore);
    expect(h.services.backup.restore).not.toHaveBeenCalled();
  });

  it('explains when there is no backup', async () => {
    h.services.backup.summaries = [];
    await h.run(COMMANDS.backupRestore);
    expect(h.lastMessage()?.message).toBe('There are no backups yet.');
  });

  it('accepts only User values of the panel setting with the documented shape', () => {
    const entry = {
      section: 'claudeCode',
      key: 'environmentVariables',
      scope: 'global' as const,
      value: ENV_VALUE,
    };
    expect(isRestorableSetting(entry)).toBe(true);
    expect(isRestorableSetting({ ...entry, value: undefined })).toBe(true);
    expect(isRestorableSetting({ ...entry, value: [{ name: 'A' }] })).toBe(false);
    expect(isRestorableSetting({ ...entry, value: 'x' })).toBe(false);
    expect(isRestorableSetting({ ...entry, value: [null] })).toBe(false);
    expect(isRestorableSetting({ ...entry, scope: 'workspace' })).toBe(false);
    expect(isRestorableSetting({ ...entry, section: 'terminal' })).toBe(false);
  });
});

describe('backup.verify and folder', () => {
  it('verifies every backup and opens a results document', async () => {
    h.services.backup.summaries = [
      backupSummary(),
      backupSummary({ id: 'other', description: 'Second' }),
    ];
    h.services.backup.verify.mockResolvedValueOnce({
      id: BACKUP_1,
      ok: true,
      missing: [],
      mismatched: [],
      manifestValid: true,
    });
    h.services.backup.verify.mockResolvedValueOnce({
      id: 'other',
      ok: false,
      missing: ['a'],
      mismatched: ['b', 'c'],
      manifestValid: true,
    });
    const documents = vi.spyOn(fakeWorkspace, 'openTextDocument');
    await h.run(COMMANDS.backupVerify);
    expect(h.services.backup.verify.mock.calls.map((call) => call[0])).toEqual([BACKUP_1, 'other']);
    const content = (documents.mock.calls[0]?.[0] as { content: string }).content;
    expect(content).toContain('# Backup Verification');
    expect(content).toMatch(/\| `Before cleanup` \| .+ \| intact \| 0 \| 0 \|/);
    expect(content).toMatch(/\| `Second` \| .+ \| damaged \| 1 \| 2 \|/);
  });

  it('shows a localized title for automatic backups in the picker and in the verification document', async () => {
    h.services.backup.summaries = [
      backupSummary({
        kind: 'automatic',
        operation: 'settings.apply',
        description: "Claude Code panel account set to 'Client A'",
      }),
    ];
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    await h.run(COMMANDS.backupRestore);
    const [item] = quickPick.mock.calls[0]?.[0] as Array<{ label: string; description: string }>;
    expect(item?.label).toBe('Before changing the Claude Code panel account');
    expect(item?.description).toMatch(/ · automatic$/);

    h.services.backup.verify.mockResolvedValueOnce({
      id: BACKUP_1,
      ok: true,
      missing: [],
      mismatched: [],
      manifestValid: true,
    });
    const documents = vi.spyOn(fakeWorkspace, 'openTextDocument');
    await h.run(COMMANDS.backupVerify);
    const content = (documents.mock.calls[0]?.[0] as { content: string }).content;
    expect(content).toMatch(/\| Before changing the Claude Code panel account \| .+ \| intact \|/);
    expect(content).not.toContain('Client A');
  });

  it('marks unreadable manifests and handles an empty list', async () => {
    h.services.backup.summaries = [backupSummary()];
    h.services.backup.verify.mockResolvedValueOnce({
      id: BACKUP_1,
      ok: false,
      missing: [],
      mismatched: [],
      manifestValid: false,
    });
    const documents = vi.spyOn(fakeWorkspace, 'openTextDocument');
    await h.run(COMMANDS.backupVerify);
    expect((documents.mock.calls[0]?.[0] as { content: string }).content).toContain(
      'unreadable manifest',
    );
    h.services.backup.summaries = [];
    await h.run(COMMANDS.backupVerify);
    expect(h.lastMessage()?.message).toBe('There are no backups yet.');
  });

  it('opens the backups folder when there are backups', async () => {
    await h.run(COMMANDS.backupOpenFolder);
    expect(h.lastMessage()?.message).toBe('There are no backups yet.');
    h.services.backup.summaries = [backupSummary()];
    await h.run(COMMANDS.backupOpenFolder);
    expect((h.executed('revealFileInOS')[0]?.args[0] as { fsPath: string }).fsPath).toBe(
      `${DATA_ROOT}/backups`,
    );
  });
});

describe('backup.restoreOriginalSettings', () => {
  it('restores the baseline of the panel setting after confirmation', async () => {
    h.services.panelAccount.panelState = { source: 'profile-setting', appliedByExtension: true };
    const warnings = spyWarnings();
    fake.queueAnswers('Restore Original Settings');
    await h.run(COMMANDS.backupRestoreOriginalSettings);
    expect(warnings.mock.calls[0]?.[0]).toBe('Restore your original VS Code settings?');
    expect(detailOf(warnings)).toContain('before you uninstall');
    expect(h.services.panelAccount.restorePrevious).toHaveBeenCalled();
    expect(h.lastMessage()?.message).toContain('Your original settings were restored.');
  });

  it('refuses when the current value was not set by this extension', async () => {
    await h.run(COMMANDS.backupRestoreOriginalSettings);
    expect(h.services.panelAccount.restorePrevious).not.toHaveBeenCalled();
  });
});

describe('recovery.recover', () => {
  it('explains when nothing needs recovery', async () => {
    await h.run(COMMANDS.recoveryRecover);
    expect(h.lastMessage()?.message).toBe('There are no interrupted operations to recover.');
  });

  it('rolls back the chosen operation after explaining both choices', async () => {
    h.services.transactions.incomplete = [journal()];
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    const warnings = spyWarnings();
    fake.queueAnswers(value(JOURNAL_1), 'Roll Back');
    await h.run(COMMANDS.recoveryRecover);
    expect(
      (quickPick.mock.calls[0]?.[0] as Array<{ label: string; detail: string }>)[0],
    ).toMatchObject({
      label: 'Conversation import',
      detail: 'Steps completed: 1 of 2',
    });
    expect(warnings.mock.calls[0]?.[0]).toBe(
      'Recover the interrupted operation "Conversation import"?',
    );
    expect(detailOf(warnings)).toContain('nothing is deleted');
    expect(detailOf(warnings)).toContain('Files are not changed.');
    expect(warnings.mock.calls[0]?.slice(2)).toEqual(['Roll Back', 'Mark as Resolved']);
    expect(h.services.transactions.rollback).toHaveBeenCalledWith(JOURNAL_1);
    expect(h.views.refreshTools).toHaveBeenCalled();
    expect(h.executed('setContext')).toEqual([]);
    expect(h.lastMessage()?.message).toBe('The interrupted operation was rolled back.');
  });

  it('marks an operation as resolved without changing files', async () => {
    h.services.transactions.incomplete = [journal({ operation: 'custom.op' })];
    fake.queueAnswers(value(JOURNAL_1), 'Mark as Resolved');
    await h.run(COMMANDS.recoveryRecover);
    expect(h.services.transactions.markResolved).toHaveBeenCalledWith(JOURNAL_1);
    expect(h.services.transactions.rollback).not.toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe('The interrupted operation was marked as resolved.');
  });

  it('reports an incomplete rollback with the restore follow-up', async () => {
    h.services.transactions.incomplete = [journal()];
    h.services.transactions.rollback.mockResolvedValueOnce(journal({ status: 'failed' }));
    fake.queueAnswers(value(JOURNAL_1), 'Roll Back');
    await h.run(COMMANDS.recoveryRecover);
    expect(h.lastMessage()).toMatchObject({ level: 'warning', items: ['Restore Backup…'] });
  });

  it('presents a failed rollback as an error with the restore recovery', async () => {
    h.services.transactions.incomplete = [journal()];
    h.services.transactions.rollback.mockRejectedValueOnce(new AwmError('AWM-TX-002'));
    fake.queueAnswers(value(JOURNAL_1), 'Roll Back');
    await h.run(COMMANDS.recoveryRecover);
    expect(h.lastMessage()).toMatchObject({
      level: 'error',
      items: ['Restore Backup', 'Show Details'],
    });
    // The journal is now 'failed': the views recount the interrupted operations anyway.
    expect(h.views.refreshTools).toHaveBeenCalledTimes(1);
    expect(h.views.refreshAccounts).toHaveBeenCalledTimes(1);
    expect(h.views.refreshSessions).toHaveBeenCalledTimes(1);
  });

  it('offers a failed rollback with Restore Backup and Mark as Resolved, never with Roll Back (F8)', async () => {
    h.services.transactions.incomplete = [journal({ status: 'failed' })];
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    const warnings = spyWarnings();
    fake.queueAnswers(value(JOURNAL_1), 'Mark as Resolved');
    await h.run(COMMANDS.recoveryRecover);
    const [item] = quickPick.mock.calls[0]?.[0] as Array<{ label: string; description: string }>;
    expect(item?.label).toBe('Conversation import');
    expect(item?.description).toContain('Rollback incomplete');
    expect(warnings.mock.calls[0]?.[0]).toBe(
      'The operation "Conversation import" could not be rolled back completely.',
    );
    expect(detailOf(warnings)).toContain('Nothing was deleted.');
    expect(detailOf(warnings)).toContain('Files are not changed.');
    expect(warnings.mock.calls[0]?.slice(2)).toEqual(['Restore Backup…', 'Mark as Resolved']);
    expect(h.services.transactions.rollback).not.toHaveBeenCalled();
    expect(h.services.transactions.markResolved).toHaveBeenCalledWith(JOURNAL_1);
    expect(h.views.refreshTools).toHaveBeenCalled();
    expect(h.lastMessage()?.message).toBe('The interrupted operation was marked as resolved.');
  });

  it('leads from a failed rollback to the restore of a backup', async () => {
    h.services.transactions.incomplete = [journal({ status: 'failed' })];
    fake.queueAnswers(value(JOURNAL_1), 'Restore Backup…');
    await h.run(COMMANDS.recoveryRecover);
    // The restore command takes over (here: there is no backup to choose from).
    expect(h.services.backup.list).toHaveBeenCalled();
    expect(h.services.transactions.rollback).not.toHaveBeenCalled();
    expect(h.services.transactions.markResolved).not.toHaveBeenCalled();

    fake.queueAnswers(value(JOURNAL_1));
    await h.run(COMMANDS.recoveryRecover);
    expect(h.services.transactions.markResolved).not.toHaveBeenCalled();
  });

  it('recounts the interrupted operations when marking one as resolved fails', async () => {
    h.services.transactions.incomplete = [journal()];
    h.services.transactions.markResolved.mockRejectedValueOnce(new AwmError('AWM-FS-003'));
    fake.queueAnswers(value(JOURNAL_1), 'Mark as Resolved');
    await h.run(COMMANDS.recoveryRecover);
    expect(h.lastMessage()?.level).toBe('error');
    expect(h.views.refreshTools).toHaveBeenCalledTimes(1);
  });

  it('changes nothing when the pick or the dialog is dismissed', async () => {
    h.services.transactions.incomplete = [journal()];
    await h.run(COMMANDS.recoveryRecover);
    fake.queueAnswers(value(JOURNAL_1));
    await h.run(COMMANDS.recoveryRecover);
    expect(h.services.transactions.rollback).not.toHaveBeenCalled();
    expect(h.services.transactions.markResolved).not.toHaveBeenCalled();
  });
});
