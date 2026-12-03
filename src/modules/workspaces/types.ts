import type { Disposable, Event } from '../../core/events';
import type {
  BindingResolution,
  GitFingerprint,
  WorkspaceBindingRecord,
  WorkspaceDescriptor,
} from '../../domain/workspace';

export type WorkspaceIdentity =
  | {
      readonly bindable: true;
      readonly key: string;
      /** Canonical path of the folder or .code-workspace file. */
      readonly path: string;
      readonly kind: 'folder' | 'workspace-file';
      readonly displayName: string;
    }
  | {
      readonly bindable: false;
      readonly reason: 'empty-window' | 'untitled-multi-root' | 'non-file';
    };

export interface WorkspaceBindingView {
  readonly record: WorkspaceBindingRecord;
  readonly accountLabel?: string;
  /** The bound account no longer exists in the registry. */
  readonly accountMissing: boolean;
  readonly pathExists: boolean;
  /** This binding belongs to the workspace open in this window. */
  readonly isCurrent: boolean;
  /** Number of OTHER live windows (presence records) showing the same workspace. */
  readonly otherWindows: number;
}

export interface AssignOptions {
  /** Linked git worktrees of the same repository inherit the binding (default false). */
  readonly applyToWorktrees?: boolean;
}

/** Disposable: implementations subscribe to registry changes from other windows. */
export interface WorkspaceBindingService extends Disposable {
  identify(descriptor: WorkspaceDescriptor): Promise<WorkspaceIdentity>;
  /** Never falls back silently: an unavailable account yields 'account-unavailable'. */
  resolve(descriptor: WorkspaceDescriptor): Promise<BindingResolution>;
  assign(
    descriptor: WorkspaceDescriptor,
    accountId: string,
    options?: AssignOptions,
  ): Promise<WorkspaceBindingRecord>;
  unassign(bindingId: string): Promise<void>;
  changeAccount(bindingId: string, accountId: string): Promise<void>;
  /** Moves an existing binding to the workspace currently open (moved/renamed folder). */
  relink(bindingId: string, descriptor: WorkspaceDescriptor): Promise<WorkspaceBindingRecord>;
  list(currentDescriptor?: WorkspaceDescriptor): Promise<readonly WorkspaceBindingView[]>;
  /** Updates lastSeenAt for the current binding (throttled). */
  touch(bindingId: string): Promise<void>;
  readonly onDidChange: Event<void>;
}

/** Reads git facts from files only (no git process): worktree detection and moved-folder hints. */
export interface GitFingerprintReader {
  read(folder: string): Promise<GitFingerprint>;
}
