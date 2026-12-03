/**
 * Restoring the registry file from a backup (the only file a manual backup contains) must not bypass
 * the registry's own protection: the restore runs under the registry lock, is refused while the file
 * belongs to a newer version of the extension, and the store re-reads the file afterwards.
 */
import type { FileRegistryStore } from '../infrastructure/storage/registry-store';
import type { RestoreGuard } from '../modules/backup/types';
import { samePath } from '../modules/recovery/quarantine';

export function registryRestoreGuard(
  registry: FileRegistryStore,
  platform: NodeJS.Platform,
): RestoreGuard {
  return {
    covers: (originalPath) => samePath(originalPath, registry.filePath, platform),
    run: (action) => registry.replaceExclusively(action),
  };
}
