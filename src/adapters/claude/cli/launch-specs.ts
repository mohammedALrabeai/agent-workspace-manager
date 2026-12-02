/**
 * Terminal launch specifications for Claude Code (ADR-0006, ADR-0011):
 *  - every spec runs the validated executable DIRECTLY (no shell) with a fixed argument array;
 *  - account labels only name the terminal, they never become arguments;
 *  - the environment is the account overlay (buildAccountEnvironment, 'interactive' or 'login');
 *  - a fork from another account's transcript ALWAYS carries `--fork-session` (without it the process
 *    would keep appending to the source account's file) and refuses transcripts that already lie inside
 *    the target account's own folder.
 * Version gates are the caller's job (the interface carries no version): `login` needs `auth`
 * subcommands (>= 2.1.41) and `forkFromTranscript` needs `resumeByTranscriptPath` (ClaudeRuntime).
 */
import * as nodePath from 'node:path';
import { AwmError } from '../../../core/errors';
import {
  ACCOUNT_COLORS,
  MAX_LABEL_LENGTH,
  type AccountColor,
  type ConfigDirRef,
} from '../../../domain/account';
import { isUuid } from '../../../shared/clock';
import { isFullyQualifiedPath, type PlatformAdapter, type PlatformId } from '../../platforms';
import type { TerminalLaunchSpec } from '../../vscode/ports';
import type { LaunchSpecBuilder, LoginMethod } from '../types';
import { buildAccountEnvironment, type HostEnvironment } from './environment';
import { assertBatchLaunchSafe } from './launch-safety';

export const TERMINAL_NAME_PREFIX = 'Claude Code';
export const TERMINAL_ICON_ID = 'account';
export const FORK_SESSION_FLAG = '--fork-session';
export const TRANSCRIPT_EXTENSION = '.jsonl';
const CONTINUE_ARGS: readonly string[] = Object.freeze(['--continue']);

/** Account colour → theme colour id (docs/specifications/DESIGN_SYSTEM.md, "Account colours"). */
export const TERMINAL_COLOR_IDS: Readonly<Record<AccountColor, string>> = Object.freeze({
  blue: 'terminal.ansiBlue',
  green: 'terminal.ansiGreen',
  yellow: 'terminal.ansiYellow',
  orange: 'charts.orange',
  red: 'terminal.ansiRed',
  purple: 'charts.purple',
  magenta: 'terminal.ansiMagenta',
  cyan: 'terminal.ansiCyan',
  gray: 'disabledForeground',
});

export interface LaunchSpecBuilderDeps {
  /** Environment the terminals inherit (used for the overlay's findings only). */
  readonly hostEnv: HostEnvironment;
  readonly platform: Pick<PlatformAdapter, 'info' | 'paths'>;
  /** Current `terminal.skipIdeAutoInstall` setting. */
  readonly settings: () => { readonly skipIdeAutoInstall: boolean };
  /** Canonical absolute config dir of an account as Claude Code resolves it (ClaudeLayout.configDirPath). */
  readonly configDirPath: (account: ConfigDirRef) => string;
  /** Colour of the account (registry lookup); no tab colour when undefined. */
  readonly colorOf?: (account: ConfigDirRef) => AccountColor | undefined;
}

interface SpecRequest {
  readonly executable: string;
  readonly account: ConfigDirRef;
  readonly label: string;
  readonly cwd: string;
  readonly purpose: 'interactive' | 'login';
  readonly args: readonly string[];
}

/** C0/C1 controls and Unicode bidi marks/embeddings/overrides/isolates ("Trojan Source" spoofing). */
const UNSAFE_NAME_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- removing control characters is the purpose of this pattern
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function invalid(field: string, reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason } });
}

function requireAbsolute(value: string, field: string, platform: PlatformId): string {
  if (typeof value !== 'string' || !isFullyQualifiedPath(platform, value))
    throw invalid(field, 'not-absolute');
  return value;
}

/**
 * "Claude Code · <label>": control and bidi-override characters become spaces, whitespace is collapsed and
 * the label is cut to MAX_LABEL_LENGTH characters ("Claude Code" alone when nothing is left).
 */
export function terminalName(label: string): string {
  const text = typeof label === 'string' ? label : '';
  const clean = text
    .normalize('NFC')
    .replace(UNSAFE_NAME_CHARACTERS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const bounded = Array.from(clean).slice(0, MAX_LABEL_LENGTH).join('').trimEnd();
  return bounded === '' ? TERMINAL_NAME_PREFIX : `${TERMINAL_NAME_PREFIX} · ${bounded}`;
}

/** Theme colour id of an account colour; undefined for no or unknown colours. */
export function terminalColorId(color: unknown): string | undefined {
  return typeof color === 'string' && (ACCOUNT_COLORS as readonly string[]).includes(color)
    ? TERMINAL_COLOR_IDS[color as AccountColor]
    : undefined;
}

/** `auth login` plus the chosen method's flag; never `--email` (no pre-filled identities). */
export function loginArgs(method: LoginMethod): readonly string[] {
  switch (method) {
    case 'claudeai':
      return Object.freeze(['auth', 'login']);
    case 'console':
      return Object.freeze(['auth', 'login', '--console']);
    case 'sso':
      return Object.freeze(['auth', 'login', '--sso']);
    default:
      throw invalid('loginMethod', 'unknown');
  }
}

/** `--resume <uuid>` (lower-cased, like transcript file names); AWM-VAL-001 for anything but a UUID. */
export function resumeArgs(sessionId: string): readonly string[] {
  if (typeof sessionId !== 'string' || !isUuid(sessionId)) throw invalid('sessionId', 'not-a-uuid');
  return Object.freeze(['--resume', sessionId.toLowerCase()]);
}

/** `--resume <transcript> --fork-session`: the fork flag is part of the shape, never optional. */
export function forkArgs(transcriptPath: string): readonly string[] {
  return Object.freeze(['--resume', transcriptPath, FORK_SESSION_FLAG]);
}

function hasDotSegment(path: string, platform: PlatformId): boolean {
  const separators = platform === 'win32' ? /[\\/]/ : /\//;
  return path.split(separators).some((segment) => segment === '.' || segment === '..');
}

function isTranscriptFile(path: string, platform: PlatformId): boolean {
  const lib = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  return path.endsWith(TRANSCRIPT_EXTENSION) && lib.basename(path) !== TRANSCRIPT_EXTENSION;
}

export class DefaultLaunchSpecBuilder implements LaunchSpecBuilder {
  constructor(private readonly deps: LaunchSpecBuilderDeps) {}

  interactive(
    executable: string,
    account: ConfigDirRef,
    label: string,
    cwd: string,
  ): TerminalLaunchSpec {
    return this.build({ executable, account, label, cwd, purpose: 'interactive', args: [] });
  }

  login(
    executable: string,
    account: ConfigDirRef,
    label: string,
    method: LoginMethod,
    cwd: string,
  ): TerminalLaunchSpec {
    return this.build({
      executable,
      account,
      label,
      cwd,
      purpose: 'login',
      args: loginArgs(method),
    });
  }

  resume(
    executable: string,
    account: ConfigDirRef,
    label: string,
    sessionId: string,
    cwd: string,
  ): TerminalLaunchSpec {
    return this.build({
      executable,
      account,
      label,
      cwd,
      purpose: 'interactive',
      args: resumeArgs(sessionId),
    });
  }

  continueLatest(
    executable: string,
    account: ConfigDirRef,
    label: string,
    cwd: string,
  ): TerminalLaunchSpec {
    return this.build({
      executable,
      account,
      label,
      cwd,
      purpose: 'interactive',
      args: CONTINUE_ARGS,
    });
  }

  /**
   * Refuses (AWM-VAL-001) a transcript path that is relative, not normalized ("." / ".." segments), not a
   * `.jsonl` file, or inside the TARGET account's own config dir (PathService.isInside: segment-aware,
   * case-folded where the platform folds case). Paths are expected in canonical form (catalog/layout).
   */
  forkFromTranscript(
    executable: string,
    target: ConfigDirRef,
    label: string,
    transcriptPath: string,
    cwd: string,
  ): TerminalLaunchSpec {
    const transcript = this.requireForeignTranscript(target, transcriptPath);
    return this.build({
      executable,
      account: target,
      label,
      cwd,
      purpose: 'interactive',
      args: forkArgs(transcript),
    });
  }

  private requireForeignTranscript(target: ConfigDirRef, transcriptPath: string): string {
    const platform = this.deps.platform.info.id;
    if (typeof transcriptPath !== 'string' || transcriptPath === '')
      throw invalid('transcriptPath', 'empty');
    if (transcriptPath.includes('\0')) throw invalid('transcriptPath', 'nul-byte');
    if (!isFullyQualifiedPath(platform, transcriptPath))
      throw invalid('transcriptPath', 'relative');
    if (hasDotSegment(transcriptPath, platform)) throw invalid('transcriptPath', 'not-normalized');
    if (!isTranscriptFile(transcriptPath, platform)) throw invalid('transcriptPath', 'not-jsonl');
    const targetDir = requireAbsolute(this.deps.configDirPath(target), 'targetConfigDir', platform);
    if (this.deps.platform.paths.isInside(transcriptPath, targetDir)) {
      throw invalid('transcriptPath', 'inside-target-config-dir');
    }
    return transcriptPath;
  }

  private build(request: SpecRequest): TerminalLaunchSpec {
    const platform = this.deps.platform.info.id;
    const executable = requireAbsolute(request.executable, 'executable', platform);
    const cwd = requireAbsolute(request.cwd, 'cwd', platform);
    assertBatchLaunchSafe(executable, request.args, platform);
    const { overlay } = buildAccountEnvironment(request.account, this.deps.hostEnv, {
      purpose: request.purpose,
      platform,
      skipIdeAutoInstall: this.deps.settings().skipIdeAutoInstall,
    });
    const colorId = terminalColorId(this.deps.colorOf?.(request.account));
    return Object.freeze({
      name: terminalName(request.label),
      executable,
      args: Object.freeze([...request.args]),
      cwd,
      env: overlay,
      iconId: TERMINAL_ICON_ID,
      ...(colorId === undefined ? {} : { colorId }),
    });
  }
}
