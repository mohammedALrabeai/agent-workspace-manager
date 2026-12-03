import { AwmError } from '../../core/errors';

/** Operations that change accounts, run Claude Code, or move data — all blocked in Restricted Mode. */
export type GuardedOperation =
  | 'switch-account'
  | 'launch-terminal'
  | 'sign-in'
  | 'verify'
  | 'resume-session'
  | 'import-session'
  | 'share-history'
  | 'apply-panel-account'
  | 'restore-backup'
  | 'assign-workspace'
  /** Adding, importing, editing, removing or archiving accounts in the registry. */
  | 'manage-accounts'
  /** Creating manual backups and changing backup retention. */
  | 'manage-backups';

/**
 * Workspace Trust gate (spec §21). Read-only browsing stays available in untrusted windows; anything
 * that executes Claude Code or changes data requires a trusted workspace. Commands remain callable even
 * when hidden from menus, so every execution point must call `assert()`.
 */
export class TrustGuard {
  constructor(private readonly isTrusted: () => boolean) {}

  check(): boolean {
    return this.isTrusted();
  }

  assert(operation: GuardedOperation): void {
    if (!this.isTrusted()) {
      throw new AwmError('AWM-PERM-002', { params: { operation }, details: { operation } });
    }
  }
}
