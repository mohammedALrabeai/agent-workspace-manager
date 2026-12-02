/**
 * Account management: managed/imported Claude config folders, name/stat-only discovery and
 * verification through the official CLI's `auth status`.
 */
export type * from './types';
export {
  ACCOUNT_DIRECTORY_MODE,
  probeDirectory,
  resolveAccountsRoot,
  type DirectoryProbe,
} from './account-folders';
export { RegistryAccountService, type AccountServiceDeps } from './account-service';
export { deriveHealth } from './account-views';
export { isAccountAuthEventSink, type AccountAuthEventSink } from './session-state';
export {
  LOGIN_MANAGED_KEY_SOURCE,
  authEventsForOutcome,
  identityMismatchCode,
  sanitizeIdentity,
  verificationFromAuthStatus,
  withoutIdentity,
  type AuthStatusContext,
} from './verification';
