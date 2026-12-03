import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import type { AccountView } from '../../../../src/modules/accounts/types';
import type { WindowAccountState } from '../../../../src/modules/switching/types';
import { COMMANDS } from '../../../../src/shared/ids';
import {
  WARNING_BACKGROUND,
  panelLine,
  presentStatus,
  statusKind,
  type StatusInput,
} from '../../../../src/ui/status-bar/status-presentation';
import { TimeFormatter } from '../../../../src/ui/views/format';
import { fixedClock } from '../../../support/fakes';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  HOME,
  NOW,
  StubPaths,
  accountRecord,
  accountView,
  minutesAgo,
  windowState,
} from '../views/support/ui-services';

const time = new TimeFormatter('en', fixedClock(NOW));
const paths = new StubPaths();
const CLIENT_A = accountView(accountRecord(ACCOUNT_A, 'Client A'), { health: 'connected' });

function input(
  state: Partial<WindowAccountState>,
  overrides: Partial<StatusInput> = {},
): StatusInput {
  return {
    state: windowState({ selectedAccountId: ACCOUNT_A, selectedLabel: 'Client A', ...state }),
    accounts: [CLIENT_A],
    showIdentity: false,
    displayPath: (path) => paths.toDisplayPath(path),
    ...overrides,
  };
}

function tooltip(status: StatusInput): vscode.MarkdownString {
  return presentStatus(status, time).tooltip;
}

describe('status bar states (UX_GUIDELINES §2)', () => {
  it.each([
    [
      'no account',
      input({ phase: 'no-account', selectedAccountId: undefined, selectedLabel: undefined }),
      '$(account) No account',
      undefined,
      'Claude Code account for this window: none selected.',
    ],
    [
      'conflict without account',
      input({
        phase: 'conflict',
        selectedAccountId: undefined,
        selectedLabel: undefined,
        conflicts: [{ kind: 'secure-storage-redirect' }],
      }),
      '$(account) No account $(warning)',
      WARNING_BACKGROUND,
      'Claude Code account for this window: none selected, conflict detected.',
    ],
    [
      'error without account',
      input({ phase: 'error', selectedAccountId: undefined, selectedLabel: undefined }),
      '$(account) No account $(warning)',
      WARNING_BACKGROUND,
      'Claude Code account for this window: none selected, error.',
    ],
    [
      'switching',
      input({ phase: 'switching' }),
      '$(account) Client A $(sync~spin)',
      undefined,
      'Claude Code account for this window: switching to Client A.',
    ],
    [
      'reload required',
      input({ phase: 'reload-required' }),
      '$(account) Client A · reload',
      undefined,
      'Claude Code account for this window: Client A, reload required.',
    ],
    [
      'verification required',
      input({ phase: 'verification-required' }),
      '$(account) Client A · verify',
      undefined,
      'Claude Code account for this window: Client A, verification required.',
    ],
    [
      'active',
      input({ phase: 'active', verifiedAt: minutesAgo(120) }),
      '$(account) Client A',
      undefined,
      'Claude Code account for this window: Client A, verified 2 hours ago.',
    ],
    [
      'active without time',
      input({ phase: 'active' }),
      '$(account) Client A',
      undefined,
      'Claude Code account for this window: Client A, verified.',
    ],
    [
      'conflict',
      input({ phase: 'conflict', conflicts: [{ kind: 'panel-mismatch' }] }),
      '$(account) Client A $(warning)',
      WARNING_BACKGROUND,
      'Claude Code account for this window: Client A, conflict detected.',
    ],
    [
      'error',
      input({ phase: 'error' }),
      '$(account) Client A $(warning)',
      WARNING_BACKGROUND,
      'Claude Code account for this window: Client A, error.',
    ],
    [
      'mismatch while active',
      input({ phase: 'active' }, { accounts: [{ ...CLIENT_A, health: 'mismatch' }] }),
      '$(account) Client A $(warning)',
      undefined,
      'Claude Code account for this window: Client A, a different account is signed in.',
    ],
    [
      'mismatch reported by the terminal target',
      input({
        phase: 'error',
        targets: [{ target: 'terminal', verification: 'failed', errorCode: 'AWM-AUTH-002' }],
      }),
      '$(account) Client A $(warning)',
      WARNING_BACKGROUND,
      'Claude Code account for this window: Client A, a different account is signed in.',
    ],
    [
      'account removed from the manager',
      input({ phase: 'active' }, { accounts: [] }),
      '$(account) Client A $(warning)',
      WARNING_BACKGROUND,
      'Claude Code account for this window: Client A, not available.',
    ],
    [
      'binding to an unavailable account',
      input({
        phase: 'verification-required',
        targets: [{ target: 'terminal', verification: 'not-applied', errorCode: 'AWM-CFG-007' }],
      }),
      '$(account) Client A $(warning)',
      WARNING_BACKGROUND,
      'Claude Code account for this window: Client A, not available.',
    ],
  ])('%s', (_name, status, text, background, accessibility) => {
    const presentation = presentStatus(status, time);
    expect(presentation.text).toBe(text);
    expect(presentation.backgroundColorId).toBe(background);
    expect(presentation.accessibilityLabel).toBe(accessibility);
  });

  it('does not call an account unavailable when the accounts could not be read', () => {
    expect(statusKind(input({ phase: 'active' }, { accounts: undefined }))).toBe('active');
  });

  it('treats a window without selected account as no account', () => {
    expect(
      statusKind(input({ phase: 'verification-required', selectedAccountId: undefined })),
    ).toBe('no-account');
    expect(statusKind(input({ phase: 'no-account' }))).toBe('no-account');
  });

  it('explains conflicts found while no account is selected', () => {
    const value = tooltip(
      input({
        phase: 'conflict',
        selectedAccountId: undefined,
        conflicts: [{ kind: 'credential-environment', subject: 'ANTHROPIC_API_KEY' }],
      }),
    ).value;
    expect(value).toContain('No account is selected for this window, and a conflicting');
    expect(value).toContain('ANTHROPIC\\_API\\_KEY');
    expect(value).not.toContain('Terminals\\:');
    expect(value).not.toContain('accounts.verify');
  });

  it('shows icon syntax and control characters in labels literally', () => {
    const presentation = presentStatus(
      input({ phase: 'active', selectedLabel: `$(bug) Evil${String.fromCharCode(0x202e)}` }),
      time,
    );
    expect(presentation.text).toBe('$(account) \\$(bug) Evil');
    expect(presentation.accessibilityLabel).toContain('$(bug) Evil,');
  });

  it('falls back to the account label, then to "Unknown account"', () => {
    expect(presentStatus(input({ phase: 'active', selectedLabel: undefined }), time).text).toBe(
      '$(account) Client A',
    );
    expect(
      presentStatus(
        input({ phase: 'switching', selectedLabel: undefined }, { accounts: undefined }),
        time,
      ).text,
    ).toBe('$(account) Unknown account $(sync~spin)');
  });
});

describe('status bar tooltip', () => {
  it('describes the active window account with terminal and panel state, links and notice', () => {
    const markdown = tooltip(
      input({
        phase: 'active',
        source: 'workspace-binding',
        verifiedAt: minutesAgo(120),
        targets: [{ target: 'terminal', verification: 'verified', at: minutesAgo(120) }],
        panel: { source: 'profile-setting', accountId: ACCOUNT_A, appliedByExtension: true },
      }),
    );
    const value = markdown.value;
    expect(value).toContain('**Claude Code account for this window**');
    expect(value).toContain('Account\\: Client A');
    expect(value).toContain('Verified 2 hours ago \\(');
    expect(value).toContain('Assigned to this workspace\\.');
    expect(value).toContain('Terminals\\: verified 2 hours ago\\.');
    expect(value).toContain(
      'Claude Code panel\\: Client A \\(applied by Agent Workspace Manager, not verified\\)\\.',
    );
    expect(value).toContain('[Switch account](command:agentWorkspaceManager.switchAccount)');
    expect(value).toContain(
      `[Verify](command:agentWorkspaceManager.accounts.verify?${encodeURIComponent(
        JSON.stringify([{ kind: 'account', accountId: ACCOUNT_A }]),
      )})`,
    );
    expect(value).toContain('[Run diagnostics](command:agentWorkspaceManager.diagnostics.run)');
    expect(value).toContain(
      'Independent extension by Intshar Marketing Agency\\. Not affiliated with or endorsed by Anthropic or Microsoft\\.',
    );
    expect(markdown.isTrusted).toEqual({
      enabledCommands: [COMMANDS.switchAccount, COMMANDS.accountsVerify, COMMANDS.diagnosticsRun],
    });
    expect(value).not.toContain('Signed in as');
  });

  it('lists conflicts with escaped subjects', () => {
    const value = tooltip(
      input({
        phase: 'conflict',
        conflicts: [
          { kind: 'credential-environment', subject: 'ANTHROPIC_API_KEY' },
          { kind: 'terminal-setting-config-dir', subject: '[x](command:y)' },
        ],
      }),
    ).value;
    expect(value).toContain('Conflicts\\:');
    expect(value).toContain(
      '- The environment variable ANTHROPIC\\_API\\_KEY overrides the sign\\-in of every account\\.',
    );
    expect(value).toContain('- \\[x\\]\\(command\\:y\\) sets CLAUDE\\_CONFIG\\_DIR');
  });

  it('shows the identity only when the setting allows it', () => {
    const withIdentity = { ...CLIENT_A, identity: { email: 'jane@example.com', orgName: 'Acme' } };
    expect(
      tooltip(input({ phase: 'active' }, { accounts: [withIdentity], showIdentity: false })).value,
    ).not.toContain('jane');
    expect(
      tooltip(input({ phase: 'active' }, { accounts: [withIdentity], showIdentity: true })).value,
    ).toContain('Signed in as jane@example\\.com \\(Acme\\)\\.');
    expect(tooltip(input({ phase: 'active' }, { showIdentity: true })).value).not.toContain(
      'Signed in',
    );
  });

  it('offers no Verify link without a usable account', () => {
    const none = tooltip(
      input({ phase: 'no-account', selectedAccountId: undefined, selectedLabel: undefined }),
    );
    expect(none.value).toContain('No account is selected for this window\\.');
    expect(none.value).not.toContain('accounts.verify');
    expect(none.value).not.toContain('Account\\:');
    expect(none.value).not.toContain('Terminals\\:');
    const unavailable = tooltip(input({ phase: 'active' }, { accounts: [] }));
    expect(unavailable.value).not.toContain('accounts.verify');
    const malformed = tooltip(
      input({ phase: 'active', selectedAccountId: 'not-a-uuid' }, { accounts: undefined }),
    );
    expect(malformed.value).not.toContain('accounts.verify');
  });

  it('describes every terminal verification state', () => {
    const line = (state: Partial<WindowAccountState>): string =>
      tooltip(input({ phase: 'verification-required', ...state })).value;
    expect(line({})).toContain('Terminals\\: not applied\\.');
    expect(line({ targets: [{ target: 'terminal', verification: 'unverified' }] })).toContain(
      'Terminals\\: applied, not verified yet\\.',
    );
    expect(line({ targets: [{ target: 'gui-profile', verification: 'unverifiable' }] })).toContain(
      'Terminals\\: not applied\\.',
    );
    expect(line({ targets: [{ target: 'terminal', verification: 'verified' }] })).toContain(
      'Terminals\\: verified\\.',
    );
  });

  it('names the source of a manual or default selection', () => {
    expect(tooltip(input({ phase: 'active', source: 'manual' })).value).toContain(
      'Chosen for this window\\.',
    );
    expect(tooltip(input({ phase: 'active', source: 'default-account' })).value).toContain(
      'Used as the default account\\.',
    );
  });
});

describe('panelLine', () => {
  const accounts: AccountView[] = [CLIENT_A];
  const display = (path: string): string => paths.toDisplayPath(path);

  it('never claims the panel account is verified (ADR-0007)', () => {
    expect(panelLine({ source: 'unavailable', appliedByExtension: false }, accounts, display)).toBe(
      'Claude Code panel: not available in this window.',
    );
    expect(
      panelLine(
        { source: 'profile-setting', appliedByExtension: false, invalidValue: 'relative' },
        accounts,
        display,
      ),
    ).toBe(
      'Claude Code panel: your settings contain an unusable CLAUDE_CONFIG_DIR value, which is ignored.',
    );
    expect(
      panelLine(
        {
          source: 'profile-setting',
          appliedByExtension: false,
          configDir: `${HOME}/.claude-clients/other`,
        },
        accounts,
        display,
      ),
    ).toBe('Claude Code panel: ~/.claude-clients/other (from your user settings, not verified).');
    expect(
      panelLine(
        { source: 'inherited-environment', appliedByExtension: false, accountId: ACCOUNT_A },
        accounts,
        display,
      ),
    ).toBe(
      'Claude Code panel: Client A (inherited from the environment VS Code started with, not verified).',
    );
    expect(panelLine({ source: 'default', appliedByExtension: false }, undefined, display)).toBe(
      'Claude Code panel: default account (default folder, not verified).',
    );
    expect(
      panelLine(
        { source: 'default', appliedByExtension: false, accountId: ACCOUNT_B, configDir: ' ' },
        accounts,
        display,
      ),
    ).toBe('Claude Code panel: default account (default folder, not verified).');
  });
});
