/**
 * The contextValue flags rendered by the providers must drive the package.json menus as documented
 * (UX_GUIDELINES.md §2): the `view/item/context` when-clauses are evaluated against real items.
 */
import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import { COMMANDS, VIEWS } from '../../../../src/shared/ids';
import { AccountsProvider } from '../../../../src/ui/views/accounts-provider';
import { TimeFormatter } from '../../../../src/ui/views/format';
import type { BindingGroupNode, SessionGroupNode } from '../../../../src/ui/views/nodes';
import { SessionFilterStore } from '../../../../src/ui/views/session-filter';
import { SessionsProvider } from '../../../../src/ui/views/sessions-provider';
import { WorkspacesProvider } from '../../../../src/ui/views/workspaces-provider';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  BINDING_1,
  BINDING_2,
  SESSION_1,
  SESSION_2,
  SESSION_3,
  accountRecord,
  accountView,
  bindingRecord,
  bindingView,
  createUiHarness,
  listResult,
  sessionSummary,
  windowState,
  withOwner,
  type UiHarness,
} from './support/ui-services';

interface MenuEntry {
  readonly command: string;
  readonly when: string;
  readonly group?: string;
}

const manifest = JSON.parse(
  readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'),
) as { contributes: { menus: { 'view/item/context': MenuEntry[] } } };
const ITEM_MENUS = manifest.contributes.menus['view/item/context'];

function holds(term: string, view: string, viewItem: string | undefined): boolean {
  const viewMatch = /^view == (\S+)$/.exec(term);
  if (viewMatch) return viewMatch[1] === view;
  const positive = /^viewItem =~ \/(.*)\/$/.exec(term);
  if (positive) return viewItem !== undefined && new RegExp(positive[1] ?? '').test(viewItem);
  const negative = /^!\(viewItem =~ \/(.*)\/\)$/.exec(term);
  if (negative) return viewItem === undefined || !new RegExp(negative[1] ?? '').test(viewItem);
  throw new Error(`Unsupported when-clause term: ${term}`);
}

/** Menu entries ("command@group") shown for an item of a view. */
function menuFor(view: string, viewItem: string | undefined): string[] {
  return ITEM_MENUS.filter((entry) =>
    entry.when.split('&&').every((term) => holds(term.trim(), view, viewItem)),
  ).map((entry) => `${entry.command}@${entry.group ?? ''}`);
}

function commands(view: string, viewItem: string | undefined): Set<string> {
  return new Set(menuFor(view, viewItem).map((entry) => entry.split('@')[0] ?? ''));
}

let harness: UiHarness;

beforeEach(() => {
  harness = createUiHarness();
});

describe('Accounts view menus', () => {
  async function contextValues(): Promise<string[]> {
    const provider = new AccountsProvider(harness.services, new TimeFormatter('en', harness.clock));
    const nodes = await provider.getChildren();
    return nodes.map((node) => provider.getTreeItem(node).contextValue ?? '');
  }

  it('offers inline Sign in only to signed-out accounts and hides Set default for the default', async () => {
    harness.accounts.views = [
      accountView(accountRecord(ACCOUNT_A, 'A'), { health: 'connected', isDefault: true }),
      accountView(accountRecord(ACCOUNT_B, 'B', { managedDirectory: false }), {
        health: 'expired',
      }),
    ];
    const [verifiedDefault, expiredImported] = await contextValues();
    const view = VIEWS.accounts;
    expect(menuFor(view, verifiedDefault)).toContain(`${COMMANDS.accountsVerify}@inline@1`);
    expect(menuFor(view, verifiedDefault)).not.toContain(`${COMMANDS.accountsSignIn}@inline@2`);
    expect(menuFor(view, expiredImported)).toContain(`${COMMANDS.accountsSignIn}@inline@2`);
    expect(commands(view, verifiedDefault).has(COMMANDS.accountsSetDefault)).toBe(false);
    expect(commands(view, expiredImported).has(COMMANDS.accountsSetDefault)).toBe(true);
    expect(commands(view, verifiedDefault).has(COMMANDS.accountsArchiveFolder)).toBe(true);
    expect(commands(view, expiredImported).has(COMMANDS.accountsArchiveFolder)).toBe(false);
    for (const value of [verifiedDefault, expiredImported]) {
      for (const command of [
        COMMANDS.switchAccount,
        COMMANDS.openClaudeTerminal,
        COMMANDS.accountsShowDetails,
        COMMANDS.accountsRename,
        COMMANDS.accountsSetColor,
        COMMANDS.accountsRevealFolder,
        COMMANDS.accountsRemove,
      ]) {
        expect(commands(view, value).has(command)).toBe(true);
      }
    }
  });
});

describe('Workspaces view menus', () => {
  it('offers Relink for missing folders and Open only for other existing workspaces', async () => {
    const current = bindingRecord(BINDING_1, 'app', ACCOUNT_A);
    harness.bindings.views = [
      bindingView(current, { isCurrent: true }),
      bindingView(bindingRecord(BINDING_2, 'moved', ACCOUNT_A), { pathExists: false }),
      bindingView(bindingRecord('00000000-0000-4000-9000-000000000003', 'other', ACCOUNT_A)),
    ];
    harness.bindings.resolution = { status: 'bound', binding: current, via: 'exact' };
    const provider = new WorkspacesProvider(
      harness.services,
      new TimeFormatter('en', harness.clock),
    );
    const [currentGroup, all] = (await provider.getChildren()) as BindingGroupNode[];
    const values = (await provider.getChildren(all)).map(
      (node) => provider.getTreeItem(node).contextValue ?? '',
    );
    const [appValue, movedValue, otherValue] = values;
    const view = VIEWS.workspaces;
    expect(commands(view, appValue).has(COMMANDS.workspacesOpenWorkspace)).toBe(false);
    expect(commands(view, movedValue).has(COMMANDS.workspacesRelink)).toBe(true);
    expect(commands(view, movedValue).has(COMMANDS.workspacesOpenWorkspace)).toBe(false);
    expect(commands(view, otherValue).has(COMMANDS.workspacesOpenWorkspace)).toBe(true);
    expect(commands(view, otherValue).has(COMMANDS.workspacesRelink)).toBe(false);
    for (const value of values) {
      expect(menuFor(view, value)).toContain(`${COMMANDS.workspacesChangeBinding}@inline@1`);
      expect(commands(view, value).has(COMMANDS.workspacesRemoveBinding)).toBe(true);
    }
    const groupValue = provider.getTreeItem(currentGroup!).contextValue;
    expect(menuFor(view, groupValue)).toEqual([]);
  });
});

describe('Sessions view menus', () => {
  it('offers Resume only for own healthy sessions and imports only for unrestricted healthy ones', async () => {
    harness.windowAccount.current = windowState({ phase: 'active', selectedAccountId: ACCOUNT_A });
    harness.history.shared = [ACCOUNT_B];
    harness.sessions.results.set(
      ACCOUNT_A,
      listResult(ACCOUNT_A, [
        sessionSummary(SESSION_1, { title: 'own' }),
        sessionSummary(SESSION_2, { title: 'broken', health: 'corrupted' }),
        withOwner(sessionSummary(SESSION_3, { title: 'restricted' }), { restricted: ['ldr'] }),
      ]),
    );
    harness.sessions.results.set(ACCOUNT_B, listResult(ACCOUNT_B, [sessionSummary(SESSION_1)]));
    const provider = new SessionsProvider(
      harness.services,
      new SessionFilterStore(harness.memento),
      new TimeFormatter('en', harness.clock),
    );
    const [own, shared] = (await provider.getChildren()) as SessionGroupNode[];
    const valueOf = (title: string, items: vscode.TreeItem[]): string =>
      items.find((entry) => entry.label === title)?.contextValue ?? '';
    const ownItems = (await provider.getChildren(own)).map((node) => provider.getTreeItem(node));
    const [foreign] = (await provider.getChildren(shared)).map((node) =>
      provider.getTreeItem(node),
    );
    const view = VIEWS.sessions;

    const healthy = valueOf('own', ownItems);
    expect(menuFor(view, healthy)).toContain(`${COMMANDS.sessionsResume}@inline@1`);
    expect(commands(view, healthy)).toEqual(
      new Set([
        COMMANDS.sessionsResume,
        COMMANDS.sessionsContinueInAccount,
        COMMANDS.sessionsImportCopy,
        COMMANDS.sessionsCopyId,
        COMMANDS.sessionsRevealFile,
      ]),
    );
    expect(commands(view, valueOf('broken', ownItems))).toEqual(
      new Set([COMMANDS.sessionsCopyId, COMMANDS.sessionsRevealFile]),
    );
    expect(commands(view, valueOf('restricted', ownItems))).toEqual(
      new Set([COMMANDS.sessionsResume, COMMANDS.sessionsCopyId, COMMANDS.sessionsRevealFile]),
    );
    expect(commands(view, foreign?.contextValue)).toEqual(
      new Set([
        COMMANDS.sessionsContinueInAccount,
        COMMANDS.sessionsImportCopy,
        COMMANDS.sessionsCopyId,
        COMMANDS.sessionsRevealFile,
      ]),
    );
    expect(menuFor(view, provider.getTreeItem(own!).contextValue)).toEqual([]);
  });
});

describe('when-clause evaluation used by these tests', () => {
  it('rejects terms it does not understand', () => {
    expect(() => holds('viewItem == awm.account', VIEWS.accounts, 'awm.account')).toThrow(
      /Unsupported/,
    );
  });

  it('treats items without contextValue as matching no item menu', () => {
    expect(menuFor(VIEWS.sessions, undefined)).toEqual([]);
  });
});
