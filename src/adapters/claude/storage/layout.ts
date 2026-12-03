/**
 * ClaudeLayout: read-only knowledge of one Claude Code configuration directory
 * (docs/research/SESSION_STORAGE_RESEARCH.md §2–§3, §5, §7.1–§7.2):
 *
 *   <configDir>/projects/<encoded-cwd>/<sessionId>.jsonl          transcript (regular file)
 *   <configDir>/projects/<encoded-cwd>/<sessionId>/subagents/     sidecar folders that belong with it
 *   <configDir>/projects/<encoded-cwd>/<sessionId>/tool-results/
 *   <configDir>/file-history/<sessionId>/                         checkpoints (copied only on request)
 *   <configDir>/settings.json                                     only `cleanupPeriodDays` is ever used
 *
 * Nothing is written. Links below `projects/` and `file-history/` are never followed: a linked project
 * folder or transcript is refused with AWM-FS-005, and linked sidecar folders are left out (Claude Code
 * refuses or skips them as well). Path syntax follows the injected platform, so the Windows layout is
 * testable on any host; the default account resolves to the platform's default config dir (`~/.claude`).
 */
import * as nodePath from 'node:path';

import { AwmError, toAwmError } from '../../../core/errors';
import { NULL_LOGGER, type Logger } from '../../../core/logger';
import type { ConfigDirRef } from '../../../domain/account';
import type { FileSystem } from '../../../infrastructure/fs/types';
import { isSensitiveRelativePath } from '../../../shared/sensitive-files';
import { isFullyQualifiedPath, type PlatformAdapter } from '../../platforms';
import type { ClaudeLayout, ProjectDirNameCandidates, SessionArtifacts } from '../types';
import { entryKindOf, requireSessionFolder, requireTranscriptFile } from './fs-entries';
import {
  FILE_HISTORY_DIR_NAME,
  PROJECTS_DIR_NAME,
  SESSION_SIDECAR_DIR_NAMES,
  SETTINGS_FILE_NAME,
  TRANSCRIPT_EXTENSION,
  isTranscriptFileName,
  requireProjectDirName,
  requireSessionId,
} from './names';
import { encodeProjectDirName, projectDirNameCandidates } from './project-dir-name';

/** settings.json is a small document; anything larger is not read (AWM-FS-008 inside readText). */
export const SETTINGS_MAX_BYTES = 256 * 1024;

const CLEANUP_PERIOD_DAYS_KEY = 'cleanupPeriodDays';
const BYTE_ORDER_MARK = /^\uFEFF/;

export interface ClaudeLayoutServiceOptions {
  readonly fs: FileSystem;
  readonly platform: PlatformAdapter;
  readonly logger?: Logger;
}

export class ClaudeLayoutService implements ClaudeLayout {
  private readonly fs: FileSystem;
  private readonly platform: PlatformAdapter;
  private readonly logger: Logger;
  private readonly path: nodePath.PlatformPath;

  constructor(options: ClaudeLayoutServiceOptions) {
    this.fs = options.fs;
    this.platform = options.platform;
    this.logger = options.logger ?? NULL_LOGGER;
    this.path = options.platform.info.id === 'win32' ? nodePath.win32 : nodePath.posix;
  }

  /**
   * Config dir used for reading: the platform default for the default account (CLAUDE_CONFIG_DIR unset), the
   * exact stored string for a custom one (ADR-0009). AWM-CFG-002 when a custom value is not absolute.
   */
  configDirPath(account: ConfigDirRef): string {
    if (account.kind === 'default') return this.platform.defaultClaudeConfigDir();
    if (!isFullyQualifiedPath(this.platform.info.id, account.path)) {
      throw new AwmError('AWM-CFG-002', { details: { reason: 'config-dir-not-absolute' } });
    }
    return account.path;
  }

  projectsDir(configDirPath: string): string {
    return this.path.join(this.requireAbsolute(configDirPath), PROJECTS_DIR_NAME);
  }

  encodeProjectDirName(canonicalCwd: string): string {
    return encodeProjectDirName(canonicalCwd);
  }

  projectDirNameCandidates(canonicalCwd: string): ProjectDirNameCandidates {
    return projectDirNameCandidates(canonicalCwd);
  }

  isTranscriptFileName(name: string): boolean {
    return isTranscriptFileName(name);
  }

  /**
   * Files that make up one session. The session id must be a UUID and the project folder name one plain
   * segment (AWM-VAL-001, checked before any path is built). The project folder must be a real directory and
   * the transcript a regular file (AWM-FS-005 for links, AWM-SES-001 when missing). Sidecar folders and the
   * checkpoint folder are listed only when they are real directories.
   */
  async sessionArtifacts(
    configDirPath: string,
    projectDirName: string,
    sessionId: string,
  ): Promise<SessionArtifacts> {
    const id = requireSessionId(sessionId);
    const folderName = requireProjectDirName(projectDirName);
    const projectDir = this.path.join(this.projectsDir(configDirPath), folderName);
    await requireSessionFolder(this.fs, projectDir);
    const transcript = this.path.join(projectDir, `${id}${TRANSCRIPT_EXTENSION}`);
    await requireTranscriptFile(this.fs, transcript);
    const sidecarDirs = await this.sidecarDirs(this.path.join(projectDir, id));
    const fileHistoryDir = await this.fileHistoryDir(configDirPath, id);
    return fileHistoryDir === undefined
      ? { transcript, sidecarDirs }
      : { transcript, sidecarDirs, fileHistoryDir };
  }

  /**
   * `cleanupPeriodDays` from `<configDir>/settings.json` (read with a 256 KiB cap). Only that key is looked
   * at and nothing of the file is logged; a missing, unreadable or invalid file gives undefined. A linked
   * settings.json (dotfiles setups) is followed, except when it resolves to a protected file such as
   * `.credentials.json` (src/shared/sensitive-files.ts), which is never read.
   */
  async readCleanupPeriodDays(configDirPath: string): Promise<number | undefined> {
    const file = this.path.join(this.requireAbsolute(configDirPath), SETTINGS_FILE_NAME);
    let text: string;
    try {
      if (await this.linksToProtectedFile(file)) {
        this.logger.warn('settings.json links to a protected file; retention setting not read');
        return undefined;
      }
      text = await this.fs.readText(file, { maxBytes: SETTINGS_MAX_BYTES });
    } catch (error) {
      this.logger.debug('Retention setting is not readable', { code: toAwmError(error).code });
      return undefined;
    }
    return cleanupPeriodDaysOf(text);
  }

  private async linksToProtectedFile(file: string): Promise<boolean> {
    if (entryKindOf(await this.fs.lstat(file)) !== 'link') return false;
    return isSensitiveRelativePath(await this.fs.realpath(file));
  }

  private async sidecarDirs(sessionDir: string): Promise<string[]> {
    if (!(await this.isRealDirectory(sessionDir, 'session'))) return [];
    const found: string[] = [];
    for (const name of SESSION_SIDECAR_DIR_NAMES) {
      const dir = this.path.join(sessionDir, name);
      if (await this.isRealDirectory(dir, name)) found.push(dir);
    }
    return found;
  }

  private async fileHistoryDir(
    configDirPath: string,
    sessionId: string,
  ): Promise<string | undefined> {
    const root = this.path.join(configDirPath, FILE_HISTORY_DIR_NAME);
    if (!(await this.isRealDirectory(root, FILE_HISTORY_DIR_NAME))) return undefined;
    const dir = this.path.join(root, sessionId);
    return (await this.isRealDirectory(dir, 'file-history-session')) ? dir : undefined;
  }

  /** True for a real directory. A link is logged (folder role only, never a path) and treated as absent. */
  private async isRealDirectory(path: string, role: string): Promise<boolean> {
    const kind = entryKindOf(await this.fs.lstat(path));
    if (kind === 'link')
      this.logger.warn('Linked folder in a Claude config dir ignored', { folder: role });
    return kind === 'directory';
  }

  private requireAbsolute(configDirPath: string): string {
    if (!isFullyQualifiedPath(this.platform.info.id, configDirPath)) {
      throw new AwmError('AWM-VAL-001', {
        details: { field: 'configDirPath', reason: 'not-absolute' },
      });
    }
    return configDirPath;
  }
}

/**
 * The allow-listed `cleanupPeriodDays` value of a settings.json text: an integer >= 1 (Claude Code's own
 * validation), otherwise undefined. No other key is read and inherited (prototype) keys never count.
 */
export function cleanupPeriodDaysOf(settingsText: string): number | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(settingsText.replace(BYTE_ORDER_MARK, ''));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  if (!Object.hasOwn(parsed, CLEANUP_PERIOD_DAYS_KEY)) return undefined;
  const value: unknown = (parsed as Readonly<Record<string, unknown>>)[CLEANUP_PERIOD_DAYS_KEY];
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}
