/**
 * Which workspace a session belongs to is decided by the working directory RECORDED in its transcript, not
 * by the name of the folder it is stored in: Claude Code's folder naming is lossy (punctuation and every
 * non-Latin letter become "-", so sibling folders with Arabic names of the same length share one storage
 * folder; SESSION_STORAGE_RESEARCH.md §2.2, §7.1).
 *
 * Comparisons follow the PathService rules of the platform: Unicode NFC, segment-aware ("/a/bc" is not
 * inside "/a/b"), case-insensitive on macOS and Windows (as Claude Code's own extension compares them).
 * Paths are resolved with the native realpath when they exist (Claude Code records the realpath of its
 * start-up directory); a path that cannot be resolved is compared in its NFC spelling.
 */
import type { PathService } from '../../adapters/platforms/types';

/** realpath + NFC through the PathService; the NFC spelling when the path cannot be resolved. */
export async function resolvePath(paths: PathService, value: string): Promise<string> {
  try {
    return await paths.canonicalize(value);
  } catch {
    return value.normalize('NFC');
  }
}

/** Both paths name the same location (NFC, segment-aware, case-folded where the platform folds case). */
export function isSamePath(paths: PathService, a: string, b: string): boolean {
  return paths.isInside(a, b) && paths.isInside(b, a);
}

/** `cwd` is `folder` itself or lies inside it. */
export function isWithinFolder(paths: PathService, cwd: string, folder: string): boolean {
  return paths.isInside(cwd, folder);
}

/** Number of path segments, used to prefer the innermost of several nested folders. */
function depthOf(path: string): number {
  return path.split(/[\\/]+/).filter((segment) => segment.length > 0).length;
}

/**
 * Matches recorded working directories against canonical workspace folders. Both the resolved and the
 * recorded (NFC) spelling of a cwd are tried, so a cwd that no longer exists still matches.
 */
export class CwdMatcher {
  constructor(
    private readonly paths: PathService,
    /** Canonical (resolved, NFC) workspace folders. */
    private readonly folders: readonly string[],
    private readonly resolve: (path: string) => Promise<string> = (path) =>
      resolvePath(paths, path),
  ) {}

  /**
   * The workspace folder `recordedCwd` belongs to: the folder it equals, otherwise the innermost folder
   * that contains it (a session started in a sub-folder belongs to the workspace folder around it).
   */
  async folderOf(recordedCwd: string): Promise<string | undefined> {
    const spellings = await this.spellings(recordedCwd);
    return this.sameIn(spellings) ?? this.innermostIn(spellings);
  }

  /** The workspace folder `recordedCwd` is (same path only), or undefined. */
  async sameFolderAs(recordedCwd: string): Promise<string | undefined> {
    return this.sameIn(await this.spellings(recordedCwd));
  }

  private async spellings(recordedCwd: string): Promise<readonly string[]> {
    const resolved = await this.resolve(recordedCwd);
    return [...new Set([resolved, recordedCwd.normalize('NFC')])];
  }

  private sameIn(spellings: readonly string[]): string | undefined {
    for (const cwd of spellings) {
      const same = this.folders.find((folder) => isSamePath(this.paths, cwd, folder));
      if (same !== undefined) return same;
    }
    return undefined;
  }

  private innermostIn(spellings: readonly string[]): string | undefined {
    let innermost: string | undefined;
    for (const cwd of spellings) {
      for (const folder of this.folders) {
        if (!isWithinFolder(this.paths, cwd, folder)) continue;
        if (innermost === undefined || depthOf(folder) > depthOf(innermost)) innermost = folder;
      }
    }
    return innermost;
  }
}
