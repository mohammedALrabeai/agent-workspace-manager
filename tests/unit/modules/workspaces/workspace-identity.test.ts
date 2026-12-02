/**
 * Workspace identity under macOS, Windows and Linux path rules. The PathService gets an in-memory
 * realpath (symlink table) and a stat that finds nothing, so the case-sensitivity probe falls back to
 * the platform default (macOS/Windows: case-insensitive, Linux: case-sensitive) on any host.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createPathService,
  type PathService,
  type PlatformId,
} from '../../../../src/adapters/platforms';
import { AwmError } from '../../../../src/core/errors';
import type { WorkspaceDescriptor } from '../../../../src/domain/workspace';
import {
  displayNameOf,
  gitFolderOf,
  identifyWorkspace,
  MAX_DISPLAY_NAME_LENGTH,
  pathLibrary,
  sameLocationMatcher,
  sanitizeDisplayName,
  workspaceKeyOf,
  type BindableWorkspaceIdentity,
} from '../../../../src/modules/workspaces/workspace-identity';

const HOMES: Readonly<Record<PlatformId, string>> = {
  darwin: '/Users/Tester',
  linux: '/home/tester',
  win32: 'C:\\Users\\Tester',
};

/** "مشاريع-أحمد": the hamza letter has a different NFD spelling (U+0627 U+0654). */
const ARABIC_NFC = '\u0645\u0634\u0627\u0631\u064a\u0639-\u0623\u062d\u0645\u062f';
const ARABIC_NFD = ARABIC_NFC.normalize('NFD');

function enoent(): Error {
  return Object.assign(new Error('ENOENT: simulated'), { code: 'ENOENT' });
}

function pathService(
  platform: PlatformId,
  links: Readonly<Record<string, string>> = {},
): { readonly paths: PathService; readonly realpath: ReturnType<typeof vi.fn> } {
  const realpath = vi.fn(async (path: string): Promise<string> => {
    const real = links[path];
    if (real === undefined) throw enoent();
    return real;
  });
  const stat = vi.fn(async (): Promise<never> => {
    throw enoent();
  });
  const paths = createPathService({
    platform: { id: platform, arch: 'x64', release: 'test' },
    homeDir: HOMES[platform],
    realpath,
    stat,
  });
  return { paths, realpath };
}

function folder(path: string, overrides: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return { kind: 'folder', folders: [path], trusted: true, hasNonFileFolders: false, ...overrides };
}

function workspaceFile(file: string, folders: readonly string[] = []): WorkspaceDescriptor {
  return {
    kind: 'workspace-file',
    folders,
    workspaceFile: file,
    trusted: true,
    hasNonFileFolders: false,
  };
}

async function bindable(
  descriptor: WorkspaceDescriptor,
  paths: PathService,
): Promise<BindableWorkspaceIdentity> {
  const identity = await identifyWorkspace(descriptor, paths);
  if (!identity.bindable) throw new Error(`expected a bindable identity, got ${identity.reason}`);
  return identity;
}

async function rejection(promise: Promise<unknown>): Promise<AwmError> {
  const outcome = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome).toBeInstanceOf(AwmError);
  return outcome as AwmError;
}

describe('identifyWorkspace: windows that cannot be bound', () => {
  it.each([
    [{ kind: 'empty', folders: [] }, 'empty-window'],
    [
      { kind: 'untitled-multi-root', folders: ['/Users/Tester/a', '/Users/Tester/b'] },
      'untitled-multi-root',
    ],
    [{ kind: 'folder', folders: ['/Users/Tester/a'], hasNonFileFolders: true }, 'non-file'],
    [
      {
        kind: 'workspace-file',
        folders: ['/Users/Tester/a'],
        workspaceFile: '/Users/Tester/w.code-workspace',
        hasNonFileFolders: true,
      },
      'non-file',
    ],
  ] as const)('%o -> %s, without touching the file system', async (partial, reason) => {
    const { paths, realpath } = pathService('darwin');
    const descriptor: WorkspaceDescriptor = { trusted: true, hasNonFileFolders: false, ...partial };
    expect(await identifyWorkspace(descriptor, paths)).toEqual({ bindable: false, reason });
    expect(realpath).not.toHaveBeenCalled();
  });

  it('reports a folder descriptor without folders as invalid input', async () => {
    const { paths } = pathService('darwin');
    const error = await rejection(identifyWorkspace({ ...folder('/x'), folders: [] }, paths));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toMatchObject({ field: 'folders', reason: 'missing' });
  });

  it('reports a workspace-file descriptor without a file as invalid input', async () => {
    const { paths } = pathService('darwin');
    const descriptor: WorkspaceDescriptor = { ...workspaceFile(''), workspaceFile: undefined };
    const error = await rejection(identifyWorkspace(descriptor, paths));
    expect(error.details).toMatchObject({ field: 'workspaceFile', reason: 'missing' });
    const empty = await rejection(identifyWorkspace(workspaceFile(''), paths));
    expect(empty.details).toMatchObject({ field: 'workspaceFile', reason: 'missing' });
  });

  it('rejects relative folder paths (AWM-VAL-001 from the path service)', async () => {
    const { paths } = pathService('linux');
    const error = await rejection(identifyWorkspace(folder('projects/app'), paths));
    expect(error.code).toBe('AWM-VAL-001');
  });
});

describe('identifyWorkspace: folders', () => {
  it('macOS: canonical path, case-folded key, base name', async () => {
    const { paths } = pathService('darwin');
    const identity = await bindable(folder('/Users/Tester/Work/My App/'), paths);
    expect(identity).toEqual({
      bindable: true,
      kind: 'folder',
      path: '/Users/Tester/Work/My App',
      key: 'folder:/users/tester/work/my app',
      displayName: 'My App',
    });
  });

  it('Linux: keys keep the case (case-sensitive volumes)', async () => {
    const { paths } = pathService('linux');
    const upper = await bindable(folder('/home/tester/Proj'), paths);
    const lower = await bindable(folder('/home/tester/proj'), paths);
    expect(upper.key).toBe('folder:/home/tester/Proj');
    expect(lower.key).not.toBe(upper.key);
  });

  it('Windows: drive letter, separators and case are normalized', async () => {
    const { paths } = pathService('win32');
    const identity = await bindable(folder('c:/Users/Tester/Proj/'), paths);
    expect(identity.path).toBe('C:\\Users\\Tester\\Proj');
    expect(identity.key).toBe('folder:c:\\users\\tester\\proj');
    expect(identity.displayName).toBe('Proj');
    const other = await bindable(folder('C:\\USERS\\tester\\PROJ'), paths);
    expect(other.key).toBe(identity.key);
  });

  it('a symlinked spelling resolves to the same key as the real folder', async () => {
    const { paths } = pathService('darwin', {
      '/Users/Tester/link': '/Users/Tester/Projects/Real',
      '/Users/Tester/Projects/Real': '/Users/Tester/Projects/Real',
    });
    const viaLink = await bindable(folder('/Users/Tester/link'), paths);
    const direct = await bindable(folder('/Users/Tester/Projects/Real'), paths);
    expect(viaLink.key).toBe(direct.key);
    expect(viaLink.path).toBe('/Users/Tester/Projects/Real');
    expect(viaLink.displayName).toBe('Real');
  });

  it('NFC and NFD spellings of an Arabic name give one key and an NFC display name', async () => {
    const { paths } = pathService('darwin');
    const nfc = await bindable(folder(`/Users/Tester/${ARABIC_NFC}`), paths);
    const nfd = await bindable(folder(`/Users/Tester/${ARABIC_NFD}`), paths);
    expect(nfd.key).toBe(nfc.key);
    expect(nfd.path).toBe(`/Users/Tester/${ARABIC_NFC}`);
    expect(nfd.displayName).toBe(ARABIC_NFC);
  });

  it('a volume root falls back to the VS Code name, then to the path', async () => {
    const posix = pathService('linux').paths;
    expect((await bindable(folder('/', { name: 'Root' }), posix)).displayName).toBe('Root');
    expect((await bindable(folder('/'), posix)).displayName).toBe('/');
    const windows = pathService('win32').paths;
    expect((await bindable(folder('D:\\', { name: '  ' }), windows)).displayName).toBe('D:\\');
  });
});

describe('identifyWorkspace: .code-workspace files', () => {
  it('keys the file with the "workspace:" prefix and names it without the extension', async () => {
    const { paths } = pathService('darwin');
    const identity = await bindable(
      workspaceFile('/Users/Tester/Work/Client.code-workspace', ['/Users/Tester/Work/api']),
      paths,
    );
    expect(identity).toEqual({
      bindable: true,
      kind: 'workspace-file',
      path: '/Users/Tester/Work/Client.code-workspace',
      key: 'workspace:/users/tester/work/client.code-workspace',
      displayName: 'Client',
    });
  });

  it('a folder and a workspace file at the same path never share a key', async () => {
    const { paths } = pathService('linux');
    const asFolder = await bindable(folder('/home/tester/w.code-workspace'), paths);
    const asFile = await bindable(workspaceFile('/home/tester/w.code-workspace'), paths);
    expect(asFolder.key).not.toBe(asFile.key);
  });

  it.each([
    ['Client.CODE-WORKSPACE', 'Client'],
    ['.code-workspace', '.code-workspace'],
    ['notes.txt', 'notes.txt'],
  ])('display name of %s is %s', (file, expected) => {
    expect(displayNameOf('workspace-file', `/w/${file}`, 'linux')).toBe(expected);
  });
});

describe('sanitizeDisplayName', () => {
  it('removes controls and bidi overrides (Trojan Source) and trims', () => {
    expect(sanitizeDisplayName('  evil\u202Etxt.exe\u0007\n ')).toBe('eviltxt.exe');
    expect(sanitizeDisplayName('\u2066a\u2069\u200f')).toBe('a');
  });

  it('normalizes to NFC and keeps Arabic text', () => {
    expect(sanitizeDisplayName(ARABIC_NFD)).toBe(ARABIC_NFC);
  });

  it('caps the length in code points', () => {
    const long = '\u{1F600}'.repeat(MAX_DISPLAY_NAME_LENGTH + 10);
    expect(Array.from(sanitizeDisplayName(long))).toHaveLength(MAX_DISPLAY_NAME_LENGTH);
  });

  it('a name made only of control characters falls back to the next candidate', () => {
    expect(displayNameOf('folder', '/w/\u202E', 'linux', 'VS Code name')).toBe('VS Code name');
  });
});

describe('helpers', () => {
  it('workspaceKeyOf probes the volume and prefixes the kind', async () => {
    const { paths } = pathService('darwin');
    expect(await workspaceKeyOf('folder', '/Users/Tester/A', paths)).toBe('folder:/users/tester/a');
    expect(await workspaceKeyOf('workspace-file', '/Users/Tester/A.code-workspace', paths)).toBe(
      'workspace:/users/tester/a.code-workspace',
    );
  });

  it('gitFolderOf: the folder itself, or the folder of a workspace file', () => {
    const base = { bindable: true, key: 'k', displayName: 'n' } as const;
    expect(gitFolderOf({ ...base, kind: 'folder', path: '/w/app' }, 'linux')).toBe('/w/app');
    expect(
      gitFolderOf({ ...base, kind: 'workspace-file', path: '/w/app/a.code-workspace' }, 'darwin'),
    ).toBe('/w/app');
    expect(
      gitFolderOf({ ...base, kind: 'workspace-file', path: 'C:\\w\\a.code-workspace' }, 'win32'),
    ).toBe('C:\\w');
  });

  it('sameLocationMatcher folds case only on case-insensitive volumes', async () => {
    const mac = await sameLocationMatcher('/Users/Tester/Repo/.git', pathService('darwin').paths);
    expect(mac('/users/tester/repo/.git')).toBe(true);
    expect(mac('/Users/Tester/Other/.git')).toBe(false);
    const linux = await sameLocationMatcher('/home/tester/Repo/.git', pathService('linux').paths);
    expect(linux('/home/tester/repo/.git')).toBe(false);
    expect(linux('/home/tester/Repo/.git/')).toBe(true);
  });

  it('pathLibrary follows the platform, not the host', () => {
    expect(pathLibrary('win32').sep).toBe('\\');
    expect(pathLibrary('darwin').sep).toBe('/');
    expect(pathLibrary('linux').sep).toBe('/');
  });
});
