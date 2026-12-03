import type { TransactionJournal } from '../../domain/transactions';

/**
 * Data-driven transactions. A step is plain data ({action, params}); behaviour lives in registered
 * handlers so that an interrupted transaction can be rolled back after a crash/reload from the journal
 * alone. Undo never deletes user data: it moves things into the extension's quarantine folder.
 */
export interface StepHandler {
  readonly action: string;
  execute(params: Readonly<Record<string, string>>): Promise<void>;
  /** Compensating action. Must be idempotent and safe when execute() only partially happened. */
  undo(params: Readonly<Record<string, string>>): Promise<void>;
}

export interface TransactionStepRequest {
  readonly action: string;
  /** English, display-safe (home paths replaced by ~). */
  readonly description: string;
  readonly params: Readonly<Record<string, string>>;
}

export interface TransactionRequest {
  /** Machine-readable operation id, e.g. "history.share". */
  readonly operation: string;
  readonly backupId?: string;
  readonly steps: readonly TransactionStepRequest[];
}

export interface TransactionManager {
  registerHandler(handler: StepHandler): void;
  /**
   * Writes the journal, executes steps in order (journal updated after each step), commits on success.
   * On failure it undoes completed steps in reverse order, marks the journal rolled-back (or failed if
   * an undo failed) and throws AwmError (AWM-TX-002 when rollback failed, otherwise the step's error).
   */
  run(request: TransactionRequest): Promise<TransactionJournal>;
  /** Journals left in planned/running/rolling-back state whose owner process is no longer alive. */
  findIncomplete(): Promise<readonly TransactionJournal[]>;
  /** Undoes the done steps of an incomplete journal in reverse order using the registered handlers. */
  rollback(journalId: string): Promise<TransactionJournal>;
  /**
   * Marks an incomplete or failed journal as 'resolved' by the user (e.g. after a manual restore)
   * without changing files. Other journals are returned unchanged.
   */
  markResolved(journalId: string): Promise<TransactionJournal>;
  list(limit?: number): Promise<readonly TransactionJournal[]>;
}

/** Built-in step actions provided by the recovery module (all paths absolute). */
export const STEP_ACTIONS = {
  /** params: path. Undo: remove the directory only if it is empty and was created by the step. */
  mkdir: 'fs.mkdir',
  /** params: from, to. Same-volume rename. Undo: rename back when `to` exists and `from` does not. */
  move: 'fs.move',
  /** params: from, to. Copy without overwrite. Undo: move the copy into quarantine. */
  copyFile: 'fs.copy-file',
  /** params: from, to. Recursive copy without overwrite. Undo: move the copy into quarantine. */
  copyDir: 'fs.copy-dir',
  /** params: target, link. Undo: remove the link only if it still points to target. */
  createLink: 'fs.create-link',
  /** params: link, target. Removes a link (not its target). Undo: recreate it. */
  removeLink: 'fs.remove-link',
  /** params: path, quarantineName. Undo: move back from quarantine. */
  quarantine: 'fs.quarantine',
} as const;
