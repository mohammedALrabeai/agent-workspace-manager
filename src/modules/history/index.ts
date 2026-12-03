/**
 * History sharing policy (ADR-0011): isolated by default, per-project and (advanced, opt-in) global share
 * grants kept in the local registry, and each account's transcript retention. No links and no shared
 * folders: grants allow a read-only cross-account view plus explicit imports (sessions module).
 */
export type * from './types';
export { MIN_GRANT_ACCOUNTS } from './inputs';
export {
  GLOBAL_SHARING_SETTING,
  RegistryHistoryPolicyService,
  type HistoryPolicyServiceDeps,
} from './policy-service';
export {
  DEFAULT_CLEANUP_PERIOD_DAYS,
  SHORT_RETENTION_DAYS,
  effectiveRetentionDays,
} from './retention';
