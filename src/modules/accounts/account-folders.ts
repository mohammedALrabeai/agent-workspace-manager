/**
 * Folder rules of the account module (ADR-0008, ADR-0009):
 *  - the accounts root comes from the machine-scoped setting (a leading "~" is expanded) or from the
 *    platform default;
 *  - folder checks use `stat` only, which follows links: a linked account folder is the user's own
 *    spelling and stays valid;
 *  - comparison keys are realpath + case folding, while stored strings are launched verbatim;
 *  - a volume root, the home folder (or one of its ancestors) and anything inside the extension's own
 *    data root are never accepted as an account's config dir.
 * Path rules follow the injected PlatformAdapter, never the host.
 */
import * as nodePath from 'node:path';

import type { PlatformAdapter } from '../../adapters/platforms/types';
import { AwmError, toAwmError, type ErrorCode } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { FileSystem } from '../../infrastructure/fs/types';
import { validateAbsolutePath } from '../security/validators';

/** Mode of account folders created by the extension: owner only. */
export const ACCOUNT_DIRECTORY_MODE = 0o700;

/** Path functions for the adapter's platform (Windows rules on Windows, POSIX otherwise). */
export function pathLibrary(platform: PlatformAdapter): nodePath.PlatformPath {
  return platform.info.id === 'win32' ? nodePath.win32 : nodePath.posix;
}

/**
 * Absolute parent folder of new managed accounts: the `accounts.root` setting (a leading "~" is
 * expanded against the home folder) or the platform default (~/.claude-clients). AWM-VAL-001 for
 * relative values.
 */
export function resolveAccountsRoot(
  setting: string | undefined,
  platform: PlatformAdapter,
): string {
  if (setting === undefined) return platform.defaultAccountsRoot();
  const expanded = setting.startsWith('~') ? platform.paths.expandUserPath(setting) : setting;
  return validateAbsolutePath(expanded, platform.info.id);
}

export type DirectoryProbe =
  | { readonly kind: 'directory' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'not-directory' }
  | { readonly kind: 'inaccessible'; readonly errorCode: ErrorCode };

/** One `stat` (links followed). Never throws: failures other than "missing" are reported as such. */
export async function probeDirectory(fs: FileSystem, path: string): Promise<DirectoryProbe> {
  try {
    const info = await fs.stat(path);
    if (info === undefined) return { kind: 'missing' };
    return info.type === 'directory' ? { kind: 'directory' } : { kind: 'not-directory' };
  } catch (error) {
    return { kind: 'inaccessible', errorCode: toAwmError(error, 'AWM-FS-002').code };
  }
}

export interface FolderIdentity {
  /** realpath of the deepest existing ancestor plus the missing tail (lexical form if unresolvable). */
  readonly canonical: string;
  /** Comparison key: case-folded on case-insensitive volumes. */
  readonly key: string;
}

/** Comparison keys of config folders: keys compare, stored strings launch (ADR-0009). */
export class FolderKeys {
  constructor(
    private readonly platform: PlatformAdapter,
    private readonly logger: Logger,
  ) {}

  async identify(path: string): Promise<FolderIdentity> {
    const paths = this.platform.paths;
    try {
      const canonical = await paths.canonicalize(path);
      return { canonical, key: paths.toKey(canonical, await paths.isCaseSensitive(canonical)) };
    } catch (error) {
      this.logger.debug('A folder could not be resolved; it is compared by its spelling', {
        code: toAwmError(error).code,
      });
      return { canonical: path.normalize('NFC'), key: this.lexical(path) };
    }
  }

  /** I/O-free key with the platform's default case rule (used inside pure registry mutations). */
  lexical(path: string): string {
    return this.platform.paths.toKey(path, this.platform.info.id === 'linux');
  }
}

function unusableFolder(reason: string): AwmError {
  return new AwmError('AWM-CFG-002', { details: { reason } });
}

function optional<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/**
 * Refuses folders that must never become CLAUDE_CONFIG_DIR: a volume root, the home folder or one of
 * its ancestors (Claude Code would write `projects/`, `settings.json`, ... straight into them) and
 * anything inside the extension's data root (whose maintenance must never reach account data).
 */
export async function assertUsableConfigFolder(
  path: string,
  platform: PlatformAdapter,
  keys: FolderKeys,
): Promise<void> {
  const target = await keys.identify(path);
  const lib = pathLibrary(platform);
  if (lib.dirname(target.canonical) === target.canonical) throw unusableFolder('volume-root');
  const home = optional(() => platform.paths.homeDir());
  if (home !== undefined) {
    const canonicalHome = (await keys.identify(home)).canonical;
    if (platform.paths.isInside(canonicalHome, target.canonical))
      throw unusableFolder('home-folder');
  }
  await assertOutsideDataRoot(target, platform, keys);
}

/** AWM-CFG-002 when `target` is the extension's data root or lies inside it. */
export async function assertOutsideDataRoot(
  target: FolderIdentity,
  platform: PlatformAdapter,
  keys: FolderKeys,
): Promise<void> {
  const dataRoot = optional(() => platform.dataRoot());
  if (dataRoot === undefined) return;
  const root = await keys.identify(dataRoot);
  if (platform.paths.isInside(target.canonical, root.canonical)) {
    throw unusableFolder('inside-data-root');
  }
}
