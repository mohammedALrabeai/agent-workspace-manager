/**
 * Storage infrastructure (ADR-0003): the machine-wide registry document and the per-window presence
 * records, both kept in the extension's data root and accessed through the FileSystem/FileLock ports.
 */
export type * from './types';
export {
  isIsoTimestamp,
  registryProblemOf,
  validateRegistry,
  type RegistryProblem,
  type RegistryValidationOptions,
  type RegistryValidationResult,
} from './registry-schema';
export {
  DEFAULT_REGISTRY_POLL_INTERVAL_MS,
  FileRegistryStore,
  REGISTRY_FILE_NAME,
  REGISTRY_LOCK_FILE_NAME,
  type FileRegistryStoreDeps,
} from './registry-store';
export {
  FilePresenceStore,
  PRESENCE_STALE_AFTER_MS,
  WINDOWS_DIRECTORY_NAME,
  type FilePresenceStoreDeps,
} from './presence-store';
