/**
 * Validation of the values handed to the history policy service. Workspace refs and account ids come from
 * the UI and from command arguments (which other extensions can pass as well), so they are checked before
 * the registry is touched. Failures are AWM-VAL-001 with a field and a reason - never the value itself,
 * which may be a path or another piece of personal data.
 */
import { AwmError } from '../../core/errors';
import { validateAbsolutePath } from '../security/validators';
import type { WorkspaceRef } from './types';

/** A share grant authorizes at least this many distinct accounts (HISTORY_SHARING_SPECIFICATION.md §1). */
export const MIN_GRANT_ACCOUNTS = 2;

function invalid(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function propertyOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Readonly<Record<string, unknown>>)[name]
    : undefined;
}

/** The canonical workspace key (computed by the workspaces module): a non-empty string without NUL. */
export function requireWorkspaceKey(workspace: WorkspaceRef): string {
  const key = propertyOf(workspace, 'key');
  if (typeof key !== 'string') throw invalid('workspace.key', 'not-a-string');
  if (key.length === 0) throw invalid('workspace.key', 'empty');
  if (key.includes('\0')) throw invalid('workspace.key', 'contains-nul');
  return key;
}

/**
 * Key and display path of a workspace a grant is stored for. The path must be absolute (no "~", no NUL)
 * and is returned in NFC, the form the registry keeps.
 */
export function requireWorkspaceRef(workspace: WorkspaceRef): WorkspaceRef {
  const key = requireWorkspaceKey(workspace);
  const path = propertyOf(workspace, 'path');
  if (typeof path !== 'string') throw invalid('workspace.path', 'not-a-string');
  return { key, path: validateAbsolutePath(path) };
}

/** An account id as handed in: a non-empty string. Ids that are not in the registry simply match nothing. */
export function requireAccountId(value: unknown, field: string): string {
  if (typeof value !== 'string') throw invalid(field, 'not-a-string');
  if (value.length === 0) throw invalid(field, 'empty');
  return value;
}

/** The distinct account ids of a list, in the order given. */
export function distinctAccountIds(accountIds: readonly string[]): readonly string[] {
  const values: unknown = accountIds;
  if (!Array.isArray(values)) throw invalid('accountIds', 'not-an-array');
  const ids = (values as readonly unknown[]).map((id) => requireAccountId(id, 'accountIds'));
  return [...new Set(ids)];
}

/** The accounts selected for a grant: at least MIN_GRANT_ACCOUNTS distinct ids, in the order given. */
export function requireAccountSelection(accountIds: readonly string[]): readonly string[] {
  const distinct = distinctAccountIds(accountIds);
  if (distinct.length < MIN_GRANT_ACCOUNTS) throw invalid('accountIds', 'fewer-than-two-accounts');
  return distinct;
}
