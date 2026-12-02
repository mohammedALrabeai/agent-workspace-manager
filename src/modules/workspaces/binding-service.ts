/**
 * Workspace bindings stored in the machine-wide registry (never in `.vscode/` or anywhere inside the
 * workspace, ADR-0003). One binding per canonical workspace key.
 *
 * Resolution order (FR-WS-02/03/05/06):
 *  1. exact key        -> 'bound' (via 'exact'), or 'account-unavailable' when the account is gone;
 *  2. linked worktree  -> the binding of the same repository (same git common dir) that allows
 *                         worktrees -> 'bound' (via 'worktree') or 'account-unavailable';
 *  3. moved / renamed  -> bindings whose folder disappeared and whose fingerprint matches -> 'possibly-moved';
 *  4. otherwise        -> 'unbound'.
 * There is never a silent fallback to another account.
 */
import type { PathService } from '../../adapters/platforms/types';
import { AwmError, toAwmError } from '../../core/errors';
import { Emitter, type Disposable, type Event } from '../../core/events';
import type { Logger } from '../../core/logger';
import type { RegistryDocument } from '../../domain/registry';
import type {
  BindingResolution,
  GitFingerprint,
  WorkspaceBindingRecord,
  WorkspaceDescriptor,
} from '../../domain/workspace';
import type { FileSystem } from '../../infrastructure/fs/types';
import type {
  PresenceStore,
  RegistryStore,
  WindowPresence,
} from '../../infrastructure/storage/types';
import type { Clock, IdGenerator } from '../../shared/clock';
import type {
  AssignOptions,
  GitFingerprintReader,
  WorkspaceBindingService,
  WorkspaceBindingView,
  WorkspaceIdentity,
} from './types';
import {
  gitFolderOf,
  identifyWorkspace,
  sameLocationMatcher,
  type BindableWorkspaceIdentity,
} from './workspace-identity';

/** touch() writes lastSeenAt at most once per this interval per binding (shared by all windows). */
export const LAST_SEEN_THROTTLE_MS = 60 * 60 * 1000;

const NO_GIT: GitFingerprint = Object.freeze({ kind: 'none' });

export interface WorkspaceBindingServiceDeps {
  readonly registry: RegistryStore;
  readonly presence: PresenceStore;
  readonly fs: FileSystem;
  readonly paths: PathService;
  readonly git: GitFingerprintReader;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

type SameRepository = (commonDir: string) => boolean;

function hasAccount(doc: RegistryDocument, accountId: string): boolean {
  return doc.accounts.some((account) => account.id === accountId);
}

function boundOrUnavailable(
  doc: RegistryDocument,
  binding: WorkspaceBindingRecord,
  via: 'exact' | 'worktree',
): BindingResolution {
  return hasAccount(doc, binding.accountId)
    ? { status: 'bound', binding, via }
    : { status: 'account-unavailable', binding };
}

function requireAccount(doc: RegistryDocument, accountId: string): void {
  if (!hasAccount(doc, accountId)) {
    throw new AwmError('AWM-CFG-006', { details: { accountId, reason: 'account-not-found' } });
  }
}

function requireBinding(doc: RegistryDocument, bindingId: string): WorkspaceBindingRecord {
  const binding = doc.bindings.find((candidate) => candidate.id === bindingId);
  if (binding === undefined) {
    throw new AwmError('AWM-VAL-001', { details: { field: 'bindingId', reason: 'not-found' } });
  }
  return binding;
}

function replaceBinding(doc: RegistryDocument, record: WorkspaceBindingRecord): RegistryDocument {
  return {
    ...doc,
    bindings: doc.bindings.map((binding) => (binding.id === record.id ? record : binding)),
  };
}

/** Puts `record` where the first binding with its key was (or at the end) and drops duplicates of the key. */
function upsertByKey(
  bindings: readonly WorkspaceBindingRecord[],
  record: WorkspaceBindingRecord,
): WorkspaceBindingRecord[] {
  const out: WorkspaceBindingRecord[] = [];
  let placed = false;
  for (const binding of bindings) {
    if (binding.workspaceKey !== record.workspaceKey) out.push(binding);
    else if (!placed) {
      out.push(record);
      placed = true;
    }
  }
  if (!placed) out.push(record);
  return out;
}

/** Only the documented fingerprint fields are stored; 'none' carries no facts and is not stored. */
function storedGit(git: GitFingerprint): { readonly git?: GitFingerprint } {
  if (git.kind === 'none') return {};
  return {
    git: {
      kind: git.kind,
      ...(git.commonDir === undefined ? {} : { commonDir: git.commonDir }),
      ...(git.remoteHash === undefined ? {} : { remoteHash: git.remoteHash }),
    },
  };
}

/** Workspace identity fields of a binding (key, kind, path, name, git), as of `now`. */
function locatedAt(
  identity: BindableWorkspaceIdentity,
  git: GitFingerprint,
  now: string,
): Pick<
  WorkspaceBindingRecord,
  'workspaceKey' | 'kind' | 'path' | 'displayName' | 'git' | 'updatedAt' | 'lastSeenAt'
> {
  return {
    workspaceKey: identity.key,
    kind: identity.kind,
    path: identity.path,
    displayName: identity.displayName,
    ...storedGit(git),
    updatedAt: now,
    lastSeenAt: now,
  };
}

function seenRecently(binding: WorkspaceBindingRecord, now: Date): boolean {
  const lastSeen = binding.lastSeenAt === undefined ? Number.NaN : Date.parse(binding.lastSeenAt);
  const age = now.getTime() - lastSeen;
  // An unparsable or future timestamp (clock moved backwards) is repaired by the next touch.
  return age >= 0 && age < LAST_SEEN_THROTTLE_MS;
}

/**
 * Moved-folder heuristic. A remote hash on both sides decides alone (different remotes = different
 * repositories); otherwise the same git common dir, or the same kind and display name, is a match.
 */
function looksLikeSameWorkspace(
  binding: WorkspaceBindingRecord,
  identity: BindableWorkspaceIdentity,
  git: GitFingerprint,
  sameRepository: SameRepository | undefined,
): boolean {
  const remote = binding.git?.remoteHash;
  if (remote !== undefined && git.remoteHash !== undefined) return remote === git.remoteHash;
  const commonDir = binding.git?.commonDir;
  if (commonDir !== undefined && sameRepository?.(commonDir) === true) return true;
  return binding.kind === identity.kind && binding.displayName === identity.displayName;
}

/** Worktree inheritance: the main checkout's binding first, then the most recently updated one. */
function byInheritancePreference(a: WorkspaceBindingRecord, b: WorkspaceBindingRecord): number {
  const main = Number(b.git?.kind === 'main') - Number(a.git?.kind === 'main');
  if (main !== 0) return main;
  return compareCodeUnits(b.updatedAt, a.updatedAt) || compareCodeUnits(a.id, b.id);
}

function byMostRecentlySeen(a: WorkspaceBindingRecord, b: WorkspaceBindingRecord): number {
  const seen = compareCodeUnits(b.lastSeenAt ?? b.updatedAt, a.lastSeenAt ?? a.updatedAt);
  return seen || compareCodeUnits(a.id, b.id);
}

function byDisplayName(a: WorkspaceBindingView, b: WorkspaceBindingView): number {
  const name = a.record.displayName.localeCompare(b.record.displayName, undefined, {
    sensitivity: 'base',
  });
  return name || compareCodeUnits(a.record.workspaceKey, b.record.workspaceKey);
}

function compareCodeUnits(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

/** Change detector for onDidChange: bindings plus the account names views show next to them. */
function signatureOf(doc: RegistryDocument): string {
  return JSON.stringify([doc.bindings, doc.accounts.map((account) => [account.id, account.label])]);
}

function countByWorkspace(windows: readonly WindowPresence[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const window of windows) {
    if (window.workspaceKey !== undefined) {
      counts.set(window.workspaceKey, (counts.get(window.workspaceKey) ?? 0) + 1);
    }
  }
  return counts;
}

export class RegistryWorkspaceBindingService implements WorkspaceBindingService, Disposable {
  private readonly emitter = new Emitter<void>();
  readonly onDidChange: Event<void> = this.emitter.event;
  private readonly logger: Logger;
  private readonly registrySubscription: Disposable;
  private signature: string | undefined;

  constructor(private readonly deps: WorkspaceBindingServiceDeps) {
    this.logger = deps.logger.child('workspaces');
    // Bindings and account names also change in other windows (shared registry).
    this.registrySubscription = deps.registry.onDidChange((doc) => this.observe(doc));
  }

  identify(descriptor: WorkspaceDescriptor): Promise<WorkspaceIdentity> {
    return identifyWorkspace(descriptor, this.deps.paths);
  }

  async resolve(descriptor: WorkspaceDescriptor): Promise<BindingResolution> {
    const identity = await this.identify(descriptor);
    if (!identity.bindable) return { status: 'not-bindable', reason: identity.reason };
    const doc = await this.deps.registry.read();
    const resolution = await this.resolveIdentity(doc, identity);
    this.logger.debug('Workspace binding resolved', {
      status: resolution.status,
      via: resolution.status === 'bound' ? resolution.via : undefined,
    });
    return resolution;
  }

  async assign(
    descriptor: WorkspaceDescriptor,
    accountId: string,
    options: AssignOptions = {},
  ): Promise<WorkspaceBindingRecord> {
    const identity = await this.bindableIdentity(descriptor);
    const git = await this.fingerprintOf(identity);
    const now = this.nowIso();
    const newId = this.deps.ids.uuid();
    let bindingId = newId;
    const doc = await this.deps.registry.update((current) => {
      requireAccount(current, accountId);
      const existing = current.bindings.find((binding) => binding.workspaceKey === identity.key);
      bindingId = existing?.id ?? newId;
      const record: WorkspaceBindingRecord = {
        id: bindingId,
        accountId,
        applyToWorktrees: options.applyToWorktrees ?? existing?.applyToWorktrees ?? false,
        createdAt: existing?.createdAt ?? now,
        ...locatedAt(identity, git, now),
      };
      return { ...current, bindings: upsertByKey(current.bindings, record) };
    });
    const saved = this.savedBinding(doc, bindingId);
    this.logger.info('Workspace bound to an account', {
      bindingId,
      kind: saved.kind,
      git: git.kind,
      applyToWorktrees: saved.applyToWorktrees,
    });
    return saved;
  }

  /** Idempotent: removing a binding that no longer exists (e.g. removed in another window) succeeds. */
  async unassign(bindingId: string): Promise<void> {
    let removed = false;
    const doc = await this.deps.registry.update((current) => {
      removed = current.bindings.some((binding) => binding.id === bindingId);
      if (!removed) return current;
      return {
        ...current,
        bindings: current.bindings.filter((binding) => binding.id !== bindingId),
      };
    });
    if (!removed) {
      this.logger.debug('Workspace binding was already removed', { bindingId });
      return;
    }
    this.observe(doc);
    this.logger.info('Workspace binding removed', { bindingId });
  }

  async changeAccount(bindingId: string, accountId: string): Promise<void> {
    const now = this.nowIso();
    let changed = false;
    const doc = await this.deps.registry.update((current) => {
      requireAccount(current, accountId);
      const binding = requireBinding(current, bindingId);
      changed = binding.accountId !== accountId;
      return changed ? replaceBinding(current, { ...binding, accountId, updatedAt: now }) : current;
    });
    if (!changed) return;
    this.observe(doc);
    this.logger.info('Workspace binding moved to another account', { bindingId });
  }

  async relink(
    bindingId: string,
    descriptor: WorkspaceDescriptor,
  ): Promise<WorkspaceBindingRecord> {
    const identity = await this.bindableIdentity(descriptor);
    const git = await this.fingerprintOf(identity);
    const now = this.nowIso();
    const doc = await this.deps.registry.update((current) => {
      const binding = requireBinding(current, bindingId);
      const occupied = current.bindings.some(
        (other) => other.workspaceKey === identity.key && other.id !== bindingId,
      );
      if (occupied) {
        throw new AwmError('AWM-VAL-001', {
          details: { field: 'workspace', reason: 'already-bound' },
        });
      }
      const { git: _previousGit, ...rest } = binding;
      return replaceBinding(current, { ...rest, ...locatedAt(identity, git, now) });
    });
    const saved = this.savedBinding(doc, bindingId);
    this.logger.info('Workspace binding relinked', { bindingId, kind: saved.kind, git: git.kind });
    return saved;
  }

  async list(currentDescriptor?: WorkspaceDescriptor): Promise<readonly WorkspaceBindingView[]> {
    const [doc, currentKey, windows] = await Promise.all([
      this.deps.registry.read(),
      this.currentKey(currentDescriptor),
      this.otherWindows(),
    ]);
    const counts = countByWorkspace(windows);
    const views = await Promise.all(
      doc.bindings.map(async (record): Promise<WorkspaceBindingView> => {
        const account = doc.accounts.find((candidate) => candidate.id === record.accountId);
        return {
          record,
          ...(account === undefined ? {} : { accountLabel: account.label }),
          accountMissing: account === undefined,
          pathExists: !(await this.isMissing(record.path)),
          isCurrent: record.workspaceKey === currentKey,
          otherWindows: counts.get(record.workspaceKey) ?? 0,
        };
      }),
    );
    return views.sort(byDisplayName);
  }

  async touch(bindingId: string): Promise<void> {
    const now = this.deps.clock.now();
    const latest = (await this.deps.registry.read()).bindings.find((b) => b.id === bindingId);
    if (latest === undefined || seenRecently(latest, now)) return;
    const lastSeenAt = now.toISOString();
    let changed = false;
    const doc = await this.deps.registry.update((current) => {
      const binding = current.bindings.find((candidate) => candidate.id === bindingId);
      changed = binding !== undefined && !seenRecently(binding, now);
      return binding !== undefined && changed
        ? replaceBinding(current, { ...binding, lastSeenAt })
        : current;
    });
    if (changed) this.observe(doc);
  }

  dispose(): void {
    this.registrySubscription.dispose();
    this.emitter.dispose();
  }

  private async resolveIdentity(
    doc: RegistryDocument,
    identity: BindableWorkspaceIdentity,
  ): Promise<BindingResolution> {
    const exact = doc.bindings.find((binding) => binding.workspaceKey === identity.key);
    if (exact !== undefined) return boundOrUnavailable(doc, exact, 'exact');
    if (doc.bindings.length === 0) return { status: 'unbound' };
    const git = await this.fingerprintOf(identity);
    const sameRepository = await this.repositoryMatcher(git);
    const inherited =
      git.kind === 'worktree' ? this.inheritedBinding(doc, sameRepository) : undefined;
    if (inherited !== undefined) return boundOrUnavailable(doc, inherited, 'worktree');
    const candidates = await this.movedCandidates(doc, identity, git, sameRepository);
    return candidates.length > 0 ? { status: 'possibly-moved', candidates } : { status: 'unbound' };
  }

  private inheritedBinding(
    doc: RegistryDocument,
    sameRepository: SameRepository | undefined,
  ): WorkspaceBindingRecord | undefined {
    if (sameRepository === undefined) return undefined;
    const matches = doc.bindings.filter((binding) => {
      const commonDir = binding.git?.commonDir;
      return binding.applyToWorktrees && commonDir !== undefined && sameRepository(commonDir);
    });
    return matches.sort(byInheritancePreference)[0];
  }

  private async movedCandidates(
    doc: RegistryDocument,
    identity: BindableWorkspaceIdentity,
    git: GitFingerprint,
    sameRepository: SameRepository | undefined,
  ): Promise<readonly WorkspaceBindingRecord[]> {
    const similar = doc.bindings.filter((binding) =>
      looksLikeSameWorkspace(binding, identity, git, sameRepository),
    );
    const missing = await Promise.all(similar.map((binding) => this.isMissing(binding.path)));
    return similar.filter((_binding, index) => missing[index] === true).sort(byMostRecentlySeen);
  }

  /** Assign and relink act on the window's own workspace: it must be trusted and bindable. */
  private async bindableIdentity(
    descriptor: WorkspaceDescriptor,
  ): Promise<BindableWorkspaceIdentity> {
    if (!descriptor.trusted) {
      throw new AwmError('AWM-PERM-002', {
        params: { operation: 'assign-workspace' },
        details: { operation: 'assign-workspace' },
      });
    }
    const identity = await this.identify(descriptor);
    if (!identity.bindable) {
      throw new AwmError('AWM-VAL-001', {
        details: { field: 'workspace', reason: identity.reason },
      });
    }
    return identity;
  }

  /** Git facts are hints only: a failure to read them never blocks binding or resolution. */
  private async fingerprintOf(identity: BindableWorkspaceIdentity): Promise<GitFingerprint> {
    try {
      return await this.deps.git.read(gitFolderOf(identity, this.deps.paths.platform.id));
    } catch (error) {
      this.logger.warn('Git facts are unavailable for this workspace', {
        code: toAwmError(error).code,
      });
      return NO_GIT;
    }
  }

  /** Matcher for this workspace's git common dir; undefined without usable git facts. */
  private async repositoryMatcher(git: GitFingerprint): Promise<SameRepository | undefined> {
    if (git.commonDir === undefined) return undefined;
    try {
      return await sameLocationMatcher(git.commonDir, this.deps.paths);
    } catch (error) {
      this.logger.warn('The git common dir of this workspace is unusable', {
        code: toAwmError(error).code,
      });
      return undefined;
    }
  }

  /**
   * True only when the path is known to be gone; an unreadable location counts as present. Stored paths
   * are NFC, so on normalization-sensitive volumes (Linux, Windows) a name created in NFD - for example
   * copied from a Mac - is also looked up in that spelling.
   */
  private async isMissing(path: string): Promise<boolean> {
    try {
      if (await this.deps.fs.exists(path)) return false;
      const decomposed = path.normalize('NFD');
      return decomposed === path || !(await this.deps.fs.exists(decomposed));
    } catch (error) {
      this.logger.debug('Binding path could not be checked; treated as present', {
        code: toAwmError(error).code,
      });
      return false;
    }
  }

  private async currentKey(
    descriptor: WorkspaceDescriptor | undefined,
  ): Promise<string | undefined> {
    if (descriptor === undefined) return undefined;
    try {
      const identity = await this.identify(descriptor);
      return identity.bindable ? identity.key : undefined;
    } catch (error) {
      this.logger.warn('The current workspace could not be identified', {
        code: toAwmError(error).code,
      });
      return undefined;
    }
  }

  private async otherWindows(): Promise<readonly WindowPresence[]> {
    try {
      return await this.deps.presence.others();
    } catch (error) {
      this.logger.warn('Other windows could not be listed', { code: toAwmError(error).code });
      return [];
    }
  }

  private savedBinding(doc: RegistryDocument, bindingId: string): WorkspaceBindingRecord {
    this.observe(doc);
    const saved = doc.bindings.find((binding) => binding.id === bindingId);
    if (saved === undefined) {
      throw new AwmError('AWM-INT-001', { details: { reason: 'binding-not-saved' } });
    }
    return saved;
  }

  /**
   * Fires onDidChange once per distinct state, whether the change came from this window (called after
   * every effective mutation) or from another one (registry event). Unchanged documents never fire.
   */
  private observe(doc: RegistryDocument): void {
    const signature = signatureOf(doc);
    if (signature === this.signature) return;
    this.signature = signature;
    this.emitter.fire();
  }

  private nowIso(): string {
    return this.deps.clock.now().toISOString();
  }
}
