/**
 * Every diagnostic check, in report order (category by category). Check ids are stable: the UI maps them
 * to localized titles, and exported reports quote them.
 */
import type { CheckDefinition } from '../context';
import type { CheckCategory } from '../types';
import { ACCOUNT_CHECKS } from './accounts';
import { BACKUP_CHECKS } from './backups';
import { COMPATIBILITY_CHECKS } from './compatibility';
import { ENVIRONMENT_CHECKS } from './environment';
import { HISTORY_CHECKS } from './history';
import { INSTALLATION_CHECKS } from './installation';
import { RECOVERY_CHECKS } from './recovery';
import { SETTINGS_CHECKS } from './settings';
import { WORKSPACE_CHECKS } from './workspace';

export const ALL_CHECKS: readonly CheckDefinition[] = Object.freeze([
  ...INSTALLATION_CHECKS,
  ...COMPATIBILITY_CHECKS,
  ...ENVIRONMENT_CHECKS,
  ...ACCOUNT_CHECKS,
  ...SETTINGS_CHECKS,
  ...WORKSPACE_CHECKS,
  ...HISTORY_CHECKS,
  ...BACKUP_CHECKS,
  ...RECOVERY_CHECKS,
]);

/** Ids and categories of all checks (for the UI's localization table and tree). */
export const DIAGNOSTIC_CHECKS: readonly {
  readonly id: string;
  readonly category: CheckCategory;
}[] = Object.freeze(ALL_CHECKS.map(({ id, category }) => Object.freeze({ id, category })));

export { accountPathRisks, type AccountPathRisk } from './accounts';
export { BACKUP_INTEGRITY_TIMEOUT_MS } from './backups';
export {
  mentionsConfigDir,
  SHELL_PROFILE_MAX_BYTES,
  shellProfilePaths,
} from './environment';
export { MAX_LINK_SCAN_ENTRIES } from './history';
export { TERMINAL_ENV_SETTINGS } from './settings';
export { collisionRiskKinds, type CollisionRiskKind } from './workspace';
