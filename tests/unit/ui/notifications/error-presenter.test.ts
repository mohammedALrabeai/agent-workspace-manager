import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AwmError,
  ERROR_DEFINITIONS,
  type ErrorCode,
  type RecoveryAction,
} from '../../../../src/core/errors';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import { COMMANDS, SETTINGS } from '../../../../src/shared/ids';
import { RECOVERY_LABELS } from '../../../../src/ui/messages/errors';
import {
  WORKBENCH_COMMANDS,
  isUserCancellation,
  notificationLevel,
  presentError,
  recoveryCommand,
} from '../../../../src/ui/notifications/error-presenter';
import { commands as fakeCommands, fake, window as fakeWindow } from '../../../support/vscode-fake';

const ACCOUNT = '00000000-0000-4000-8000-00000000000a';

function context() {
  const sink = new MemoryLogSink();
  return { sink, services: { logger: createLogger(sink, { homeDir: '/home/tester' }) } };
}

/** Every code whose definition offers a recovery action other than showing the logs. */
const CODES_WITH_RECOVERY = (Object.keys(ERROR_DEFINITIONS) as ErrorCode[]).filter((code) => {
  const recovery = (ERROR_DEFINITIONS[code] as { recovery?: RecoveryAction }).recovery;
  return recovery !== undefined && recovery !== 'showLogs';
});

beforeEach(() => {
  fake.reset();
});

describe('presentError', () => {
  it('shows one error notification with the localized text, the code and the two buttons', async () => {
    const { services, sink } = context();
    await presentError(
      new AwmError('AWM-AUTH-001', { details: { accountId: ACCOUNT } }),
      services,
      'test.command',
    );
    expect(fake.state.messages).toHaveLength(1);
    const [message] = fake.state.messages;
    expect(message?.level).toBe('error');
    expect(message?.message).toContain('The account is not signed in to Claude Code.');
    expect(message?.message).toContain('Likely cause:');
    expect(message?.message).toContain('(AWM-AUTH-001)');
    expect(message?.items).toEqual(['Sign In', 'Show Details']);
    expect(sink.lines.at(-1)?.level).toBe('error');
    expect(sink.lines.at(-1)?.line).toContain('[AWM-AUTH-001]');
    expect(sink.lines.at(-1)?.line).toContain('test.command');
  });

  it('never shows raw messages or stack traces of unknown errors and redacts the log', async () => {
    const { services, sink } = context();
    // Synthetic token shape only. secret-scan:allow
    const fakeToken = 'sk-ant-oat01-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // secret-scan:allow
    const error = new Error(`token ${fakeToken} at /home/tester/x`);
    await presentError(error, services);
    const [message] = fake.state.messages;
    expect(message?.message).toContain('(AWM-INT-001)');
    expect(message?.message).not.toContain('sk-ant');
    expect(message?.message).not.toContain('at /home');
    expect(message?.items).toEqual(['Show Details']);
    expect(sink.lines.at(-1)?.line).not.toContain('sk-ant-oat01');
    expect(sink.lines.at(-1)?.line).not.toContain('/home/tester');
  });

  it('maps Node errno values to their codes', async () => {
    const { services } = context();
    await presentError(Object.assign(new Error('missing'), { code: 'ENOENT' }), services);
    expect(fake.state.messages[0]?.message).toContain('(AWM-FS-001)');
  });

  it('logs the underlying cause at debug level, redacted', async () => {
    const { services, sink } = context();
    const cause = Object.assign(new Error('open /home/tester/a.json failed for jane@example.com'), {
      code: 'EBUSY',
    });
    await presentError(new AwmError('AWM-FS-002', { cause }), services, 'cmd');
    const debug = sink.lines.find((line) => line.level === 'debug');
    expect(debug?.line).toContain('Error (EBUSY): open ~/a.json failed for <email>');
    expect(debug?.line).not.toContain('/home/tester');
    await presentError(new AwmError('AWM-FS-002', { cause: 'plain string' }), services);
    expect(sink.lines.filter((line) => line.level === 'debug').at(-1)?.line).toContain(
      '[object String]',
    );
    await presentError(new AwmError('AWM-FS-002', { cause: new AwmError('AWM-FS-001') }), services);
    expect(sink.lines.filter((line) => line.level === 'debug')).toHaveLength(2);
  });

  it('is silent for cancellations by the user', async () => {
    const { services, sink } = context();
    const cancelled = new Error('Canceled');
    cancelled.name = 'Canceled';
    await presentError(cancelled, services);
    await presentError(new AwmError('AWM-AUTH-003'), services);
    expect(fake.state.messages).toHaveLength(0);
    expect(sink.lines.every((line) => line.level === 'debug')).toBe(true);
  });

  it('opens the logs for "Show Details"', async () => {
    const { services } = context();
    fake.queueAnswers('Show Details');
    await presentError(new AwmError('AWM-FS-003'), services);
    expect(fake.state.executedCommands).toEqual([{ command: COMMANDS.showLogs, args: [] }]);
  });

  it('does nothing more when the notification is dismissed', async () => {
    const { services } = context();
    await presentError(new AwmError('AWM-AUTH-001'), services);
    expect(fake.state.executedCommands).toEqual([]);
  });

  it.each(CODES_WITH_RECOVERY)(
    'the recovery button of %s runs the mapped command',
    async (code) => {
      const { services } = context();
      const error = new AwmError(code, { details: { accountId: ACCOUNT } });
      const recovery = error.recovery as RecoveryAction;
      const label = RECOVERY_LABELS[recovery]();
      fake.queueAnswers(label);
      await presentError(error, services);
      const expected = recoveryCommand(recovery, error);
      expect(fake.state.messages[0]?.items).toEqual([label, 'Show Details']);
      expect(fake.state.executedCommands).toEqual([
        { command: expected.command, args: [...expected.args] },
      ]);
    },
  );

  it('keeps only "Show Details" when the recovery action is to show the logs', async () => {
    const { services } = context();
    await presentError(new AwmError('AWM-INT-001'), services);
    expect(fake.state.messages[0]?.items).toEqual(['Show Details']);
  });

  it('logs instead of throwing when the notification cannot be shown', async () => {
    const { services, sink } = context();
    vi.spyOn(fakeWindow, 'showErrorMessage').mockRejectedValueOnce(new Error('window closed'));
    await expect(presentError(new AwmError('AWM-FS-002'), services)).resolves.toBeUndefined();
    expect(sink.lines.at(-1)?.line).toContain('follow-up action failed');
  });

  it('logs instead of throwing when the recovery command fails', async () => {
    const { services, sink } = context();
    fake.queueAnswers('Restore Backup');
    const execute = vi.spyOn(fakeCommands, 'executeCommand');
    execute.mockRejectedValueOnce(new Error('unknown command'));
    await presentError(new AwmError('AWM-CFG-008'), services);
    expect(sink.lines.at(-1)?.line).toContain('follow-up action failed');
  });
});

describe('recoveryCommand', () => {
  const error = new AwmError('AWM-AUTH-001', { params: { accountId: ACCOUNT } });

  it('targets the account named by the error for account actions', () => {
    expect(recoveryCommand('verifyAccount', error)).toEqual({
      command: COMMANDS.accountsVerify,
      args: [{ kind: 'account', accountId: ACCOUNT }],
    });
    expect(recoveryCommand('loginAccount', error).command).toBe(COMMANDS.accountsSignIn);
    expect(recoveryCommand('reconnectAccount', error).command).toBe(COMMANDS.accountsSignIn);
  });

  it('passes no account when the error names none or a malformed one', () => {
    expect(recoveryCommand('verifyAccount', new AwmError('AWM-AUTH-008')).args).toEqual([]);
    expect(
      recoveryCommand(
        'verifyAccount',
        new AwmError('AWM-AUTH-008', { details: { accountId: '../etc' } }),
      ).args,
    ).toEqual([]);
  });

  it('maps every other action to a command', () => {
    const none = new AwmError('AWM-INT-001');
    expect(recoveryCommand('chooseAccount', none)).toEqual({
      command: COMMANDS.switchAccount,
      args: [],
    });
    expect(recoveryCommand('openSettings', none)).toEqual({
      command: COMMANDS.openSettings,
      args: [],
    });
    expect(recoveryCommand('installClaude', none)).toEqual({
      command: COMMANDS.openSettings,
      args: [{ setting: SETTINGS.claudeExecutablePath }],
    });
    expect(recoveryCommand('runDiagnostics', none).command).toBe(COMMANDS.diagnosticsRun);
    expect(recoveryCommand('recoverOperations', none).command).toBe(COMMANDS.recoveryRecover);
    expect(recoveryCommand('restoreBackup', none).command).toBe(COMMANDS.backupRestore);
    expect(recoveryCommand('reloadWindow', none).command).toBe(WORKBENCH_COMMANDS.reloadWindow);
    expect(recoveryCommand('trustWorkspace', none).command).toBe(WORKBENCH_COMMANDS.manageTrust);
    expect(recoveryCommand('relinkWorkspace', none).command).toBe(COMMANDS.workspacesRelink);
    expect(recoveryCommand('showLogs', none).command).toBe(COMMANDS.showLogs);
  });
});

describe('notification level and cancellation', () => {
  it('uses warnings for refusals and degraded states, errors otherwise', () => {
    expect(notificationLevel(new AwmError('AWM-PERM-002'))).toBe('warning');
    expect(notificationLevel(new AwmError('AWM-CMP-005'))).toBe('warning');
    expect(notificationLevel(new AwmError('AWM-CMP-006'))).toBe('warning');
    expect(notificationLevel(new AwmError('AWM-VAL-001'))).toBe('warning');
    expect(notificationLevel(new AwmError('AWM-CONC-003'))).toBe('warning');
    expect(notificationLevel(new AwmError('AWM-PERM-001'))).toBe('error');
    expect(notificationLevel(new AwmError('AWM-CMP-001'))).toBe('error');
    expect(notificationLevel(new AwmError('AWM-INT-001'))).toBe('error');
  });

  it('recognizes cancellations', () => {
    const canceled = new Error('Canceled');
    canceled.name = 'Canceled';
    expect(isUserCancellation(canceled)).toBe(true);
    expect(isUserCancellation(new AwmError('AWM-AUTH-003'))).toBe(true);
    expect(isUserCancellation(new AwmError('AWM-AUTH-004'))).toBe(false);
    expect(isUserCancellation(new Error('Canceled'))).toBe(false);
    expect(isUserCancellation('Canceled')).toBe(false);
  });

  it('shows warnings through showWarningMessage', async () => {
    const { services } = context();
    await presentError(new AwmError('AWM-VAL-001'), services);
    expect(fake.state.messages[0]?.level).toBe('warning');
  });
});
