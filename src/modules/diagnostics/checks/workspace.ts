/**
 * Workspace checks (FR-WS-02/03/06/07; SESSION_MANAGEMENT_SPECIFICATION §1): the binding of the
 * workspace open in this window, whether its folder paths risk sharing a Claude Code history folder with
 * other projects (Claude Code turns every character outside [A-Za-z0-9] into "-"), and other windows that
 * show the same workspace. Never a silent fallback: an unavailable bound account is an error.
 */
import type { PlatformId } from '../../../adapters/platforms/types';
import { toAwmError } from '../../../core/errors';
import { eachIsolated, outcome, type CheckContext, type CheckDefinition } from '../context';

/**
 * Characters that are not reported as collision risks. Separators, "-", "_", "." and spaces are lossy too
 * ("my_app" and "my-app" share a folder), but they are in nearly every path, so only other punctuation and
 * non-ASCII text (for example Arabic folder names of equal length) are flagged.
 */
const UNFLAGGED_CHARACTER = /^[A-Za-z0-9/\\\-_. ]$/;
const WINDOWS_DRIVE = /^[A-Za-z]:/;

async function accountLabel(context: CheckContext, accountId: string): Promise<string | undefined> {
  try {
    const views = await context.accounts();
    return views.find((view) => view.record.id === accountId)?.record.label;
  } catch (error) {
    // The label is cosmetic here; the account checks report why the accounts are unavailable.
    context.deps.logger.debug('Account labels are unavailable for the workspace binding check', {
      code: toAwmError(error).code,
    });
    return undefined;
  }
}

const workspaceBinding: CheckDefinition = {
  id: 'workspace.binding',
  category: 'workspace',
  async run(context) {
    const resolution = await context.resolution();
    const status = resolution.status;
    switch (resolution.status) {
      case 'bound': {
        const accountId = resolution.binding.accountId;
        const account = await accountLabel(context, accountId);
        return [outcome('ok', { status, via: resolution.via, accountId, account })];
      }
      case 'unbound':
        return [outcome('info', { status }, { recovery: 'chooseAccount' })];
      case 'account-unavailable':
        return [
          outcome(
            'error',
            { status, accountId: resolution.binding.accountId },
            { errorCode: 'AWM-CFG-007' },
          ),
        ];
      case 'possibly-moved':
        return [
          outcome(
            'warning',
            { status, candidates: resolution.candidates.length },
            { recovery: 'relinkWorkspace' },
          ),
        ];
      case 'not-bindable':
        return [outcome('info', { status, reason: resolution.reason })];
    }
  },
};

export type CollisionRiskKind = 'non-ascii' | 'punctuation';

/** Characters of a workspace path that Claude Code's folder naming makes ambiguous. */
export function collisionRiskKinds(path: string, platform: PlatformId): CollisionRiskKind[] {
  const body = platform === 'win32' ? path.replace(WINDOWS_DRIVE, '') : path;
  let nonAscii = false;
  let punctuation = false;
  for (const character of body) {
    if (UNFLAGGED_CHARACTER.test(character)) continue;
    if (character.charCodeAt(0) > 0x7f) nonAscii = true;
    else punctuation = true;
  }
  return [
    ...(nonAscii ? (['non-ascii'] as const) : []),
    ...(punctuation ? (['punctuation'] as const) : []),
  ];
}

interface EncodedWorkspace {
  /** Lexical comparison key of the folder path. */
  readonly key: string;
  /** Claude Code's project folder name for it (case-folded where volumes usually fold case). */
  readonly name: string;
}

function encodedWorkspace(context: CheckContext, folder: string): EncodedWorkspace {
  const linux = context.platformId === 'linux';
  const name = context.deps.layout.encodeProjectDirName(folder.normalize('NFC'));
  return {
    key: context.deps.platform.paths.toKey(folder, linux),
    name: linux ? name : name.toLowerCase(),
  };
}

/** Project folder names of the other bound folder workspaces; undefined when bindings are unavailable. */
async function boundWorkspaces(context: CheckContext): Promise<EncodedWorkspace[] | undefined> {
  try {
    const views = await context.bindingViews();
    return views
      .filter((view) => view.record.kind === 'folder')
      .map((view) => encodedWorkspace(context, view.record.path));
  } catch (error) {
    context.deps.logger.debug('Bindings are unavailable for the path collision check', {
      code: toAwmError(error).code,
    });
    return undefined;
  }
}

/**
 * Per workspace folder: risky characters (info) and, stronger, other bound workspaces whose history
 * would land in the very same project folder (warning).
 */
const workspacePathCollisionRisk: CheckDefinition = {
  id: 'workspace.path-collision-risk',
  category: 'workspace',
  async run(context) {
    const folders = context.descriptor().folders;
    if (folders.length === 0) return [];
    const bound = await boundWorkspaces(context);
    return eachIsolated(
      folders,
      (folder) => ({ folder: context.display(folder) }),
      (folder) => {
        const kinds = collisionRiskKinds(folder, context.platformId);
        const own = encodedWorkspace(context, folder);
        const sharedWith = bound?.filter(
          (other) => other.key !== own.key && other.name === own.name,
        ).length;
        const params = {
          folder: context.display(folder),
          characters: kinds.length > 0 ? kinds.join(',') : undefined,
          sharedWith,
        };
        if (sharedWith !== undefined && sharedWith > 0) return [outcome('warning', params)];
        return [outcome(kinds.length > 0 ? 'info' : 'ok', params)];
      },
    );
  },
};

/** Other live windows showing this (bound) workspace share its binding and the profile's panel. */
const workspaceOtherWindows: CheckDefinition = {
  id: 'workspace.other-windows',
  category: 'workspace',
  async run(context) {
    const current = (await context.bindingViews()).find((view) => view.isCurrent);
    if (current === undefined) return [];
    const count = current.otherWindows;
    return [outcome(count > 0 ? 'info' : 'ok', { count })];
  },
};

export const WORKSPACE_CHECKS: readonly CheckDefinition[] = [
  workspaceBinding,
  workspacePathCollisionRisk,
  workspaceOtherWindows,
];
