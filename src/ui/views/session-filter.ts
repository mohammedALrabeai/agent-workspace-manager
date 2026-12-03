/**
 * Sessions view filter (text and accounts), persisted per workspace in `workspaceState`. Stored values
 * are validated on read: workspace state is data, never trusted.
 */
import type * as vscode from 'vscode';

import { isUuid } from '../../shared/clock';
import { plainText } from './format';
import type { SessionFilterState } from './views-api';

export const SESSION_FILTER_KEY = 'awm.sessions.filter';
export const MAX_FILTER_TEXT_LENGTH = 200;
/** More accounts than this cannot be selected in a filter (the registry has far fewer). */
export const MAX_FILTER_ACCOUNTS = 100;

/** Trimmed, control-free text and distinct account UUIDs; empty parts are dropped. */
export function normalizeSessionFilter(value: unknown): SessionFilterState {
  if (typeof value !== 'object' || value === null) return {};
  const raw = value as { readonly text?: unknown; readonly accountIds?: unknown };
  const text = typeof raw.text === 'string' ? plainText(raw.text, MAX_FILTER_TEXT_LENGTH) : '';
  const accountIds = Array.isArray(raw.accountIds)
    ? [
        ...new Set(
          raw.accountIds.filter((id): id is string => typeof id === 'string' && isUuid(id)),
        ),
      ].slice(0, MAX_FILTER_ACCOUNTS)
    : [];
  return {
    ...(text === '' ? {} : { text }),
    ...(accountIds.length === 0 ? {} : { accountIds }),
  };
}

export function isSessionFilterActive(filter: SessionFilterState): boolean {
  return filter.text !== undefined || (filter.accountIds?.length ?? 0) > 0;
}

export class SessionFilterStore {
  private current: SessionFilterState;

  constructor(private readonly memento: Pick<vscode.Memento, 'get' | 'update'>) {
    this.current = normalizeSessionFilter(memento.get<unknown>(SESSION_FILTER_KEY));
  }

  get(): SessionFilterState {
    return this.current;
  }

  /** Normalizes, remembers and persists the filter (an empty filter removes the stored value). */
  async set(filter: SessionFilterState): Promise<SessionFilterState> {
    const next = normalizeSessionFilter(filter);
    this.current = next;
    await this.memento.update(SESSION_FILTER_KEY, isSessionFilterActive(next) ? next : undefined);
    return next;
  }
}
