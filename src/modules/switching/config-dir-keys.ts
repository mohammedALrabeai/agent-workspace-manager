/**
 * Comparison keys of config-folder strings (ADR-0009: keys compare, exact strings launch): realpath plus
 * the case rule of the volume, resolved asynchronously and cached so that panel states can be derived
 * synchronously. A path that was not resolved (or cannot be) is compared through an I/O-free lexical key
 * with the platform's default case rule.
 */
import { isFullyQualifiedPath } from '../../adapters/platforms';
import type { PlatformAdapter } from '../../adapters/platforms/types';
import { toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';

export class ConfigDirKeys {
  private cache: ReadonlyMap<string, string> = new Map();

  constructor(
    private readonly platform: PlatformAdapter,
    private readonly logger: Logger,
  ) {}

  keyOf(path: string): string {
    return this.cache.get(path) ?? this.lexical(path);
  }

  /** Resolves the keys of exactly these paths; the cache is replaced, so it never grows unbounded. */
  async resolve(paths: Iterable<string>): Promise<void> {
    const absolute = [...new Set(paths)].filter((path) =>
      isFullyQualifiedPath(this.platform.info.id, path),
    );
    const entries = await Promise.all(
      absolute.map(async (path) => [path, await this.canonicalKey(path)] as const),
    );
    this.cache = new Map(entries);
  }

  private async canonicalKey(path: string): Promise<string> {
    const paths = this.platform.paths;
    try {
      const canonical = await paths.canonicalize(path);
      return paths.toKey(canonical, await paths.isCaseSensitive(canonical));
    } catch (error) {
      this.logger.debug('A config folder could not be resolved; it is compared by its spelling', {
        code: toAwmError(error).code,
      });
      return this.lexical(path);
    }
  }

  private lexical(path: string): string {
    return this.platform.paths.toKey(path.normalize('NFC'), this.platform.info.id === 'linux');
  }
}
