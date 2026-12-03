/**
 * DefaultResumeService (SESSION_MANAGEMENT_SPECIFICATION.md §4, ADR-0006):
 *  - a session of the target account is resumed in a dedicated terminal that runs
 *    `claude --resume <uuid>` directly (no shell) with that account's environment, in the session's
 *    recorded cwd - or in the first workspace folder, with the warning 'cwd-missing', when that folder is
 *    gone;
 *  - a session stored in ANOTHER account is never resumed in place: the result is the explicit import plan
 *    of the history-sharing specification (fork, the preferred method);
 *  - `claude --continue` for an account in a folder.
 * Warnings: 'possibly-in-use' (transcript modified in the last 60 s: a concurrent resume forks the
 * history), 'unsupported-cli' (the CLI's version is unknown or older than the supported range) and
 * 'old-cli-same-project-only' (before 2.1.223 `--resume <id>` searches only the current project).
 * Nothing is launched here: callers assert workspace trust ('resume-session') before they launch the
 * returned spec. Custom account folders must exist (AWM-CFG-001), because the CLI would create a missing
 * one; without a selected Claude Code executable no command can be built (AWM-CMP-001).
 */
import * as nodePath from 'node:path';

import { supportStatus } from '../../adapters/claude/cli';
import { PROJECTS_DIR_NAME, TRANSCRIPT_EXTENSION } from '../../adapters/claude/storage';
import type {
  ClaudeCapabilities,
  ClaudeRuntime,
  LaunchSpecBuilder,
} from '../../adapters/claude/types';
import { isFullyQualifiedPath, toPlatformId } from '../../adapters/platforms';
import type { PlatformId } from '../../adapters/platforms/types';
import type { TerminalLaunchSpec } from '../../adapters/vscode/ports';
import { AwmError } from '../../core/errors';
import type { SessionSummary } from '../../domain/session';
import type { FileStat, FileSystem } from '../../infrastructure/fs/types';
import type { Clock } from '../../shared/clock';
import type { AccountService, AccountView } from '../accounts/types';
import {
  invalidInput,
  isRecentlyModified,
  ownerOf,
  requireAbsolutePath,
  requireAccountId,
  requireSessionSummary,
  requireUsableAccountFolder,
} from './session-checks';
import type { ResumePlan, ResumeService, ResumeWarning, SessionImportService } from './types';

export interface ResumeServiceDeps {
  readonly accounts: Pick<AccountService, 'get'>;
  readonly runtime: Pick<ClaudeRuntime, 'current' | 'capabilities'>;
  readonly launchSpecs: Pick<LaunchSpecBuilder, 'resume' | 'continueLatest'>;
  /** Plans the import (fork) of sessions that belong to another account. */
  readonly importService: Pick<SessionImportService, 'plan'>;
  readonly fs: Pick<FileSystem, 'stat' | 'lstat'>;
  readonly clock: Clock;
  /** Folders of this window's workspace: the first one is the fallback working directory. */
  readonly workspaceFolders: () => readonly string[];
  /** Path rules (default: the host platform). */
  readonly platform?: PlatformId;
}

interface ResumeCli {
  readonly executable: string;
  readonly capabilities: ClaudeCapabilities | undefined;
  /** Version known and within the supported range. */
  readonly supported: boolean;
}

export class DefaultResumeService implements ResumeService {
  private readonly platform: PlatformId;
  private readonly path: nodePath.PlatformPath;

  constructor(private readonly deps: ResumeServiceDeps) {
    this.platform = deps.platform ?? toPlatformId(process.platform);
    this.path = this.platform === 'win32' ? nodePath.win32 : nodePath.posix;
  }

  async planResume(session: SessionSummary, targetAccountId: string): Promise<ResumePlan> {
    const summary = requireSessionSummary(session, this.platform);
    const targetId = requireAccountId(targetAccountId, 'targetAccountId');
    if (ownerOf(summary) !== targetId) {
      return {
        kind: 'cross-account',
        importPlan: await this.deps.importService.plan(summary, targetId, 'fork'),
      };
    }
    const account = await this.deps.accounts.get(targetId);
    this.requireAccountSession(summary, account);
    requireUsableAccountFolder(account);
    const cli = await this.cli();
    const transcript = await this.transcript(summary.location.filePath);
    const warnings: ResumeWarning[] = [];
    if (isRecentlyModified(transcript.mtimeMs, this.deps.clock.now().getTime())) {
      warnings.push('possibly-in-use');
    }
    const cwd = await this.workingDirectory(summary.cwd, warnings);
    if (!cli.supported) warnings.push('unsupported-cli');
    if (cli.capabilities !== undefined && !cli.capabilities.crossProjectResumeById) {
      warnings.push('old-cli-same-project-only');
    }
    const spec = this.deps.launchSpecs.resume(
      cli.executable,
      account.record.configDir,
      account.record.label,
      summary.sessionId,
      cwd,
    );
    return { kind: 'same-account', accountId: targetId, spec, warnings };
  }

  async continueLatestSpec(accountId: string, cwd: string): Promise<TerminalLaunchSpec> {
    const account = await this.deps.accounts.get(requireAccountId(accountId, 'accountId'));
    requireUsableAccountFolder(account);
    const folder = requireAbsolutePath(cwd, 'cwd', this.platform);
    if (!(await this.isDirectory(folder))) {
      throw new AwmError('AWM-FS-001', { details: { reason: 'cwd-missing' } });
    }
    const cli = await this.cli();
    return this.deps.launchSpecs.continueLatest(
      cli.executable,
      account.record.configDir,
      account.record.label,
      folder,
    );
  }

  /**
   * `--resume <id>` searches the account's own folder: the summary must name
   * `<that folder>/projects/<project>/<id>.jsonl`, as the catalog builds it.
   */
  private requireAccountSession(summary: SessionSummary, account: AccountView): void {
    const { location } = summary;
    if (location.configDir !== account.configDirPath) {
      throw invalidInput('session.location.configDir', 'not-the-account-folder');
    }
    const expected = this.path.join(
      location.configDir,
      PROJECTS_DIR_NAME,
      location.projectDirName,
      `${summary.sessionId}${TRANSCRIPT_EXTENSION}`,
    );
    if (location.filePath !== expected) {
      throw invalidInput('session.location.filePath', 'not-the-session-transcript');
    }
  }

  private async cli(): Promise<ResumeCli> {
    const selected = (await this.deps.runtime.current()).selected;
    if (selected === undefined) {
      throw new AwmError('AWM-CMP-001', { details: { reason: 'no-executable' } });
    }
    const capabilities = await this.deps.runtime.capabilities();
    const supported =
      capabilities !== undefined &&
      selected.version !== undefined &&
      supportStatus(selected.version) !== 'too-old';
    return { executable: selected.path, capabilities, supported };
  }

  /**
   * The transcript must still be a regular file in a real project folder: AWM-SES-001 when it is gone,
   * AWM-FS-005 when it or its folder is a link (Claude Code skips linked project folders as well).
   */
  private async transcript(filePath: string): Promise<FileStat> {
    const folder = await this.deps.fs.lstat(this.path.dirname(filePath));
    if (folder?.type === 'symlink' || folder?.type === 'junction') {
      throw new AwmError('AWM-FS-005', { details: { reason: 'link-refused' } });
    }
    const stat = await this.deps.fs.lstat(filePath);
    if (stat === undefined) {
      throw new AwmError('AWM-SES-001', { details: { reason: 'transcript-missing' } });
    }
    if (stat.type === 'symlink' || stat.type === 'junction') {
      throw new AwmError('AWM-FS-005', { details: { reason: 'link-refused' } });
    }
    if (stat.type !== 'file') {
      throw new AwmError('AWM-FS-002', { details: { reason: 'not-a-regular-file' } });
    }
    return stat;
  }

  /** The recorded cwd when it is an existing folder, else the first workspace folder ('cwd-missing'). */
  private async workingDirectory(
    recordedCwd: string | undefined,
    warnings: ResumeWarning[],
  ): Promise<string> {
    if (recordedCwd !== undefined && (await this.isDirectory(recordedCwd))) return recordedCwd;
    const fallback = this.deps
      .workspaceFolders()
      .find((folder) => isFullyQualifiedPath(this.platform, folder));
    if (fallback === undefined) {
      throw new AwmError('AWM-FS-001', { details: { reason: 'cwd-missing' } });
    }
    warnings.push('cwd-missing');
    return fallback;
  }

  private async isDirectory(path: string): Promise<boolean> {
    try {
      return (await this.deps.fs.stat(path))?.type === 'directory';
    } catch {
      return false;
    }
  }
}
