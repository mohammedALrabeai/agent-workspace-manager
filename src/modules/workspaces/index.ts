/**
 * Workspace bindings: canonical workspace identity, registry-backed bindings (exact, linked worktree,
 * moved-folder detection) and file-only git facts.
 */
export type * from './types';
export {
  LAST_SEEN_THROTTLE_MS,
  RegistryWorkspaceBindingService,
  type WorkspaceBindingServiceDeps,
} from './binding-service';
export {
  FileGitFingerprintReader,
  GIT_METADATA_READ_LIMIT,
  parseGitFile,
  pointerValue,
  resolvePointer,
  type FileGitFingerprintReaderOptions,
  type GitMetadataFileSystem,
} from './git-fingerprint';
export { configValues, parseGitConfig, type GitConfigEntry } from './git-config';
export { normalizeRemoteUrl, remoteHashOf } from './remote-url';
export {
  CODE_WORKSPACE_EXTENSION,
  MAX_DISPLAY_NAME_LENGTH,
  WORKSPACE_KEY_PREFIXES,
  displayNameOf,
  gitFolderOf,
  identifyWorkspace,
  pathLibrary,
  sameLocationMatcher,
  sanitizeDisplayName,
  workspaceKeyOf,
  type BindableKind,
  type BindableWorkspaceIdentity,
  type NotBindableReason,
} from './workspace-identity';
