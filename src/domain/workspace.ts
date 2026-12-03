/**
 * Workspace binding model. A binding maps a canonical workspace key to an account.
 * Bindings live only in the local registry (never in project files that could be committed).
 */

export type WorkspaceKind = 'empty' | 'folder' | 'workspace-file' | 'untitled-multi-root';

/** Snapshot of what is open in the current window (produced by the VS Code adapter). */
export interface WorkspaceDescriptor {
  readonly kind: WorkspaceKind;
  /** Absolute paths of the workspace folders (file scheme only). */
  readonly folders: readonly string[];
  /** Absolute path of the .code-workspace file when kind === 'workspace-file'. */
  readonly workspaceFile?: string;
  /** Display name shown by VS Code. */
  readonly name?: string;
  readonly trusted: boolean;
  /** True when some folders are not on the local file system (remote/virtual). */
  readonly hasNonFileFolders: boolean;
}

/** Git facts read from the folder without running git (used for worktrees and moved-folder hints). */
export interface GitFingerprint {
  /** "main" for a normal checkout, "worktree" for a linked worktree, "none" without git. */
  readonly kind: 'main' | 'worktree' | 'none';
  /** Canonical path of the shared .git directory (same for all worktrees of one repository). */
  readonly commonDir?: string;
  /** SHA-256 of the normalized origin remote URL (never the URL itself). */
  readonly remoteHash?: string;
}

export interface WorkspaceBindingRecord {
  readonly id: string; // uuid
  /** Canonical, platform-normalized identity of the workspace (see PathService.toKey). */
  readonly workspaceKey: string;
  readonly kind: Exclude<WorkspaceKind, 'empty' | 'untitled-multi-root'>;
  /** Canonical path of the folder or .code-workspace file (local registry only). */
  readonly path: string;
  readonly displayName: string;
  readonly accountId: string;
  readonly git?: GitFingerprint;
  /** When true, linked worktrees of the same repository inherit this binding (shown to the user). */
  readonly applyToWorktrees: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastSeenAt?: string;
}

export type BindingResolution =
  | {
      readonly status: 'bound';
      readonly binding: WorkspaceBindingRecord;
      readonly via: 'exact' | 'worktree';
    }
  | { readonly status: 'unbound' }
  /** Binding exists but its account is missing/unavailable: never fall back silently. */
  | { readonly status: 'account-unavailable'; readonly binding: WorkspaceBindingRecord }
  /** No binding for this path, but a binding whose folder disappeared looks like a match (moved/renamed). */
  | { readonly status: 'possibly-moved'; readonly candidates: readonly WorkspaceBindingRecord[] }
  | {
      readonly status: 'not-bindable';
      readonly reason: 'empty-window' | 'untitled-multi-root' | 'non-file';
    };
