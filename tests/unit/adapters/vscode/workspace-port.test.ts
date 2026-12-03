import { beforeEach, describe, expect, it } from 'vitest';
import {
  describeWorkspace,
  VscodeWorkspacePort,
} from '../../../../src/adapters/vscode/workspace-port';
import type { WorkspaceDescriptor } from '../../../../src/domain/workspace';
import { fake, Uri } from '../../../support/vscode-fake';

function folders(...uris: Uri[]): Array<{ uri: Uri; name: string; index: number }> {
  return uris.map((uri, index) => ({ uri, name: `folder-${index}`, index }));
}

beforeEach(() => {
  fake.reset();
});

describe('describeWorkspace', () => {
  it('describes an empty window', () => {
    expect(describeWorkspace()).toEqual({
      kind: 'empty',
      folders: [],
      trusted: true,
      hasNonFileFolders: false,
    });
    fake.setWorkspaceFolders([]);
    expect(describeWorkspace().kind).toBe('empty');
  });

  it('describes a single folder', () => {
    fake.setWorkspaceFolders(['/work/app']);
    expect(describeWorkspace()).toEqual({
      kind: 'folder',
      folders: ['/work/app'],
      name: 'app',
      trusted: true,
      hasNonFileFolders: false,
    });
  });

  it('describes a saved workspace file with its path', () => {
    fake.setWorkspaceFolders(['/work/app', '/work/lib'], '/work/team.code-workspace');
    expect(describeWorkspace()).toEqual({
      kind: 'workspace-file',
      folders: ['/work/app', '/work/lib'],
      workspaceFile: '/work/team.code-workspace',
      name: 'app',
      trusted: true,
      hasNonFileFolders: false,
    });
    fake.setWorkspaceFolders(['/work/app'], '/work/single.code-workspace');
    expect(describeWorkspace()).toMatchObject({
      kind: 'workspace-file',
      workspaceFile: '/work/single.code-workspace',
    });
  });

  it('treats a saved workspace without folders as an empty window', () => {
    fake.setWorkspaceFolders([], '/work/team.code-workspace');
    const descriptor = describeWorkspace();
    expect(descriptor.kind).toBe('empty');
    expect(descriptor.workspaceFile).toBeUndefined();
  });

  it('describes untitled multi-root workspaces', () => {
    fake.state.workspaceFolders = folders(Uri.file('/work/a'), Uri.file('/work/b'));
    fake.state.workspaceFile = Uri.parse('untitled:Untitled-1.code-workspace');
    expect(describeWorkspace()).toMatchObject({
      kind: 'untitled-multi-root',
      folders: ['/work/a', '/work/b'],
      hasNonFileFolders: false,
    });
    expect(describeWorkspace().workspaceFile).toBeUndefined();

    fake.state.workspaceFile = undefined;
    expect(describeWorkspace().kind).toBe('untitled-multi-root');
  });

  it('lists only local folders and flags the others', () => {
    fake.state.workspaceFolders = folders(Uri.parse('vscode-vfs://github/org/repo'));
    expect(describeWorkspace()).toMatchObject({
      kind: 'folder',
      folders: [],
      hasNonFileFolders: true,
    });

    fake.state.workspaceFolders = folders(Uri.file('/work/a'), Uri.parse('vscode-remote://ssh/b'));
    fake.state.workspaceFile = Uri.file('/work/mixed.code-workspace');
    expect(describeWorkspace()).toMatchObject({
      kind: 'workspace-file',
      folders: ['/work/a'],
      workspaceFile: '/work/mixed.code-workspace',
      hasNonFileFolders: true,
    });
  });

  it('flags a workspace file that is not on disk and gives no path for it', () => {
    fake.state.workspaceFolders = folders(Uri.file('/home/dev/app'));
    fake.state.workspaceFile = Uri.parse(
      'vscode-remote://ssh-remote+box/home/dev/app.code-workspace',
    );
    const descriptor = describeWorkspace();
    expect(descriptor).toMatchObject({ kind: 'workspace-file', hasNonFileFolders: true });
    expect(descriptor.workspaceFile).toBeUndefined();
  });

  it('reports the trust state', () => {
    fake.state.isTrusted = false;
    expect(describeWorkspace().trusted).toBe(false);
  });
});

describe('VscodeWorkspacePort', () => {
  it('describes the current workspace', () => {
    fake.setWorkspaceFolders(['/work/app']);
    expect(new VscodeWorkspacePort().describe().kind).toBe('folder');
  });

  it('publishes a fresh descriptor when folders change, until disposed', () => {
    const port = new VscodeWorkspacePort();
    const seen: WorkspaceDescriptor[] = [];
    const subscription = port.onDidChange((descriptor) => seen.push(descriptor));
    fake.setWorkspaceFolders(['/work/app']);
    fake.fireWorkspaceFoldersChange();
    subscription.dispose();
    fake.fireWorkspaceFoldersChange();
    expect(seen.map((d) => d.kind)).toEqual(['folder']);
    expect(seen[0]?.folders).toEqual(['/work/app']);
  });

  it('forwards trust grants, until disposed', () => {
    fake.state.isTrusted = false;
    const port = new VscodeWorkspacePort();
    let grants = 0;
    const subscription = port.onDidGrantTrust(() => {
      grants += 1;
    });
    fake.grantWorkspaceTrust();
    expect(port.describe().trusted).toBe(true);
    subscription.dispose();
    fake.grantWorkspaceTrust();
    expect(grants).toBe(1);
  });
});
