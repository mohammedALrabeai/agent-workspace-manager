/**
 * Environment support (docs/research/COMPATIBILITY_LIMITATIONS.md §6, §7.13–§7.14, §10.9;
 * docs/specifications/COMPATIBILITY_MATRIX.md "Host environments").
 *
 * Version 1 supports local desktop windows whose workspace folders live on the file system:
 *  - VS Code for the Web (vscode.dev, github.dev, code-server's web UI) cannot run the Claude Code CLI;
 *  - remote windows (SSH, WSL, Dev Containers, Codespaces, tunnels) keep their accounts on the remote
 *    machine, which v1 does not manage;
 *  - virtual (non-file) workspace folders have no local path to bind, launch in or match sessions with.
 * VS Code forks (Cursor, VSCodium, Devin Desktop, ...) are allowed but flagged as untested.
 *
 * Pure: the caller passes the facts the VS Code adapter observed; nothing here touches VS Code or the disk.
 */
import type { EnvironmentInfo } from '../../adapters/vscode/ports';
import type { WorkspaceDescriptor } from '../../domain/workspace';

/** `vscode.env.appName` of Microsoft's builds ("Visual Studio Code", "Visual Studio Code - Insiders"). */
export const VSCODE_APP_NAME_PREFIX = 'Visual Studio Code';

export type EnvironmentSupportReason =
  /** VS Code for the Web: no local extension host process that could start the CLI. */
  | 'web'
  /** A remote window: accounts live on the remote machine or container. */
  | 'remote'
  /** At least one workspace folder is not on the local file system (virtual workspace). */
  | 'non-file-workspace'
  /** Supported, but the editor is a VS Code fork this release was not tested with. */
  | 'fork-untested';

export interface EnvironmentSupport {
  /** False: the extension runs in limited (read-only) mode in this window. */
  readonly supported: boolean;
  /** Why the window is unsupported, or 'fork-untested' for a supported but untested editor. */
  readonly reason?: EnvironmentSupportReason;
  /** Kind of remote ("ssh-remote", "wsl", "dev-container", "codespaces", ...) for remote windows. */
  readonly remoteName?: string;
  /** Name of the editor as reported by VS Code. */
  readonly appName: string;
}

function remoteNameOf(info: EnvironmentInfo): string | undefined {
  const name = typeof info.remoteName === 'string' ? info.remoteName.trim() : '';
  return name === '' ? undefined : name;
}

/**
 * Classifies the current window. The most limiting reason wins: web, then remote, then a non-file
 * workspace; only a fully supported window can be reported as an untested fork.
 */
export function evaluateEnvironment(
  info: EnvironmentInfo,
  descriptor?: WorkspaceDescriptor,
): EnvironmentSupport {
  const appName = info.appName;
  const remoteName = remoteNameOf(info);
  const remote = remoteName === undefined ? {} : { remoteName };
  if (info.uiKind === 'web') return { supported: false, reason: 'web', ...remote, appName };
  if (remoteName !== undefined) return { supported: false, reason: 'remote', remoteName, appName };
  if (descriptor?.hasNonFileFolders === true) {
    return { supported: false, reason: 'non-file-workspace', appName };
  }
  if (!appName.startsWith(VSCODE_APP_NAME_PREFIX)) {
    return { supported: true, reason: 'fork-untested', appName };
  }
  return { supported: true, appName };
}
