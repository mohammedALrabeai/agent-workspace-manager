/**
 * What the window-account status bar item shows (UX_GUIDELINES.md §2): text, Markdown tooltip,
 * background and accessible label, derived purely from the window state and the account views.
 *
 *  - Text: `$(account) <label>` + state suffix (`· verify`, `· reload`, `$(warning)`, `$(sync~spin)`),
 *    or `$(account) No account`.
 *  - Background: `statusBarItem.warningBackground` only for conflicts, errors and an unavailable
 *    account; never for normal states.
 *  - Tooltip: selected account, verification, terminal and panel state (the panel is at best
 *    "applied, not verified"; ADR-0007/0010), conflicts, identity only when the user enabled it,
 *    command links (Switch, Verify, Diagnostics) and the one-line legal notice.
 */
import type * as vscode from 'vscode';

import type { AccountView } from '../../modules/accounts/types';
import type { PanelAccountState, WindowAccountState } from '../../modules/switching/types';
import { isUuid } from '../../shared/clock';
import { COMMANDS } from '../../shared/ids';
import * as msg from '../messages/views';
import {
  TooltipBuilder,
  escapeIcons,
  plainText,
  type CommandLink,
  type TimeFormatter,
} from '../views/format';

export const WARNING_BACKGROUND = 'statusBarItem.warningBackground';

/** Error codes meaning the account selected for (or assigned to) the window no longer exists. */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set(['AWM-CFG-006', 'AWM-CFG-007']);
const MISMATCH_CODE = 'AWM-AUTH-002';

export interface StatusInput {
  readonly state: WindowAccountState;
  /** Managed accounts; undefined when they could not be read. */
  readonly accounts: readonly AccountView[] | undefined;
  readonly showIdentity: boolean;
  /** Home-relative display of a path ("~/…"). */
  readonly displayPath: (path: string) => string;
}

export interface StatusPresentation {
  readonly kind: msg.StatusKind;
  readonly text: string;
  readonly tooltip: vscode.MarkdownString;
  readonly backgroundColorId: typeof WARNING_BACKGROUND | undefined;
  readonly accessibilityLabel: string;
}

function terminalTarget(
  state: WindowAccountState,
): WindowAccountState['targets'][number] | undefined {
  return state.targets.find((target) => target.target === 'terminal');
}

function selectedView(input: StatusInput): AccountView | undefined {
  const id = input.state.selectedAccountId;
  return id === undefined ? undefined : input.accounts?.find((view) => view.record.id === id);
}

/** The selected account was removed, or the window's binding points to a missing account. */
function isUnavailable(input: StatusInput, selectedAccountId: string): boolean {
  const errorCode = terminalTarget(input.state)?.errorCode;
  if (errorCode !== undefined && UNAVAILABLE_CODES.has(errorCode)) return true;
  return (
    input.accounts !== undefined &&
    !input.accounts.some((view) => view.record.id === selectedAccountId)
  );
}

function isMismatch(input: StatusInput): boolean {
  return (
    selectedView(input)?.health === 'mismatch' ||
    terminalTarget(input.state)?.errorCode === MISMATCH_CODE
  );
}

/** The window phase refined with account facts (mismatch, unavailable account). */
export function statusKind(input: StatusInput): msg.StatusKind {
  const { phase, selectedAccountId } = input.state;
  if (selectedAccountId === undefined) {
    if (phase === 'conflict') return 'no-account-conflict';
    if (phase === 'error') return 'no-account-error';
    return 'no-account';
  }
  if (phase === 'no-account') return 'no-account';
  if (phase === 'switching') return 'switching';
  if (isUnavailable(input, selectedAccountId)) return 'unavailable';
  if (phase === 'conflict') return 'conflict';
  if (isMismatch(input)) return 'mismatch';
  return phase;
}

function needsWarningBackground(input: StatusInput, kind: msg.StatusKind): boolean {
  return (
    input.state.phase === 'conflict' || input.state.phase === 'error' || kind === 'unavailable'
  );
}

function hasAccount(kind: msg.StatusKind): boolean {
  return kind !== 'no-account' && kind !== 'no-account-conflict' && kind !== 'no-account-error';
}

function accountLabel(input: StatusInput): string {
  const label = input.state.selectedLabel ?? selectedView(input)?.record.label;
  return plainText(label ?? msg.unknownAccount());
}

export function presentStatus(input: StatusInput, time: TimeFormatter): StatusPresentation {
  const kind = statusKind(input);
  const label = accountLabel(input);
  const verifiedAgo = kind === 'active' ? time.relativeTime(input.state.verifiedAt) : undefined;
  return {
    kind,
    text: msg.statusText(kind, escapeIcons(label)),
    tooltip: statusTooltip(input, kind, label, time),
    backgroundColorId: needsWarningBackground(input, kind) ? WARNING_BACKGROUND : undefined,
    accessibilityLabel: msg.statusAccessibility(kind, label, verifiedAgo),
  };
}

function statusTooltip(
  input: StatusInput,
  kind: msg.StatusKind,
  label: string,
  time: TimeFormatter,
): vscode.MarkdownString {
  const { state } = input;
  const builder = new TooltipBuilder().title(msg.statusTitle());
  const withAccount = hasAccount(kind);
  if (withAccount) builder.line(msg.statusAccountLine(label));
  builder.line(
    msg.statusLine(kind, time.relativeTime(state.verifiedAt), time.absoluteTime(state.verifiedAt)),
  );
  if (withAccount && state.source !== undefined) builder.line(msg.statusSourceLine(state.source));
  if (withAccount) builder.line(terminalLine(state, time));
  builder.line(panelLine(state.panel, input.accounts, input.displayPath));
  if (state.conflicts.length > 0) {
    builder
      .line(msg.statusConflictsHeading())
      .bullets(
        state.conflicts.map((conflict) => msg.conflictText(conflict.kind, conflict.subject)),
      );
  }
  const identity = selectedView(input)?.identity;
  if (input.showIdentity && identity !== undefined) {
    builder.line(msg.statusIdentityLine(identity));
  }
  return builder
    .separator()
    .links(statusLinks(state.selectedAccountId, kind))
    .separator()
    .line(msg.legalOneLine())
    .build();
}

function terminalLine(state: WindowAccountState, time: TimeFormatter): string {
  const terminal = terminalTarget(state);
  if (terminal === undefined) return msg.statusTerminalLine('not-applied');
  return msg.statusTerminalLine(terminal.verification, time.relativeTime(terminal.at));
}

/** Who the official panel follows; "applied" at best, never "verified" (ADR-0007). */
export function panelLine(
  panel: PanelAccountState,
  accounts: readonly AccountView[] | undefined,
  displayPath: (path: string) => string,
): string {
  if (panel.source === 'unavailable') return msg.statusPanelLine('unavailable', '');
  if (panel.invalidValue !== undefined) return msg.statusPanelLine('invalid', '');
  const account = panelAccountName(panel, accounts, displayPath);
  switch (panel.source) {
    case 'profile-setting':
      return msg.statusPanelLine(
        panel.appliedByExtension ? 'applied-by-extension' : 'profile-setting',
        account,
      );
    case 'inherited-environment':
      return msg.statusPanelLine('inherited-environment', account);
    case 'default':
      return msg.statusPanelLine('default', account);
  }
}

function panelAccountName(
  panel: PanelAccountState,
  accounts: readonly AccountView[] | undefined,
  displayPath: (path: string) => string,
): string {
  const managed = accounts?.find((view) => view.record.id === panel.accountId);
  if (managed !== undefined) return plainText(managed.record.label);
  if (panel.configDir !== undefined && panel.configDir.trim() !== '') {
    return plainText(displayPath(panel.configDir));
  }
  return msg.panelDefaultAccountName();
}

function statusLinks(selectedAccountId: string | undefined, kind: msg.StatusKind): CommandLink[] {
  const links: CommandLink[] = [{ label: msg.statusLinkSwitch(), command: COMMANDS.switchAccount }];
  if (
    selectedAccountId !== undefined &&
    isUuid(selectedAccountId) &&
    hasAccount(kind) &&
    kind !== 'unavailable'
  ) {
    links.push({
      label: msg.statusLinkVerify(),
      command: COMMANDS.accountsVerify,
      args: [{ kind: 'account', accountId: selectedAccountId }],
    });
  }
  links.push({ label: msg.statusLinkDiagnostics(), command: COMMANDS.diagnosticsRun });
  return links;
}
