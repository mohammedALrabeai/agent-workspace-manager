/**
 * Canonical workspace identity: which folder or `.code-workspace` file a window shows, the registry key
 * it is bound under, and a display name.
 *
 * Keys follow the PathService rules (native realpath, Unicode NFC, case-folded on case-insensitive
 * volumes), so a symlinked, re-cased or NFD spelling of one workspace yields one key. The key is
 * prefixed with the kind ("folder:" / "workspace:"). Platform rules come from `paths.platform`, never
 * from the host, so every branch is testable on any machine.
 */
import * as nodePath from 'node:path';

import type { PathService, PlatformId } from '../../adapters/platforms/types';
import { AwmError } from '../../core/errors';
import type { WorkspaceDescriptor, WorkspaceKind } from '../../domain/workspace';
import type { WorkspaceIdentity } from './types';

/** Identity of a workspace that can be bound to an account. */
export type BindableWorkspaceIdentity = Extract<WorkspaceIdentity, { readonly bindable: true }>;
export type BindableKind = BindableWorkspaceIdentity['kind'];
export type NotBindableReason = Extract<WorkspaceIdentity, { readonly bindable: false }>['reason'];

export const WORKSPACE_KEY_PREFIXES: Readonly<Record<BindableKind, string>> = Object.freeze({
  folder: 'folder:',
  'workspace-file': 'workspace:',
});

export const CODE_WORKSPACE_EXTENSION = '.code-workspace';

/** Display names are cut to this many code points. */
export const MAX_DISPLAY_NAME_LENGTH = 255;

const NOT_BINDABLE: Readonly<Record<Exclude<WorkspaceKind, BindableKind>, NotBindableReason>> = {
  empty: 'empty-window',
  'untitled-multi-root': 'untitled-multi-root',
};

/** C0/C1 controls and Unicode bidi marks/overrides/isolates ("Trojan Source" spoofing in folder names). */
const UNSAFE_DISPLAY_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- removing control characters is the purpose of this pattern
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** `node:path` flavour of a platform (Windows rules on Windows only). */
export function pathLibrary(platform: PlatformId): nodePath.PlatformPath {
  return platform === 'win32' ? nodePath.win32 : nodePath.posix;
}

function isBindableKind(kind: WorkspaceKind): kind is BindableKind {
  return kind === 'folder' || kind === 'workspace-file';
}

/** The folder (kind 'folder') or workspace file (kind 'workspace-file') the descriptor names. */
function sourcePathOf(descriptor: WorkspaceDescriptor, kind: BindableKind): string {
  const value = kind === 'folder' ? descriptor.folders[0] : descriptor.workspaceFile;
  if (value === undefined || value.length === 0) {
    throw new AwmError('AWM-VAL-001', {
      details: { field: kind === 'folder' ? 'folders' : 'workspaceFile', reason: 'missing' },
    });
  }
  return value;
}

/**
 * Identifies the workspace of a window:
 *  - empty windows and untitled multi-root workspaces cannot be bound;
 *  - neither can workspaces with folders outside the local file system (remote/virtual);
 *  - a folder is identified by its first (only) folder, a multi-root workspace by its file.
 */
export async function identifyWorkspace(
  descriptor: WorkspaceDescriptor,
  paths: PathService,
): Promise<WorkspaceIdentity> {
  const kind = descriptor.kind;
  if (!isBindableKind(kind)) return { bindable: false, reason: NOT_BINDABLE[kind] };
  if (descriptor.hasNonFileFolders) return { bindable: false, reason: 'non-file' };
  const path = await paths.canonicalize(sourcePathOf(descriptor, kind));
  return {
    bindable: true,
    kind,
    path,
    key: await workspaceKeyOf(kind, path, paths),
    displayName: displayNameOf(kind, path, paths.platform.id, descriptor.name),
  };
}

/** Registry key of a canonical workspace path: kind prefix + PathService identity key. */
export async function workspaceKeyOf(
  kind: BindableKind,
  canonicalPath: string,
  paths: PathService,
): Promise<string> {
  const caseSensitive = await paths.isCaseSensitive(canonicalPath);
  return WORKSPACE_KEY_PREFIXES[kind] + paths.toKey(canonicalPath, caseSensitive);
}

/** Removes control and bidi-control characters, trims, NFC, at most MAX_DISPLAY_NAME_LENGTH code points. */
export function sanitizeDisplayName(value: string): string {
  const cleaned = value.normalize('NFC').replace(UNSAFE_DISPLAY_CHARACTERS, '').trim();
  return Array.from(cleaned).slice(0, MAX_DISPLAY_NAME_LENGTH).join('');
}

function withoutWorkspaceExtension(name: string): string {
  const extension = CODE_WORKSPACE_EXTENSION.length;
  return name.length > extension && name.toLowerCase().endsWith(CODE_WORKSPACE_EXTENSION)
    ? name.slice(0, -extension)
    : name;
}

/**
 * Display name: the base name of the canonical path (without ".code-workspace" for workspace files);
 * `fallbackName` (VS Code's own name) when the path is a volume root; the path itself as a last resort.
 */
export function displayNameOf(
  kind: BindableKind,
  canonicalPath: string,
  platform: PlatformId,
  fallbackName?: string,
): string {
  const base = pathLibrary(platform).basename(canonicalPath);
  const candidates = [
    kind === 'workspace-file' ? withoutWorkspaceExtension(base) : base,
    fallbackName,
  ];
  for (const candidate of candidates) {
    const name = candidate === undefined ? '' : sanitizeDisplayName(candidate);
    if (name.length > 0) return name;
  }
  return sanitizeDisplayName(canonicalPath);
}

/** Folder whose git facts describe the workspace: the folder itself, or the workspace file's folder. */
export function gitFolderOf(identity: BindableWorkspaceIdentity, platform: PlatformId): string {
  return identity.kind === 'folder' ? identity.path : pathLibrary(platform).dirname(identity.path);
}

/**
 * Builds a matcher for canonical paths that name the same location as `canonicalPath` (case-folded on
 * case-insensitive volumes). The volume is probed once.
 */
export async function sameLocationMatcher(
  canonicalPath: string,
  paths: PathService,
): Promise<(other: string) => boolean> {
  const caseSensitive = await paths.isCaseSensitive(canonicalPath);
  const key = paths.toKey(canonicalPath, caseSensitive);
  return (other) => paths.toKey(other, caseSensitive) === key;
}
