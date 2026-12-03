import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountColor, AccountHealth } from '../../../../src/domain/account';
import type { CheckCategory, CheckSeverity } from '../../../../src/modules/diagnostics/types';
import type {
  ImportBlocker,
  ImportWarning,
  ResumeWarning,
} from '../../../../src/modules/sessions/types';
import {
  askConsent,
  crossAccountConsent,
  partyOf,
  sharingConsent,
} from '../../../../src/ui/commands/dialogs';
import {
  accountHealthText,
  pickAccount as pickAccountFlow,
  pickColor,
  pickLoginMethod,
} from '../../../../src/ui/commands/pickers';
import { createSettingsAccess } from '../../../../src/ui/commands/settings-access';
import type { CommandContext } from '../../../../src/ui/commands/context';
import {
  checkCategoryName,
  checkSeverityName,
  colorName,
  healthText,
  importBlockerText,
  importWarningText,
  operationName,
  policyModeText,
  resumeWarningText,
  verificationMessage,
} from '../../../../src/ui/messages/commands';
import { ConfigurationTarget, fake, window as fakeWindow } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  SESSION_1,
  accountRecord,
  accountView,
  createServices,
  importPlan,
  sessionSummary,
  StubViews,
  type TestServices,
} from './support/fake-services';
import { installQuickPickStub, pickAccount, value, type FakeQuickPick } from './support/harness';

let services: TestServices;
let ctx: CommandContext;
let quickPicks: FakeQuickPick[];

beforeEach(() => {
  fake.reset();
  quickPicks = installQuickPickStub();
  services = createServices();
  ctx = { services, views: new StubViews(), settings: createSettingsAccess(), hooks: {} };
});

describe('account picker', () => {
  it('shows the empty message given by the caller instead of the picker', async () => {
    const result = await pickAccountFlow(ctx, {
      title: 'T',
      emptyMessage: 'Add another account first.',
    });
    expect(result).toBeUndefined();
    expect(fake.state.messages).toEqual([
      { level: 'info', message: 'Add another account first.', items: [], modal: false },
    ]);
  });

  it('offers add and import when there are no accounts', async () => {
    fake.queueAnswers('Import Account…');
    await pickAccountFlow(ctx, { title: 'T' });
    expect(fake.state.messages[0]?.items).toEqual(['Add Account…', 'Import Account…']);
    expect(fake.state.executedCommands[0]?.command).toBe('agentWorkspaceManager.accounts.import');
  });

  it('still lists accounts when the workspace binding cannot be resolved', async () => {
    services.accounts.views = [accountView(accountRecord(ACCOUNT_A, { label: 'A' }))];
    services.bindings.resolve.mockRejectedValueOnce(new Error('boom'));
    fake.queueAnswers(pickAccount(ACCOUNT_A));
    const chosen = await pickAccountFlow(ctx, { title: 'T' });
    expect(chosen?.record.id).toBe(ACCOUNT_A);
    expect(services.logSink.lines.some((line) => line.line.includes('could not be resolved'))).toBe(
      true,
    );
  });

  it('re-reads an account that the list no longer contains', async () => {
    services.accounts.views = [accountView(accountRecord(ACCOUNT_A))];
    services.accounts.list.mockResolvedValueOnce([accountView(accountRecord(ACCOUNT_B))]);
    fake.queueAnswers(pickAccount(ACCOUNT_A));
    const chosen = await pickAccountFlow(ctx, { title: 'T' });
    expect(chosen?.record.id).toBe(ACCOUNT_A);
    expect(services.accounts.get).toHaveBeenCalledWith(ACCOUNT_A);
  });

  it('ignores accept events without a selection and button events without an action', async () => {
    services.accounts.views = [accountView(accountRecord(ACCOUNT_A))];
    fake.queueAnswers({});
    expect(await pickAccountFlow(ctx, { title: 'T' })).toBeUndefined();
    fake.queueAnswers({ itemButton: 'unknown', accountId: ACCOUNT_A });
    const pending = pickAccountFlow(ctx, { title: 'T' });
    await vi.waitFor(() => expect(quickPicks).toHaveLength(2));
    expect(quickPicks[1]?.disposed).toBe(false);
    quickPicks[1]?.hide();
    expect(await pending).toBeUndefined();
    expect(quickPicks[1]?.disposed).toBe(true);
    expect(fake.state.executedCommands).toEqual([]);
  });

  it('describes accounts that are being verified', () => {
    const view = accountView(accountRecord(ACCOUNT_A), { verifying: true });
    expect(accountHealthText(ctx, view)).toBe('checking…');
  });
});

describe('small picks', () => {
  it('returns the chosen colour or method, undefined when dismissed', async () => {
    fake.queueAnswers(value({ color: 'cyan' }), value('sso'));
    expect(await pickColor('A', 'cyan')).toEqual({ color: 'cyan' });
    expect(await pickLoginMethod('A')).toBe('sso');
    expect(await pickColor('A', undefined)).toBeUndefined();
    expect(await pickLoginMethod('A')).toBeUndefined();
  });

  it('marks "No color" as current for accounts without a colour', async () => {
    const quickPick = vi.spyOn(fakeWindow, 'showQuickPick');
    await pickColor('A', undefined);
    const items = quickPick.mock.calls[0]?.[0] as Array<{ label: string; description?: string }>;
    expect(items.at(-1)).toMatchObject({ label: 'No color', description: 'current' });
    expect(items.filter((item) => item.description === 'current')).toHaveLength(1);
  });
});

describe('consent dialogs', () => {
  it('names organizations from the best available identity', () => {
    const base = accountRecord(ACCOUNT_A, { label: '[A](command:x)' });
    expect(partyOf(accountView(base, { identity: { orgName: 'Live' } }))).toEqual({
      label: '(A)(command:x)',
      organization: 'Live',
    });
    expect(
      partyOf(
        accountView(base, {
          lastVerification: {
            at: 'x',
            outcome: 'authenticated',
            identity: { orgName: 'Verified' },
          },
        }),
      ).organization,
    ).toBe('Verified');
    expect(
      partyOf(
        accountView(
          { ...base, expectedIdentity: { orgName: 'Expected' } },
          { lastVerification: undefined },
        ),
      ).organization,
    ).toBe('Expected');
    expect(
      partyOf(accountView(base, { identity: { orgId: 'org-1' }, lastVerification: undefined }))
        .organization,
    ).toBe('org-1');
    expect(
      partyOf(
        accountView(
          { ...base, expectedIdentity: { orgId: 'org-2' } },
          { lastVerification: undefined },
        ),
      ).organization,
    ).toBe('org-2');
    expect(
      partyOf(accountView(base, { identity: { orgName: '' }, lastVerification: undefined }))
        .organization,
    ).toBe('organization unknown');
  });

  it('builds the copy consent without an alternative and reads the answers', async () => {
    const plan = importPlan(sessionSummary(SESSION_1, ACCOUNT_A), ACCOUNT_B, {
      method: 'copy',
      warnings: ['large-transcript', 'checkpoints-not-copied', 'target-retention-shorter'],
    });
    const dialog = crossAccountConsent(
      plan,
      { label: 'A', organization: 'X' },
      { label: 'B', organization: 'Y' },
    );
    expect(dialog.alternative).toBeUndefined();
    expect(dialog.detail.join('\n')).toContain('larger than 50 MB');
    expect(dialog.detail.join('\n')).toContain('not copied');
    expect(dialog.detail.join('\n')).toContain('shorter time');
    expect(dialog.detail.join('\n')).not.toContain('different organizations');
    fake.queueAnswers('Import a Copy into "B"', undefined, 'Something else');
    expect(await askConsent(dialog)).toBe('confirm');
    expect(await askConsent(dialog)).toBeUndefined();
    expect(await askConsent(dialog)).toBeUndefined();
  });

  it('builds the global sharing consent', () => {
    const dialog = sharingConsent(
      'global',
      '/p',
      [
        { label: 'A', organization: 'X' },
        { label: 'B', organization: 'Y' },
      ],
      'en',
    );
    expect(dialog.message).toBe('Share conversation history between accounts for all projects?');
    expect(dialog.detail[0]).toBe(
      'All projects. Accounts: "A" (X) and "B" (Y). This can mix data of different clients or organizations.',
    );
    expect(dialog.confirm).toBe('I Am Authorized: Enable Global Sharing');
  });
});

describe('settings access', () => {
  it('reads and writes User values with an explicit Global target', async () => {
    const access = createSettingsAccess();
    fake.setSetting('claudeCode.environmentVariables', { globalValue: [1], workspaceValue: [2] });
    expect(access.globalValue('claudeCode.environmentVariables')).toEqual([1]);
    expect(access.globalValue('claudeCode.unknown')).toBeUndefined();
    await access.updateGlobal('claudeCode.environmentVariables', undefined);
    expect(fake.state.settingWrites).toEqual([
      {
        key: 'claudeCode.environmentVariables',
        value: undefined,
        target: ConfigurationTarget.Global,
      },
    ]);
  });

  it('accepts keys without a section', async () => {
    const access = createSettingsAccess();
    fake.setSetting('topLevel', { globalValue: true });
    expect(access.globalValue('topLevel')).toBe(true);
    await access.updateGlobal('topLevel', false);
    expect(fake.state.settingWrites.at(-1)).toMatchObject({ key: 'topLevel', value: false });
  });
});

describe('message switches', () => {
  it('names every health state, colour, category and severity', () => {
    const healths: AccountHealth[] = [
      'unknown',
      'verifying',
      'connected',
      'disconnected',
      'mismatch',
      'expired',
      'missing-directory',
      'invalid-configuration',
      'unsupported-auth',
      'env-override',
      'error',
    ];
    expect(new Set(healths.map((health) => healthText(health))).size).toBe(healths.length);
    expect(healthText('connected', '1 minute ago')).toBe('verified 1 minute ago');
    const colors: AccountColor[] = [
      'blue',
      'green',
      'yellow',
      'orange',
      'red',
      'purple',
      'magenta',
      'cyan',
      'gray',
    ];
    expect(new Set(colors.map(colorName)).size).toBe(colors.length);
    const categories: CheckCategory[] = [
      'installation',
      'compatibility',
      'environment',
      'accounts',
      'settings',
      'workspace',
      'history',
      'backups',
      'recovery',
    ];
    expect(new Set(categories.map(checkCategoryName)).size).toBe(categories.length);
    const severities: CheckSeverity[] = ['ok', 'info', 'warning', 'error'];
    expect(new Set(severities.map(checkSeverityName)).size).toBe(severities.length);
  });

  it('explains every verification outcome, resume warning, import blocker and import warning', () => {
    const outcomes = [
      'authenticated',
      'unauthenticated',
      'expired',
      'mismatch',
      'unsupported-auth',
      'env-override',
      'missing-directory',
    ] as const;
    expect(new Set(outcomes.map((outcome) => verificationMessage(outcome, 'A'))).size).toBe(
      outcomes.length,
    );
    const resume: ResumeWarning[] = [
      'possibly-in-use',
      'cwd-missing',
      'unsupported-cli',
      'old-cli-same-project-only',
    ];
    expect(new Set(resume.map(resumeWarningText)).size).toBe(resume.length);
    const blockers: ImportBlocker[] = [
      'restricted-session',
      'duplicate-session-id',
      'cwd-mismatch',
      'cwd-missing',
      'policy-denies',
      'same-account',
      'unsupported-cli',
      'session-unhealthy',
      'untrusted-workspace',
    ];
    expect(new Set(blockers.map(importBlockerText)).size).toBe(blockers.length);
    const warnings: Array<Exclude<ImportWarning, 'organization-mismatch'>> = [
      'possibly-in-use',
      'target-retention-shorter',
      'large-transcript',
      'checkpoints-not-copied',
      'target-signed-out',
    ];
    expect(new Set(warnings.map(importWarningText)).size).toBe(warnings.length);
  });

  it('names policy modes and known operations', () => {
    expect(policyModeText('per-project')).toContain('Shared for this workspace');
    expect(operationName('history.share')).toBe('History sharing');
    expect(operationName('settings.apply')).toBe('Claude Code panel account change');
    expect(operationName('account.archive')).toBe('Account folder archive');
    expect(operationName('manual')).toBe('Manual backup');
    expect(operationName('something.else')).toBeUndefined();
  });
});
