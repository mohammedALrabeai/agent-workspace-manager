/**
 * Backup checks (FR-BAK-01/02/04; ADR-0004): the integrity of every backup (SHA-256 of each file against
 * its manifest) and how many backups exist. Backup folders that the backup list hides (a corrupt manifest,
 * or an unfinished backup) are found by name in the backups folder and verified as well.
 */
import { isAwmError, toAwmError } from '../../../core/errors';
import { isUuid } from '../../../shared/clock';
import {
  failureOutcome,
  outcome,
  type CheckContext,
  type CheckDefinition,
  type CheckOutcome,
} from '../context';

/** Hashing large backups takes time; the integrity check gets a longer deadline than other checks. */
export const BACKUP_INTEGRITY_TIMEOUT_MS = 10 * 60_000;

/** Ids of backup folders that `list()` does not return (corrupt or unfinished backups). */
async function unlistedBackupIds(
  context: CheckContext,
  listed: ReadonlySet<string>,
): Promise<string[]> {
  try {
    const entries = await context.deps.fs.readdir(context.deps.backup.rootPath);
    return entries
      .filter((entry) => entry.type !== 'file' && isUuid(entry.name) && !listed.has(entry.name))
      .map((entry) => entry.name);
  } catch (error) {
    if (isAwmError(error) && error.code === 'AWM-FS-001') return [];
    throw error;
  }
}

/** Result for one backup; undefined when it verified correctly. */
async function verifyBackup(context: CheckContext, id: string): Promise<CheckOutcome | undefined> {
  try {
    const verification = await context.deps.backup.verify(id);
    if (verification.ok) return undefined;
    return outcome(
      'error',
      {
        backupId: id,
        manifestValid: verification.manifestValid,
        missing: verification.missing.length,
        mismatched: verification.mismatched.length,
      },
      { errorCode: 'AWM-BAK-002' },
    );
  } catch (error) {
    const failure = toAwmError(error);
    // No manifest yet: a backup being written (in this or another window) or abandoned mid-way.
    if (failure.code === 'AWM-BAK-003')
      return outcome('info', { backupId: id, state: 'incomplete' });
    return failureOutcome(failure, { backupId: id });
  }
}

const backupsIntegrity: CheckDefinition = {
  id: 'backups.integrity',
  category: 'backups',
  timeoutMs: BACKUP_INTEGRITY_TIMEOUT_MS,
  async run(context) {
    const listed = (await context.backups()).map((summary) => summary.id);
    const ids = [...listed, ...(await unlistedBackupIds(context, new Set(listed)))];
    const problems: CheckOutcome[] = [];
    // One at a time: verification hashes every file of a backup.
    for (const id of ids) {
      const problem = await verifyBackup(context, id);
      if (problem !== undefined) problems.push(problem);
    }
    const verified = ids.length - problems.length;
    if (problems.length === 0) return [outcome('ok', { verified })];
    return verified > 0 ? [...problems, outcome('ok', { verified })] : problems;
  },
};

/** Counts per kind; more automatic backups than the retention setting allows are pending clean-up. */
const backupsCount: CheckDefinition = {
  id: 'backups.count',
  category: 'backups',
  async run(context) {
    const summaries = await context.backups();
    const automatic = summaries.filter((summary) => summary.kind === 'automatic').length;
    const maxAutomatic = context.deps.settings.current().maxAutomaticBackups;
    const params = {
      total: summaries.length,
      automatic,
      manual: summaries.length - automatic,
      totalBytes: summaries.reduce((sum, summary) => sum + summary.totalBytes, 0),
      maxAutomatic,
    };
    return [outcome(automatic > maxAutomatic ? 'info' : 'ok', params)];
  },
};

export const BACKUP_CHECKS: readonly CheckDefinition[] = [backupsIntegrity, backupsCount];
