/**
 * AccountService backed by the machine-wide registry (ADR-0003).
 *
 *  - add(): creates a managed folder (0700) under the accounts root and stores its realpath once
 *    (ADR-0008, ADR-0009). Nothing is pre-seeded inside it: Claude Code creates its own files.
 *  - import(): registers an existing folder by its exact spelling (the user's sign-in is keyed to it),
 *    or the default account (CLAUDE_CONFIG_DIR unset). Never moves anything, never runs the CLI.
 *  - discover(): name/stat-only discovery (./discovery).
 *  - verify(): `claude auth status` through the AuthStatusRunner (ADR-0012): single-flight per account,
 *    only with a CLI that has safe auth status, never for a missing folder (the CLI would create it),
 *    always with a neutral working directory.
 *  - remove(): registry only; the folder, its sessions and its sign-in are never touched.
 * Identity values (e-mail, organization) are persisted only when the user opted in per account
 * (`rememberIdentity`); otherwise this window keeps them in memory (./session-state).
 */
import type {
  AuthStatusResult,
  AuthStatusRunner,
  ClaudeCapabilities,
  ClaudeRuntime,
  ClaudeVersion,
} from '../../adapters/claude/types';
import type { PlatformAdapter } from '../../adapters/platforms/types';
import type { SettingsPort } from '../../adapters/vscode/ports';
import { AwmError, toAwmError, type ErrorCode } from '../../core/errors';
import { Emitter, type Disposable, type Event } from '../../core/events';
import type { Logger } from '../../core/logger';
import type {
  AccountColor,
  AccountIdentity,
  AccountRecord,
  ConfigDirRef,
  VerificationRecord,
} from '../../domain/account';
import type { RegistryDocument } from '../../domain/registry';
import type { AccountAuthEvent, AccountAuthState } from '../../domain/state-machines';
import type { FileSystem } from '../../infrastructure/fs/types';
import type { RegistryStore } from '../../infrastructure/storage/types';
import type { Clock, IdGenerator } from '../../shared/clock';
import {
  isAccountColor,
  slugify,
  uniqueSlug,
  validateAbsolutePath,
  validateLabel,
} from '../security/validators';
import type { ExtensionSettings } from '../settings/types';
import {
  ACCOUNT_DIRECTORY_MODE,
  FolderKeys,
  assertOutsideDataRoot,
  assertUsableConfigFolder,
  pathLibrary,
  probeDirectory,
  resolveAccountsRoot,
} from './account-folders';
import { buildAccountView } from './account-views';
import { FolderDiscovery } from './discovery';
import {
  appendAccount,
  assertFolderAvailable,
  bindingCount,
  forgettingIdentity,
  recolored,
  rememberingIdentity,
  removeAccount,
  renamed,
  requireAccount,
  setDefaultAccount,
  updateAccount,
  updateAccountIfPresent,
  withConfirmedIdentity,
  withVerification,
} from './registry-records';
import { AccountSessionState, type AccountAuthEventSink } from './session-state';
import type {
  AccountService,
  AccountView,
  AddAccountInput,
  DiscoveredFolder,
  ImportAccountInput,
  VerifyOptions,
  VerifyReason,
} from './types';
import {
  authEventsForOutcome,
  confirmableIdentity,
  failedVerification,
  formatCliVersion,
  outcomeOnly,
  verificationFromAuthStatus,
} from './verification';

export interface AccountServiceDeps {
  readonly registry: RegistryStore;
  readonly fs: FileSystem;
  readonly platform: PlatformAdapter;
  readonly settings: ExtensionSettings;
  readonly settingsPort: SettingsPort;
  readonly runtime: ClaudeRuntime;
  readonly authStatus: AuthStatusRunner;
  /** Environment the extension host inherited (read by discovery only). */
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  /** Working directory of `auth status`: the extension's empty probe folder, never a workspace. */
  readonly neutralCwd: string;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/** Folder names tried before giving up when other processes keep taking the chosen one. */
const MAX_FOLDER_ATTEMPTS = 20;

/** Device names Windows reserves in every folder (slugs are lower-case ASCII, so only these forms occur). */
const WINDOWS_RESERVED_NAMES: readonly string[] = [
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 10 }, (_, digit) => `com${digit}`),
  ...Array.from({ length: 10 }, (_, digit) => `lpt${digit}`),
];

interface CreatedFolder {
  readonly path: string;
  readonly key: string;
}

/** CLI able to verify: a selected executable with a known version that has safe `auth status`. */
type VerificationCli =
  | {
      readonly usable: true;
      readonly executable: string;
      readonly version: ClaudeVersion;
      readonly capabilities: ClaudeCapabilities;
      readonly cliVersion: string;
    }
  | { readonly usable: false; readonly errorCode: ErrorCode; readonly cliVersion?: string };

function optionalColor(color: unknown): AccountColor | undefined {
  if (color === undefined || isAccountColor(color)) return color;
  throw new AwmError('AWM-VAL-001', { details: { field: 'color', reason: 'unknown-color' } });
}

export class RegistryAccountService implements AccountService, AccountAuthEventSink, Disposable {
  private readonly emitter = new Emitter<void>();
  readonly onDidChange: Event<void> = this.emitter.event;
  private readonly logger: Logger;
  private readonly keys: FolderKeys;
  private readonly discovery: FolderDiscovery;
  private readonly session = new AccountSessionState();
  private readonly verifications = new Map<string, Promise<VerificationRecord>>();
  private readonly registrySubscription: Disposable;
  /** add()/import() run one at a time so two creations never pick the same folder name. */
  private creations: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: AccountServiceDeps) {
    this.logger = deps.logger.child('accounts');
    this.keys = new FolderKeys(deps.platform, this.logger);
    this.discovery = new FolderDiscovery({
      fs: deps.fs,
      platform: deps.platform,
      settingsPort: deps.settingsPort,
      hostEnv: deps.hostEnv,
      keys: this.keys,
      logger: this.logger.child('discovery'),
    });
    // Covers writes of this window and of other windows (the store watches the registry file).
    this.registrySubscription = deps.registry.onDidChange(() => this.emitter.fire());
  }

  dispose(): void {
    this.registrySubscription.dispose();
    this.emitter.dispose();
  }

  // ----------------------------------------------------------------------------------------------
  // Queries
  // ----------------------------------------------------------------------------------------------

  async list(): Promise<readonly AccountView[]> {
    const doc = await this.deps.registry.read();
    return Promise.all(doc.accounts.map((record) => this.view(record, doc)));
  }

  async get(id: string): Promise<AccountView> {
    const doc = await this.deps.registry.read();
    return this.view(requireAccount(doc, id), doc);
  }

  async discover(): Promise<readonly DiscoveredFolder[]> {
    const doc = await this.deps.registry.read();
    const keys = await this.customKeys(doc);
    const found = await this.discovery.discover(this.discoveryRoots(), {
      hasDefault: doc.accounts.some((account) => account.configDir.kind === 'default'),
      customKeys: new Set(keys.values()),
    });
    this.logger.info('Account folder discovery finished', {
      found: found.length,
      managed: found.filter((folder) => folder.alreadyManaged).length,
    });
    return found;
  }

  // ----------------------------------------------------------------------------------------------
  // Creation
  // ----------------------------------------------------------------------------------------------

  add(input: AddAccountInput): Promise<AccountRecord> {
    return this.oneAtATime(() => this.addManaged(input));
  }

  import(input: ImportAccountInput): Promise<AccountRecord> {
    return this.oneAtATime(() => this.importExisting(input));
  }

  // ----------------------------------------------------------------------------------------------
  // Edits (registry only)
  // ----------------------------------------------------------------------------------------------

  async rename(id: string, label: string): Promise<void> {
    const value = validateLabel(label);
    const now = this.nowIso();
    await this.deps.registry.update((doc) =>
      updateAccount(doc, id, (record) => renamed(record, value, now)),
    );
  }

  async setColor(id: string, color: AccountColor | undefined): Promise<void> {
    const value = optionalColor(color);
    const now = this.nowIso();
    await this.deps.registry.update((doc) =>
      updateAccount(doc, id, (record) => recolored(record, value, now)),
    );
  }

  async setDefault(id: string | undefined): Promise<void> {
    await this.deps.registry.update((doc) => setDefaultAccount(doc, id));
  }

  async setRememberIdentity(id: string, remember: boolean): Promise<void> {
    const now = this.nowIso();
    // Only an explicit `true` counts as consent to store identity values.
    if (remember === true) {
      const held = this.session.heldIdentity(id);
      const latest = this.session.sessionVerification(id);
      await this.deps.registry.update((doc) =>
        updateAccount(doc, id, (record) => rememberingIdentity(record, held, latest, now)),
      );
      this.session.releaseIdentity(id);
      return;
    }
    const before = requireAccount(await this.deps.registry.read(), id);
    await this.deps.registry.update((doc) =>
      updateAccount(doc, id, (record) => forgettingIdentity(record, now)),
    );
    // Without consent the confirmed identity stays a baseline for this window only.
    if (before.expectedIdentity !== undefined)
      this.session.holdIdentity(id, before.expectedIdentity);
  }

  async confirmIdentity(id: string, identity: AccountIdentity): Promise<void> {
    const confirmed = confirmableIdentity(identity);
    const now = this.nowIso();
    const doc = await this.deps.registry.update((current) =>
      updateAccount(current, id, (record) => withConfirmedIdentity(record, confirmed, now)),
    );
    if (requireAccount(doc, id).rememberIdentity) {
      this.session.releaseIdentity(id);
      return;
    }
    this.session.holdIdentity(id, confirmed);
    this.emitter.fire();
  }

  async remove(id: string): Promise<{ readonly orphanedBindings: number }> {
    const doc = await this.deps.registry.update((current) => removeAccount(current, id));
    this.session.forget(id);
    this.logger.info('Account removed from the manager; its folder was left untouched');
    return { orphanedBindings: bindingCount(doc, id) };
  }

  // ----------------------------------------------------------------------------------------------
  // Verification
  // ----------------------------------------------------------------------------------------------

  verify(id: string, options: VerifyOptions): Promise<VerificationRecord> {
    const running = this.verifications.get(id);
    if (running !== undefined) return running;
    const flight = this.runVerification(id, options.reason).finally(() => {
      this.verifications.delete(id);
      this.emitter.fire();
    });
    this.verifications.set(id, flight);
    this.emitter.fire();
    return flight;
  }

  applyAuthEvent(accountId: string, event: AccountAuthEvent): AccountAuthState {
    const result = this.session.applyAuthEvent(accountId, event);
    if (!result.ok) {
      this.logger.debug('Ignored an authentication event that is not valid in the current state', {
        from: result.from,
        event: result.event,
      });
      return result.from;
    }
    if (result.changed) this.emitter.fire();
    return result.to;
  }

  // ----------------------------------------------------------------------------------------------
  // Internals: views and keys
  // ----------------------------------------------------------------------------------------------

  private async view(record: AccountRecord, doc: RegistryDocument): Promise<AccountView> {
    const configDirPath = this.configDirPath(record.configDir);
    return buildAccountView({
      record,
      doc,
      configDirPath,
      folder: await probeDirectory(this.deps.fs, configDirPath),
      verifying: this.verifications.has(record.id),
      authState: this.session.authState(record.id),
      latest: this.session.latestVerification(record),
    });
  }

  /** Folder used for reading: the default account resolves to <home>/.claude. */
  private configDirPath(configDir: ConfigDirRef): string {
    return configDir.kind === 'custom'
      ? configDir.path
      : this.deps.platform.defaultClaudeConfigDir();
  }

  /** Comparison keys of every custom account's folder, by account id. */
  private async customKeys(doc: RegistryDocument): Promise<ReadonlyMap<string, string>> {
    const entries = await Promise.all(
      doc.accounts.map(async (account) =>
        account.configDir.kind === 'custom'
          ? ([account.id, (await this.keys.identify(account.configDir.path)).key] as const)
          : undefined,
      ),
    );
    return new Map(entries.filter((entry) => entry !== undefined));
  }

  /** Key lookup usable inside a registry mutation (accounts added meanwhile compare lexically). */
  private keyOfRecord(
    known: ReadonlyMap<string, string>,
  ): (accountId: string, path: string) => string {
    return (accountId, path) => known.get(accountId) ?? this.keys.lexical(path);
  }

  private accountsRoot(): string {
    return resolveAccountsRoot(this.deps.settings.current().accountsRoot, this.deps.platform);
  }

  /**
   * Roots whose sub-folders are discovered: the configured accounts root and the default
   * ~/.claude-clients, where earlier setups keep their folders (ADR-0008). An unusable setting is
   * skipped with a log entry.
   */
  private discoveryRoots(): string[] {
    const roots: string[] = [];
    try {
      roots.push(this.accountsRoot());
    } catch (error) {
      this.logger.info('The accounts root setting is not usable; discovery skips it', {
        code: toAwmError(error).code,
      });
    }
    try {
      roots.push(this.deps.platform.defaultAccountsRoot());
    } catch (error) {
      this.logger.debug('The default accounts root is not available', {
        code: toAwmError(error).code,
      });
    }
    const seen = new Set<string>();
    return roots.filter((root) => {
      const key = this.keys.lexical(root);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private nowIso(): string {
    return this.deps.clock.now().toISOString();
  }

  private oneAtATime<T>(task: () => Promise<T>): Promise<T> {
    const run = this.creations.then(task, task);
    this.creations = run.catch(() => undefined);
    return run;
  }

  // ----------------------------------------------------------------------------------------------
  // Internals: creation
  // ----------------------------------------------------------------------------------------------

  private async addManaged(input: AddAccountInput): Promise<AccountRecord> {
    const label = validateLabel(input.label);
    const color = optionalColor(input.color);
    const root = this.accountsRoot();
    await assertOutsideDataRoot(await this.keys.identify(root), this.deps.platform, this.keys);
    await this.deps.fs.mkdirp(root, ACCOUNT_DIRECTORY_MODE);
    const known = await this.customKeys(await this.deps.registry.read());
    const folder = await this.createFolder(root, slugify(label), new Set(known.values()));
    const record = this.newRecord(label, color, { kind: 'custom', path: folder.path }, input, true);
    await this.deps.registry.update((doc) =>
      appendAccount(
        assertFolderAvailable(doc, record.configDir, folder.key, this.keyOfRecord(known)),
        record,
      ),
    );
    this.logger.info('Managed account created');
    return record;
  }

  /**
   * Creates `<root>/<slug>` (0700). A name is skipped when it is listed, reserved by Windows, used by a
   * registered account (whose folder was deleted), or created first by another process; the created
   * folder must be an empty real directory. Its realpath (NFC) is what gets stored.
   */
  private async createFolder(
    root: string,
    base: string,
    knownKeys: ReadonlySet<string>,
  ): Promise<CreatedFolder> {
    const { fs } = this.deps;
    const lib = pathLibrary(this.deps.platform);
    const taken = new Set((await fs.readdir(root)).map((entry) => entry.name));
    if (this.deps.platform.info.id === 'win32')
      WINDOWS_RESERVED_NAMES.forEach((name) => taken.add(name));
    for (let attempt = 0; attempt < MAX_FOLDER_ATTEMPTS; attempt++) {
      const slug = uniqueSlug(base, taken);
      taken.add(slug);
      const candidate = lib.join(root, slug);
      if ((await fs.lstat(candidate)) !== undefined) continue;
      if (knownKeys.has((await this.keys.identify(candidate)).key)) continue;
      await fs.mkdirp(candidate, ACCOUNT_DIRECTORY_MODE);
      if (!(await this.isEmptyDirectory(candidate))) continue;
      await fs.chmod(candidate, ACCOUNT_DIRECTORY_MODE);
      const path = (await fs.realpath(candidate)).normalize('NFC');
      return { path, key: (await this.keys.identify(path)).key };
    }
    throw new AwmError('AWM-FS-010', { details: { reason: 'no-free-folder-name' } });
  }

  private async isEmptyDirectory(path: string): Promise<boolean> {
    const info = await this.deps.fs.lstat(path);
    return info?.type === 'directory' && (await this.deps.fs.readdir(path)).length === 0;
  }

  private async importExisting(input: ImportAccountInput): Promise<AccountRecord> {
    const label = validateLabel(input.label);
    const color = optionalColor(input.color);
    const configDir = await this.importTarget(input.configDir);
    const known = await this.customKeys(await this.deps.registry.read());
    const folderKey =
      configDir.kind === 'custom' ? (await this.keys.identify(configDir.path)).key : undefined;
    const record = this.newRecord(label, color, configDir, input, false);
    await this.deps.registry.update((doc) =>
      appendAccount(
        assertFolderAvailable(doc, configDir, folderKey, this.keyOfRecord(known)),
        record,
      ),
    );
    this.logger.info('Existing account folder registered', { kind: configDir.kind });
    return record;
  }

  /** The default account, or an existing folder kept as spelled (NFC; links allowed). */
  private async importTarget(configDir: ConfigDirRef): Promise<ConfigDirRef> {
    if (configDir.kind === 'default') return { kind: 'default' };
    const path = validateAbsolutePath(configDir.path, this.deps.platform.info.id);
    const folder = await probeDirectory(this.deps.fs, path);
    if (folder.kind === 'inaccessible') {
      throw new AwmError(folder.errorCode, { details: { reason: 'folder-not-readable' } });
    }
    if (folder.kind !== 'directory') {
      throw new AwmError('AWM-CFG-001', { details: { reason: folder.kind } });
    }
    await assertUsableConfigFolder(path, this.deps.platform, this.keys);
    return { kind: 'custom', path };
  }

  private newRecord(
    label: string,
    color: AccountColor | undefined,
    configDir: ConfigDirRef,
    input: { readonly rememberIdentity: boolean },
    managedDirectory: boolean,
  ): AccountRecord {
    const now = this.nowIso();
    return {
      id: this.deps.ids.uuid(),
      label,
      ...(color === undefined ? {} : { color }),
      configDir,
      // Only an explicit `true` counts as consent to store identity values.
      rememberIdentity: input.rememberIdentity === true,
      managedDirectory,
      createdAt: now,
      updatedAt: now,
    };
  }

  // ----------------------------------------------------------------------------------------------
  // Internals: verification
  // ----------------------------------------------------------------------------------------------

  private async runVerification(id: string, reason: VerifyReason): Promise<VerificationRecord> {
    const record = requireAccount(await this.deps.registry.read(), id);
    this.applyAuthEvent(id, { type: 'VERIFY_STARTED' });
    const verification = await this.verifyRecord(record).catch((error: unknown) => {
      this.logger.error('Account verification failed unexpectedly', error);
      return failedVerification(this.nowIso(), toAwmError(error).code);
    });
    this.session.recordVerification(id, verification);
    for (const event of authEventsForOutcome(verification.outcome)) this.applyAuthEvent(id, event);
    await this.persistVerification(id, verification);
    this.logger.info('Account verified', {
      reason,
      outcome: verification.outcome,
      errorCode: verification.errorCode,
    });
    return verification;
  }

  private async verifyRecord(record: AccountRecord): Promise<VerificationRecord> {
    const at = this.deps.clock.now();
    const cli = await this.verificationCli();
    if (!cli.usable) return failedVerification(at.toISOString(), cli.errorCode, cli.cliVersion);
    const folderProblem = await this.folderProblem(record, at.toISOString(), cli.cliVersion);
    if (folderProblem !== undefined) return folderProblem;
    const result = await this.runAuthStatus(record, cli);
    if (result instanceof AwmError) {
      return failedVerification(at.toISOString(), result.code, cli.cliVersion);
    }
    return verificationFromAuthStatus(result, {
      at,
      cliVersion: cli.cliVersion,
      capabilities: cli.capabilities,
      expectedConfigDirectory: this.configDirPath(record.configDir),
      expectedIdentity: this.session.expectedIdentity(record),
      platform: this.deps.platform.info.id,
    });
  }

  /** `auth status` is never run below the safe version (ADR-0012) nor without a known version. */
  private async verificationCli(): Promise<VerificationCli> {
    const selected = (await this.deps.runtime.current()).selected;
    if (selected === undefined) return { usable: false, errorCode: 'AWM-CMP-001' };
    const version = selected.version;
    if (version === undefined) return { usable: false, errorCode: 'AWM-CMP-002' };
    const cliVersion = formatCliVersion(version);
    const capabilities = await this.deps.runtime.capabilities();
    if (capabilities?.authSubcommands !== true || !capabilities.safeAuthStatus) {
      return { usable: false, errorCode: 'AWM-CMP-002', cliVersion };
    }
    return { usable: true, executable: selected.path, version, capabilities, cliVersion };
  }

  /** A custom folder must exist first: `auth status` would silently create a missing one. */
  private async folderProblem(
    record: AccountRecord,
    at: string,
    cliVersion: string,
  ): Promise<VerificationRecord | undefined> {
    if (record.configDir.kind === 'default') return undefined;
    const folder = await probeDirectory(this.deps.fs, record.configDir.path);
    switch (folder.kind) {
      case 'directory':
        return undefined;
      case 'missing':
        return outcomeOnly(at, 'missing-directory', 'AWM-CFG-001', cliVersion);
      case 'not-directory':
        return failedVerification(at, 'AWM-CFG-002', cliVersion);
      case 'inaccessible':
        return failedVerification(at, folder.errorCode, cliVersion);
    }
  }

  private async runAuthStatus(
    record: AccountRecord,
    cli: Extract<VerificationCli, { usable: true }>,
  ): Promise<AuthStatusResult | AwmError> {
    try {
      return await this.deps.authStatus.run({
        executable: cli.executable,
        version: cli.version,
        account: record.configDir,
        cwd: this.deps.neutralCwd,
      });
    } catch (error) {
      const failure = toAwmError(error, 'AWM-PROC-001');
      this.logger.warn('The Claude CLI could not report the sign-in status', {
        code: failure.code,
      });
      return failure;
    }
  }

  private async persistVerification(id: string, verification: VerificationRecord): Promise<void> {
    try {
      await this.deps.registry.update((doc) =>
        updateAccountIfPresent(doc, id, (record) => withVerification(record, verification)),
      );
    } catch (error) {
      // The result stays available in this window; the next verification persists again.
      this.logger.error('The verification result could not be saved', error);
    }
  }
}
