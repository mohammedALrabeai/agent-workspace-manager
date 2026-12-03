/**
 * Facts about the host application (VSCODE_API_CAPABILITIES.md §7): product name, embedder, UI kind,
 * remote authority type, VS Code version and display language. Used for diagnostics and to decide the
 * limited mode (remote, web); never to gate features on a fork's name.
 */
import * as vscode from 'vscode';
import type { EnvironmentInfo } from './ports';

export function createEnvironmentInfo(): EnvironmentInfo {
  const remoteName = vscode.env.remoteName;
  return {
    appName: vscode.env.appName,
    appHost: vscode.env.appHost,
    uiKind: vscode.env.uiKind === vscode.UIKind.Web ? 'web' : 'desktop',
    ...(remoteName === undefined || remoteName === '' ? {} : { remoteName }),
    vscodeVersion: vscode.version,
    language: vscode.env.language,
  };
}
