/**
 * History checks (HISTORY_SHARING_SPECIFICATION; ADR-0011; SESSION_MANAGEMENT_SPECIFICATION §2):
 *  - the sharing policy that applies to this workspace (isolated by default; global sharing mixes the
 *    history of every project of the selected accounts);
 *  - each account's transcript retention (Claude Code deletes old transcripts without warning);
 *  - links below the window account's `projects/` folder, which Claude Code refuses or skips and which this
 *    extension never follows (entries are only lstat'ed; nothing is read or changed).
 */
import * as nodePath from 'node:path';

import type { FileStat } from '../../../infrastructure/fs/types';
import type { AccountView } from '../../accounts/types';
import {
  accountParams,
  outcome,
  type CheckContext,
  type CheckDefinition,
  type CheckOutcome,
} from '../context';

/** At most this many entries of `projects/` are inspected (the result says when it was cut). */
export const MAX_LINK_SCAN_ENTRIES = 2000;
/** lstat calls in flight at once while scanning. */
const LINK_SCAN_CONCURRENCY = 32;

const historyPolicy: CheckDefinition = {
  id: 'history.policy',
  category: 'history',
  async run(context) {
    const identity = await context.identity();
    if (!identity.bindable) return [];
    const policy = await context.deps.history.policyFor({ key: identity.key, path: identity.path });
    switch (policy.mode) {
      case 'isolated':
        return [outcome('ok', { mode: policy.mode })];
      case 'per-project':
        return [outcome('info', { mode: policy.mode, accounts: policy.grant?.accountIds.length })];
      case 'global':
        // Advanced: every project's history of the selected accounts is visible across them.
        return [
          outcome('warning', { mode: policy.mode, accounts: policy.grant?.accountIds.length }),
        ];
    }
  },
};

/** Retention per account: short periods are warnings (Claude Code deletes transcripts silently). */
const historyRetention: CheckDefinition = {
  id: 'history.retention',
  category: 'history',
  async run(context) {
    const views = await context.accounts();
    if (views.length === 0) return [];
    const infos = await context.deps.history.retention(views.map((view) => view.record.id));
    const byAccount = new Map(infos.map((info) => [info.accountId, info]));
    return views.flatMap((view): CheckOutcome[] => {
      const info = byAccount.get(view.record.id);
      if (info === undefined) return [];
      const params = {
        ...accountParams(view),
        days: info.cleanupPeriodDays,
        assumedDefault: info.assumedDefault,
        warning: info.warning,
      };
      switch (info.warning) {
        case 'short':
          return [outcome('warning', params)];
        case 'unreadable':
          return [outcome('info', params)];
        case undefined:
          return [outcome('ok', params)];
      }
    });
  },
};

interface WindowAccount {
  readonly view: AccountView;
  readonly source: 'workspace-binding' | 'default-account';
}

/** The account this window uses without a manual choice: the workspace binding, else the default. */
async function windowAccount(context: CheckContext): Promise<WindowAccount | undefined> {
  const views = await context.accounts();
  const resolution = await context.resolution();
  if (resolution.status === 'bound') {
    const bound = views.find((view) => view.record.id === resolution.binding.accountId);
    if (bound !== undefined) return { view: bound, source: 'workspace-binding' };
  }
  const fallback = views.find((view) => view.isDefault);
  return fallback === undefined ? undefined : { view: fallback, source: 'default-account' };
}

function isLink(type: FileStat['type']): boolean {
  return type === 'symlink' || type === 'junction';
}

interface LinkScan {
  readonly links: number;
  readonly unreadable: number;
}

async function scanForLinks(
  context: CheckContext,
  projectsDir: string,
  names: readonly string[],
): Promise<LinkScan> {
  const lib = context.platformId === 'win32' ? nodePath.win32 : nodePath.posix;
  let links = 0;
  let unreadable = 0;
  for (let start = 0; start < names.length; start += LINK_SCAN_CONCURRENCY) {
    const batch = names.slice(start, start + LINK_SCAN_CONCURRENCY);
    const types = await Promise.all(
      batch.map(async (name) => {
        try {
          return (await context.deps.fs.lstat(lib.join(projectsDir, name)))?.type;
        } catch {
          return 'unreadable' as const;
        }
      }),
    );
    for (const type of types) {
      if (type === 'unreadable') unreadable++;
      else if (type !== undefined && isLink(type)) links++;
    }
  }
  return { links, unreadable };
}

/** Links (symlinks, junctions) among the entries of the window account's `projects/` folder. */
const historyLinkAnomalies: CheckDefinition = {
  id: 'history.link-anomalies',
  category: 'history',
  async run(context) {
    const account = await windowAccount(context);
    if (account === undefined) return [];
    const params = { ...accountParams(account.view), accountSource: account.source };
    const projectsDir = context.deps.layout.projectsDir(account.view.configDirPath);
    const root = await context.deps.fs.lstat(projectsDir);
    if (root === undefined) return [outcome('ok', { ...params, scanned: 0, links: 0 })];
    if (isLink(root.type)) {
      // Never followed: Claude Code refuses a linked projects/ folder for several features.
      return [outcome('warning', { ...params, problem: 'projects-folder-is-link' })];
    }
    if (root.type !== 'directory') {
      return [outcome('warning', { ...params, problem: 'projects-not-a-folder' })];
    }
    const entries = await context.deps.fs.readdir(projectsDir);
    const names = entries.slice(0, MAX_LINK_SCAN_ENTRIES).map((entry) => entry.name);
    const scan = await scanForLinks(context, projectsDir, names);
    const result = {
      ...params,
      scanned: names.length,
      links: scan.links,
      unreadable: scan.unreadable > 0 ? scan.unreadable : undefined,
      truncated: entries.length > MAX_LINK_SCAN_ENTRIES ? true : undefined,
    };
    return [outcome(scan.links > 0 ? 'warning' : 'ok', result)];
  },
};

export const HISTORY_CHECKS: readonly CheckDefinition[] = [
  historyPolicy,
  historyRetention,
  historyLinkAnomalies,
];
