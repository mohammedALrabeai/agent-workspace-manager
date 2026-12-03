import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AwmError } from '../../../../src/core/errors';
import type { ReportExportOptions } from '../../../../src/modules/diagnostics/types';
import { COMMANDS } from '../../../../src/shared/ids';
import { describeCheck } from '../../../../src/ui/messages/views';
import { fake, workspace as fakeWorkspace } from '../../../support/vscode-fake';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  NOW,
  accountRecord,
  accountView,
  defaultSettings,
  journal,
  report,
  windowState,
} from './support/fake-services';
import { createHarness, detailOf, spyWarnings, type Harness } from './support/harness';

function exportOptions(h: Harness): ReportExportOptions | undefined {
  return h.services.reportExporter.toMarkdown.mock.calls[0]?.[1];
}

let h: Harness;

beforeEach(() => {
  h = createHarness();
});

describe('diagnostics.run', () => {
  it('runs the checks without account verification and shows them in the view', async () => {
    await h.run(COMMANDS.diagnosticsRun);
    expect(h.services.diagnostics.run).toHaveBeenCalledWith({ includeAccountVerification: false });
    expect(h.views.setDiagnosticsReport).toHaveBeenCalledWith(report());
    expect(h.executed('agentWorkspaceManager.diagnostics.focus')).toHaveLength(1);
    expect(h.lastMessage()).toMatchObject({
      message: 'Diagnostics finished. Errors: 1. Warnings: 1.',
      items: ['Include Account Verification'],
    });
  });

  it('includes the account verification only as an explicit second action', async () => {
    fake.queueAnswers('Include Account Verification');
    await h.run(COMMANDS.diagnosticsRun);
    expect(h.services.diagnostics.run.mock.calls.map((call) => call[0])).toEqual([
      { includeAccountVerification: false },
      { includeAccountVerification: true },
    ]);
    expect(h.views.refreshAccounts).toHaveBeenCalled();
    expect(h.lastMessage()?.items).toEqual([]);
  });

  it('requires a trusted workspace for the account verification', async () => {
    h.services.trusted = false;
    fake.queueAnswers('Include Account Verification');
    await h.run(COMMANDS.diagnosticsRun);
    expect(h.services.diagnostics.run).toHaveBeenCalledTimes(1);
    expect(h.lastMessage()?.message).toContain('Restricted Mode');
  });
});

describe('diagnostics.export', () => {
  it('previews the last report, redacted by default, in an untitled document', async () => {
    h.views.diagnostics = report();
    const documents = vi.spyOn(fakeWorkspace, 'openTextDocument');
    await h.run(COMMANDS.diagnosticsExport);
    expect(h.services.diagnostics.run).not.toHaveBeenCalled();
    const [reportArg, options] = h.services.reportExporter.toMarkdown.mock.calls[0] ?? [];
    expect(reportArg).toEqual(report());
    expect((options as { redact: boolean }).redact).toBe(true);
    expect(documents.mock.calls[0]?.[0]).toEqual({
      language: 'markdown',
      content: '# Diagnostic report\n',
    });
  });

  it('runs the checks first when there is no report and honours the redaction setting', async () => {
    h.services.settings.snapshot = defaultSettings({ redactReports: false });
    await h.run(COMMANDS.diagnosticsExport);
    expect(h.services.diagnostics.run).toHaveBeenCalledWith({ includeAccountVerification: false });
    expect(
      (h.services.reportExporter.toMarkdown.mock.calls[0]?.[1] as { redact: boolean }).redact,
    ).toBe(false);
  });

  it('describes the checks with the same localized texts as the Diagnostics view', async () => {
    h.views.diagnostics = report();
    await h.run(COMMANDS.diagnosticsExport);
    expect(exportOptions(h)?.describe).toBe(describeCheck);
  });

  it('passes the e-mail addresses and organizations of the known accounts for redaction', async () => {
    h.services.accounts.views = [
      accountView(
        accountRecord(ACCOUNT_A, {
          expectedIdentity: { email: 'a@example.com', orgId: 'org-1', orgName: 'Acme' },
        }),
        { identity: { email: ' a@example.com ', orgName: 'Acme' } },
      ),
      accountView(
        accountRecord(ACCOUNT_B, {
          lastVerification: {
            at: NOW,
            outcome: 'authenticated',
            identity: { email: 'b@example.org', orgName: 'Beta' },
          },
        }),
        {
          lastVerification: { at: NOW, outcome: 'mismatch', identity: { email: 'c@example.net' } },
        },
      ),
    ];
    h.views.diagnostics = report();
    await h.run(COMMANDS.diagnosticsExport);
    expect(exportOptions(h)).toMatchObject({ redact: true });
    expect(exportOptions(h)?.secrets).toEqual([
      'a@example.com',
      'Acme',
      'org-1',
      'c@example.net',
      'b@example.org',
      'Beta',
    ]);
  });

  it('skips the identity lookup for unredacted reports', async () => {
    h.services.settings.snapshot = defaultSettings({ redactReports: false });
    h.views.diagnostics = report();
    await h.run(COMMANDS.diagnosticsExport);
    expect(exportOptions(h)).not.toHaveProperty('secrets');
    expect(h.services.accounts.list).not.toHaveBeenCalled();
  });

  it('still exports when the accounts cannot be read (the checks never report identities)', async () => {
    h.services.accounts.list.mockRejectedValueOnce(new AwmError('AWM-FS-002'));
    h.views.diagnostics = report();
    const documents = vi.spyOn(fakeWorkspace, 'openTextDocument');
    await h.run(COMMANDS.diagnosticsExport);
    expect(exportOptions(h)?.secrets).toEqual([]);
    expect(documents).toHaveBeenCalledTimes(1);
    expect(h.messages()).toEqual([]);
    expect(
      h.services.logSink.lines.some((line) =>
        line.line.includes('Account identities are not available'),
      ),
    ).toBe(true);
  });
});

describe('diagnostics.restoreSafeConfiguration', () => {
  it('lists the actions and does nothing without confirmation', async () => {
    const warnings = spyWarnings();
    await h.run(COMMANDS.diagnosticsRestoreSafeConfiguration);
    const detail = detailOf(warnings);
    expect(detail).toContain('1. Stop applying an account to the terminals of this window.');
    expect(detail).toContain('2. Restore the Claude Code panel setting');
    expect(detail).toContain('3. Look for interrupted operations');
    expect(detail).toContain('no account is signed out');
    expect(h.services.windowAccount.clear).not.toHaveBeenCalled();
  });

  it('clears the terminal environment and keeps a panel value it did not set', async () => {
    h.services.windowAccount.current = windowState({ phase: 'active', selectedAccountId: 'x' });
    fake.queueAnswers('Restore Safe Configuration');
    await h.run(COMMANDS.diagnosticsRestoreSafeConfiguration);
    expect(h.services.windowAccount.clear).toHaveBeenCalled();
    expect(h.services.panelAccount.restorePrevious).not.toHaveBeenCalled();
    expect(h.lastMessage()).toMatchObject({
      message: 'A safe configuration was restored.',
      items: [],
    });
  });

  it('restores the panel value it set and offers a reload', async () => {
    h.services.panelAccount.panelState = { source: 'profile-setting', appliedByExtension: true };
    fake.queueAnswers('Restore Safe Configuration', 'Reload Window');
    await h.run(COMMANDS.diagnosticsRestoreSafeConfiguration);
    expect(h.services.panelAccount.restorePrevious).toHaveBeenCalled();
    expect(h.executed('workbench.action.reloadWindow')).toHaveLength(1);
  });

  it('offers recovery when interrupted operations exist', async () => {
    h.services.transactions.incomplete = [journal()];
    fake.queueAnswers('Restore Safe Configuration', 'Recover…');
    await h.run(COMMANDS.diagnosticsRestoreSafeConfiguration);
    expect(h.messages()[1]).toMatchObject({
      message: 'A safe configuration was restored. Interrupted operations were found.',
    });
    expect(h.executed(COMMANDS.recoveryRecover)).toHaveLength(1);
  });

  it('continues after a failed step and reports a partial result', async () => {
    h.services.windowAccount.clear.mockRejectedValueOnce(new AwmError('AWM-FS-003'));
    h.services.panelAccount.panelState = { source: 'profile-setting', appliedByExtension: true };
    fake.queueAnswers('Restore Safe Configuration');
    await h.run(COMMANDS.diagnosticsRestoreSafeConfiguration);
    expect(h.services.panelAccount.restorePrevious).toHaveBeenCalled();
    expect(h.lastMessage()).toMatchObject({ level: 'warning', items: ['Show Logs'] });
    expect(h.services.logSink.lines.some((line) => line.line.includes('step=terminals'))).toBe(
      true,
    );
  });
});
