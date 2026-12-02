/**
 * File-system infrastructure: the FileSystem port, its Node.js implementation and the cross-process
 * file lock used by the registry/presence stores.
 */
export type * from './types';
export type { FileLock } from '../storage/types';
export {
  DEFAULT_MAX_READ_BYTES,
  NodeFileSystem,
  stripWindowsNamespacePrefix,
  type NodeFileSystemOptions,
} from './node-file-system';
export {
  DEFAULT_LOCK_STALE_MS,
  DEFAULT_LOCK_TIMEOUT_MS,
  NodeFileLock,
  isProcessAlive,
  parseLockRecord,
  type LockRecord,
  type NodeFileLockOptions,
} from './file-lock';
