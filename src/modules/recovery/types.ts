import { AwmError } from '../../core/errors';
import type { TransactionJournal } from '../../domain/transactions';

/**
 * Data-driven transactions. A step is plain data ({action, params}); behaviour lives in registered
 * handlers so that an interrupted transaction can be rolled back after a crash/reload from the journal
 * alone. Undo never deletes user data: it moves things into the extension's quarantine folder.
 */
export interface StepHandler {
  readonly action: string;
  /**
   * Performs the step. A step that fails must leave nothing behind; when it cannot clean up after itself
   * it throws an error marked with {@link withResidue}, and the journal then ends 'failed'.
   */
  execute(params: Readonly<Record<string, string>>): Promise<void>;
  /**
   * Compensating action. Must be idempotent, must inspect the actual state instead of assuming it, and
   * must only take away what it can show the step created (throwing otherwise, so the journal ends
   * 'failed' for manual recovery). `context` tells how much is known about the step.
   */
  undo(params: Readonly<Record<string, string>>, context?: UndoContext): Promise<void>;
}

export interface UndoContext {
  /**
   * - 'completed': the journal recorded the step as done;
   * - 'interrupted': the step was started (or, in journals of older versions, was the step in flight) and
   *   the process died or cleanup failed: execute() may have stopped anywhere, also before any effect.
   */
  readonly executed: 'completed' | 'interrupted';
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
  /**
   * Journals that still need the user's attention: interrupted ones (planned/running/rolling-back whose
   * owner process is no longer alive) and those whose rollback failed ('failed': manual recovery), until
   * they are rolled back or marked resolved. Their backups must be protected from retention.
   */
  findIncomplete(): Promise<readonly TransactionJournal[]>;
  /**
   * Undoes, in reverse order, every step of an interrupted or failed journal that may have had an effect:
   * done steps, and the step that was started when the process died. The journal ends 'rolled-back' only
   * when all of them were undone; otherwise it ends 'failed' and AWM-TX-002 is thrown.
   */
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
  /**
   * params: from, to [, temp, sha256]. Copies to the temporary sibling `temp` (default
   * `.<name of to>.awm-tmp`), fsyncs and (with sha256) verifies it, then publishes it as `to` without
   * replacing anything. Undo: moves the temp file and - only while it still has the journaled content - the
   * copy into the quarantine.
   */
  copyFile: 'fs.copy-file',
  /**
   * params: from, to [, temp, tree]. Recursive copy into the temporary sibling folder `temp`, published as
   * `to` by a no-replace rename. `tree` is the expected treeDigest of the copy. Undo: as for fs.copy-file.
   */
  copyDir: 'fs.copy-dir',
  /** params: target, link. Undo: remove the link only if it still points to target. */
  createLink: 'fs.create-link',
  /** params: link, target. Removes a link (not its target). Undo: recreate it. */
  removeLink: 'fs.remove-link',
  /** params: path, quarantineName. Undo: move back from quarantine. */
  quarantine: 'fs.quarantine',
} as const;

const RESIDUE_DETAIL = 'left-in-place';

/**
 * Marks the failure of a step that could not take away again what it had created (e.g. a temporary copy
 * that cannot be moved to the quarantine). The transaction then ends 'failed', never 'rolled-back'.
 */
export function withResidue(error: AwmError): AwmError {
  return new AwmError(error.code, {
    cause: error,
    params: error.params,
    details: { ...error.details, residue: RESIDUE_DETAIL },
  });
}

/** True for a step failure marked by {@link withResidue}. */
export function leftResidue(error: AwmError): boolean {
  return error.details.residue === RESIDUE_DETAIL;
}
