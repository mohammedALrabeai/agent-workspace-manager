import type { AwmError } from '../../core/errors';
import type { Event } from '../../core/events';
import type { RegistryDocument, RegistryMutation } from '../../domain/registry';

/**
 * Registry store: the single local document shared by every window/profile on the machine.
 * Writes happen under a cross-process file lock, re-read the latest revision, apply a pure mutation,
 * validate the result and replace the file atomically. A corrupt file is preserved (renamed aside),
 * never silently overwritten.
 */
export interface RegistryStore {
  /** Loads (and caches) the document; returns an empty registry when none exists. */
  read(): Promise<RegistryDocument>;
  /** Applies a mutation under the lock with optimistic revision checking; returns the saved document. */
  update(mutation: RegistryMutation): Promise<RegistryDocument>;
  /** Fires after this or another window changed the registry file (polling/watch based). */
  readonly onDidChange: Event<RegistryDocument>;
  /** True when the file has a newer schema: updates are refused and the file is never overwritten. */
  readonly readOnly: boolean;
  /** Problem met while loading (corrupt file preserved aside, newer schema, unreadable file). */
  readonly lastLoadError: AwmError | undefined;
  /** Re-reads the file now if it changed on disk (also done periodically by polling). */
  checkForChanges(): Promise<void>;
  /** Absolute path of the registry file. */
  readonly filePath: string;
  dispose(): void;
}

/** Presence record each window publishes so others can detect shared workspaces / conflicts. */
export interface WindowPresence {
  /** Unique id of this window session (uuid generated at activation). */
  readonly windowId: string;
  readonly pid: number;
  readonly workspaceKey?: string;
  readonly selectedAccountId?: string;
  /** Integration mechanisms currently applied by this window. */
  readonly appliedTargets: readonly string[];
  readonly updatedAt: string;
}

export interface PresenceStore {
  /** Publishes/refreshes this window's record (heartbeat). */
  publish(presence: WindowPresence): Promise<void>;
  /** Live records of OTHER windows (stale records - dead pid or old heartbeat - are ignored). */
  others(): Promise<readonly WindowPresence[]>;
  /** Removes this window's record (on deactivate). */
  withdraw(windowId: string): Promise<void>;
}

export interface FileLock {
  /**
   * Runs `fn` while holding an exclusive lock file; stale locks (dead pid or expired) are taken over.
   * Advisory and NOT re-entrant (a nested withLock on the same path times out with AWM-CONC-002), and there
   * is no heartbeat: `fn` must finish well within `staleMs` (default 30 s).
   */
  withLock<T>(
    lockPath: string,
    fn: () => Promise<T>,
    options?: { timeoutMs?: number; staleMs?: number },
  ): Promise<T>;
}
