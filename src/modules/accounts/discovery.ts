/**
 * Name/stat-only discovery of folders that may be Claude config dirs (ADR-0008). Nothing here reads a
 * file's contents or runs the CLI: folders are listed, and a few well-known entries are looked up with
 * `lstat` to tell whether a folder looks like a Claude configuration.
 *
 * Sources: the default account (~/.claude or ~/.claude.json), sub-folders of the accounts root, the
 * profile folders of another multi-account tool (~/.claude-profiles/*), CLAUDE_CONFIG_DIR in the official
 * extension's `claudeCode.environmentVariables`, in this platform's `terminal.integrated.env.*` (User
 * settings only) and in the environment the extension host inherited. Values found in settings or the
 * environment are kept verbatim when valid (ADR-0009) and ignored, with a log entry, when they are
 * empty, relative or "~"-prefixed (Claude Code would resolve them against its working directory).
 */
import type { PlatformAdapter, PlatformId } from '../../adapters/platforms/types';
import type { SettingsPort } from '../../adapters/vscode/ports';
import { toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { ConfigDirRef } from '../../domain/account';
import type { DirEntry, FileStat, FileSystem } from '../../infrastructure/fs/types';
import { OFFICIAL_SETTINGS } from '../../shared/ids';
import { validateAbsolutePath } from '../security/validators';
import { pathLibrary, probeDirectory, type FolderKeys } from './account-folders';
import type { DiscoveredFolder, DiscoverySource } from './types';

const CONFIG_DIR_VARIABLE = 'CLAUDE_CONFIG_DIR';
/** Profile folders of another multi-account tool (only their names are listed). */
const OTHER_TOOL_PROFILES_FOLDER = '.claude-profiles';
const TERMINAL_ENV_SETTING: Readonly<Record<PlatformId, string>> = {
  darwin: 'terminal.integrated.env.osx',
  linux: 'terminal.integrated.env.linux',
  win32: 'terminal.integrated.env.windows',
};
/** Sources whose value is the exact spelling Claude Code is launched with (it keys the sign-in). */
const EXPLICIT_SOURCES: ReadonlySet<DiscoverySource> = new Set([
  'claude-panel-setting',
  'terminal-setting',
  'inherited-environment',
]);
const FOLDER_MARKER_TYPES: ReadonlySet<FileStat['type']> = new Set([
  'directory',
  'symlink',
  'junction',
]);
const FILE_MARKER_TYPES: ReadonlySet<FileStat['type']> = new Set(['file', 'symlink']);

export interface FolderDiscoveryDeps {
  readonly fs: FileSystem;
  readonly platform: PlatformAdapter;
  readonly settingsPort: SettingsPort;
  /** Environment the extension host inherited. */
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  readonly keys: FolderKeys;
  readonly logger: Logger;
}

/** Folders already registered in the manager. */
export interface ManagedFolders {
  readonly hasDefault: boolean;
  /** Comparison keys of the custom accounts' folders. */
  readonly customKeys: ReadonlySet<string>;
}

interface Candidate {
  readonly configDir: ConfigDirRef;
  readonly source: DiscoverySource;
}

interface MergedCandidate {
  configDir: ConfigDirRef;
  /** Comparison key of a custom folder (undefined for the default account). */
  readonly folderKey: string | undefined;
  readonly sources: DiscoverySource[];
  /** `configDir` already holds a spelling taken from settings or the environment. */
  explicit: boolean;
}

type ValueCheck = { readonly path: string } | { readonly reason: string };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function hasEntry(
  fs: FileSystem,
  path: string,
  types: ReadonlySet<FileStat['type']>,
): Promise<boolean> {
  try {
    const info = await fs.lstat(path);
    return info !== undefined && types.has(info.type);
  } catch {
    return false;
  }
}

export class FolderDiscovery {
  constructor(private readonly deps: FolderDiscoveryDeps) {}

  /** Candidates merged per folder, in discovery order. */
  async discover(
    accountsRoots: readonly string[],
    managed: ManagedFolders,
  ): Promise<DiscoveredFolder[]> {
    const merged = await this.merge(await this.collect(accountsRoots));
    return Promise.all([...merged.values()].map((entry) => this.describe(entry, managed)));
  }

  private async collect(accountsRoots: readonly string[]): Promise<Candidate[]> {
    const groups = await Promise.all([
      this.guard('default-account', () => this.defaultAccount()),
      ...accountsRoots.map((root) =>
        this.guard('accounts-root', () => this.childFolders(root, 'accounts-root')),
      ),
      this.guard('other-tool-profiles', () =>
        this.childFolders(this.inHome(OTHER_TOOL_PROFILES_FOLDER), 'other-tool-profiles'),
      ),
      this.guard('claude-panel-setting', () =>
        this.explicitFolders(this.panelSettingValues(), 'claude-panel-setting'),
      ),
      this.guard('terminal-setting', () =>
        this.explicitFolders(this.terminalSettingValues(), 'terminal-setting'),
      ),
      this.guard('inherited-environment', () =>
        this.explicitFolders(this.environmentValues(), 'inherited-environment'),
      ),
    ]);
    return groups.flat();
  }

  /** One failing source (permissions, missing home folder, ...) never hides the others. */
  private async guard(
    source: DiscoverySource,
    collect: () => Promise<Candidate[]>,
  ): Promise<Candidate[]> {
    try {
      return await collect();
    } catch (error) {
      this.deps.logger.warn('A discovery source could not be read and was skipped', {
        source,
        code: toAwmError(error).code,
      });
      return [];
    }
  }

  private inHome(name: string): string {
    return pathLibrary(this.deps.platform).join(this.deps.platform.paths.homeDir(), name);
  }

  private async defaultAccount(): Promise<Candidate[]> {
    const { fs, platform } = this.deps;
    const found =
      (await probeDirectory(fs, platform.defaultClaudeConfigDir())).kind === 'directory' ||
      (await hasEntry(fs, platform.defaultClaudeGlobalConfigFile(), FILE_MARKER_TYPES));
    return found ? [{ configDir: { kind: 'default' }, source: 'default-account' }] : [];
  }

  /** Sub-folders (or links to folders) of `root`; hidden entries are skipped. */
  private async childFolders(root: string, source: DiscoverySource): Promise<Candidate[]> {
    const { fs } = this.deps;
    if ((await probeDirectory(fs, root)).kind !== 'directory') return [];
    const lib = pathLibrary(this.deps.platform);
    const candidates: Candidate[] = [];
    for (const entry of await fs.readdir(root)) {
      if (entry.name.startsWith('.')) continue;
      const path = lib.join(root, entry.name).normalize('NFC');
      if (await this.isFolder(entry, path)) {
        candidates.push({ configDir: { kind: 'custom', path }, source });
      }
    }
    return candidates;
  }

  private async isFolder(entry: DirEntry, path: string): Promise<boolean> {
    if (entry.type === 'directory') return true;
    if (entry.type !== 'symlink' && entry.type !== 'junction') return false;
    return (await probeDirectory(this.deps.fs, path)).kind === 'directory';
  }

  private async explicitFolders(
    values: readonly unknown[],
    source: DiscoverySource,
  ): Promise<Candidate[]> {
    const candidates: Candidate[] = [];
    for (const value of values) {
      const check = this.checkValue(value);
      if ('reason' in check) {
        this.deps.logger.info('Ignored an unusable CLAUDE_CONFIG_DIR value', {
          source,
          reason: check.reason,
        });
      } else if ((await probeDirectory(this.deps.fs, check.path)).kind === 'directory') {
        candidates.push({ configDir: { kind: 'custom', path: check.path }, source });
      } else {
        this.deps.logger.debug('A configured CLAUDE_CONFIG_DIR folder does not exist', { source });
      }
    }
    return candidates;
  }

  /** Valid values are kept verbatim (NFC); empty, relative and "~" values are not usable. */
  private checkValue(value: unknown): ValueCheck {
    if (typeof value !== 'string') return { reason: 'not-a-string' };
    try {
      return { path: validateAbsolutePath(value, this.deps.platform.info.id) };
    } catch (error) {
      return { reason: String(toAwmError(error).details.reason) };
    }
  }

  /** Environment variable names are case-insensitive on Windows. */
  private isConfigDirName(name: unknown): boolean {
    if (typeof name !== 'string') return false;
    return this.deps.platform.info.id === 'win32'
      ? name.toUpperCase() === CONFIG_DIR_VARIABLE
      : name === CONFIG_DIR_VARIABLE;
  }

  /** `claudeCode.environmentVariables` (machine scope: User settings only): [{ name, value }]. */
  private panelSettingValues(): unknown[] {
    const setting = this.deps.settingsPort.inspect<unknown>(OFFICIAL_SETTINGS.environmentVariables);
    if (!Array.isArray(setting.globalValue)) return [];
    const entries: readonly unknown[] = setting.globalValue;
    return entries
      .filter(isRecord)
      .filter((entry) => this.isConfigDirName(entry.name))
      .map((entry) => entry.value);
  }

  /** `terminal.integrated.env.<this platform>` (User settings): { NAME: value | null }. */
  private terminalSettingValues(): unknown[] {
    const key = TERMINAL_ENV_SETTING[this.deps.platform.info.id];
    const env = this.deps.settingsPort.inspect<unknown>(key).globalValue;
    if (!isRecord(env)) return [];
    // null removes the variable from terminals: nothing to discover.
    return Object.entries(env)
      .filter(([name, value]) => this.isConfigDirName(name) && value !== null)
      .map(([, value]) => value);
  }

  private environmentValues(): unknown[] {
    return Object.entries(this.deps.hostEnv)
      .filter(([name, value]) => this.isConfigDirName(name) && value !== undefined)
      .map(([, value]) => value);
  }

  /**
   * One entry per folder (comparison key). Settings and the environment provide the spelling Claude
   * Code is really launched with, so their value replaces a spelling derived from a folder listing.
   */
  private async merge(candidates: readonly Candidate[]): Promise<Map<string, MergedCandidate>> {
    const merged = new Map<string, MergedCandidate>();
    for (const candidate of candidates) {
      const folderKey =
        candidate.configDir.kind === 'custom'
          ? (await this.deps.keys.identify(candidate.configDir.path)).key
          : undefined;
      const mapKey = folderKey === undefined ? 'default' : `custom:${folderKey}`;
      const explicit = EXPLICIT_SOURCES.has(candidate.source);
      const entry = merged.get(mapKey);
      if (entry === undefined) {
        merged.set(mapKey, {
          configDir: candidate.configDir,
          folderKey,
          sources: [candidate.source],
          explicit,
        });
        continue;
      }
      if (!entry.sources.includes(candidate.source)) entry.sources.push(candidate.source);
      if (explicit && !entry.explicit) {
        entry.configDir = candidate.configDir;
        entry.explicit = true;
      }
    }
    return merged;
  }

  private async describe(
    entry: MergedCandidate,
    managed: ManagedFolders,
  ): Promise<DiscoveredFolder> {
    const { platform } = this.deps;
    const folder =
      entry.configDir.kind === 'default' ? platform.defaultClaudeConfigDir() : entry.configDir.path;
    return {
      configDir: entry.configDir,
      displayPath: platform.paths.toDisplayPath(folder),
      sources: [...entry.sources],
      looksLikeClaudeConfig: await this.looksLikeClaudeConfig(folder, entry.configDir.kind),
      alreadyManaged:
        entry.folderKey === undefined
          ? managed.hasDefault
          : managed.customKeys.has(entry.folderKey),
    };
  }

  /** projects/ (folder), settings.json or .claude.json inside the folder; ~/.claude.json for the default. */
  private async looksLikeClaudeConfig(
    folder: string,
    kind: ConfigDirRef['kind'],
  ): Promise<boolean> {
    const { fs, platform } = this.deps;
    const lib = pathLibrary(platform);
    const markers: Array<readonly [string, ReadonlySet<FileStat['type']>]> = [
      [lib.join(folder, 'projects'), FOLDER_MARKER_TYPES],
      [lib.join(folder, 'settings.json'), FILE_MARKER_TYPES],
      [lib.join(folder, '.claude.json'), FILE_MARKER_TYPES],
    ];
    if (kind === 'default')
      markers.push([platform.defaultClaudeGlobalConfigFile(), FILE_MARKER_TYPES]);
    for (const [path, types] of markers) {
      if (await hasEntry(fs, path, types)) return true;
    }
    return false;
  }
}
