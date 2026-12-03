/**
 * WorkspacePort over `vscode.workspace`: what the window shows, its trust, and changes to both.
 *
 * Kinds (first match wins):
 *  - 'empty': no folder is open (also a saved workspace whose folders were all removed);
 *  - 'folder': one folder and no workspace file;
 *  - 'workspace-file': a saved `.code-workspace` file (`workspaceFile` is its path when on disk);
 *  - 'untitled-multi-root': an untitled workspace, or several folders without a workspace file.
 * Only folders on the local file system are listed; folders with other schemes (remote, virtual) and a
 * workspace file that is not on disk set `hasNonFileFolders`, which makes the window non-bindable.
 * `onDidChange` fires when folders are added or removed; `onDidGrantTrust` when the user trusts the
 * workspace (VS Code has no event for losing trust; that needs a reload).
 */
import * as vscode from 'vscode';
import type { Event } from '../../core/events';
import type { WorkspaceDescriptor, WorkspaceKind } from '../../domain/workspace';
import type { WorkspacePort } from './ports';

const FILE_SCHEME = 'file';
const UNTITLED_SCHEME = 'untitled';

function workspaceKind(folderCount: number, workspaceFile: vscode.Uri | undefined): WorkspaceKind {
  if (folderCount === 0) return 'empty';
  if (workspaceFile === undefined) return folderCount === 1 ? 'folder' : 'untitled-multi-root';
  return workspaceFile.scheme === UNTITLED_SCHEME ? 'untitled-multi-root' : 'workspace-file';
}

/** Snapshot of the window's workspace (see the module comment for the rules). */
export function describeWorkspace(): WorkspaceDescriptor {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const workspaceFile = vscode.workspace.workspaceFile;
  const kind = workspaceKind(folders.length, workspaceFile);
  const localWorkspaceFile =
    kind === 'workspace-file' && workspaceFile?.scheme === FILE_SCHEME
      ? workspaceFile.fsPath
      : undefined;
  const remoteWorkspaceFile = kind === 'workspace-file' && localWorkspaceFile === undefined;
  const name = vscode.workspace.name;
  return {
    kind,
    folders: folders
      .filter((folder) => folder.uri.scheme === FILE_SCHEME)
      .map((folder) => folder.uri.fsPath),
    ...(localWorkspaceFile === undefined ? {} : { workspaceFile: localWorkspaceFile }),
    ...(name === undefined ? {} : { name }),
    trusted: vscode.workspace.isTrusted,
    hasNonFileFolders:
      remoteWorkspaceFile || folders.some((folder) => folder.uri.scheme !== FILE_SCHEME),
  };
}

export class VscodeWorkspacePort implements WorkspacePort {
  readonly onDidChange: Event<WorkspaceDescriptor> = (listener) =>
    vscode.workspace.onDidChangeWorkspaceFolders(() => listener(describeWorkspace()));

  readonly onDidGrantTrust: Event<void> = (listener) =>
    vscode.workspace.onDidGrantWorkspaceTrust(() => listener());

  describe(): WorkspaceDescriptor {
    return describeWorkspace();
  }
}
