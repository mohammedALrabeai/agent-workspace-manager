/**
 * LoginService: Anthropic's own sign-in flow, completed by the user (ADR-0006).
 *
 * A visible terminal runs `claude auth login [--console|--sso]` directly (no shell) with the account's
 * environment; the user finishes in the browser. When the terminal closes, a fresh `auth status`
 * decides the outcome. The terminal's output is never read: codes, tokens, passwords and e-mail
 * addresses never pass through the extension, no e-mail is pre-filled, and nothing here ever logs out.
 * One sign-in per account at a time.
 */
import type { ClaudeRuntime, LaunchSpecBuilder, LoginMethod } from '../../adapters/claude/types';
import type { PlatformAdapter } from '../../adapters/platforms/types';
import type {
  LaunchedTerminal,
  TerminalLaunchSpec,
  TerminalPort,
} from '../../adapters/vscode/ports';
import { AwmError, toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { AccountRecord, VerificationRecord } from '../../domain/account';
import type { AccountAuthEvent } from '../../domain/state-machines';
import type { FileSystem } from '../../infrastructure/fs/types';
import {
  ACCOUNT_DIRECTORY_MODE,
  isAccountAuthEventSink,
  probeDirectory,
  type AccountAuthEventSink,
  type AccountService,
} from '../accounts';
import type { LoginOutcome, LoginRequest, LoginService } from './types';

const LOGIN_METHODS: ReadonlySet<string> = new Set<LoginMethod>(['claudeai', 'console', 'sso']);
const LOGIN_REASONS: ReadonlySet<string> = new Set<LoginRequest['reason']>(['add', 'reconnect']);

export interface LoginServiceDeps {
  readonly accounts: AccountService;
  readonly runtime: ClaudeRuntime;
  readonly launchSpecs: LaunchSpecBuilder;
  readonly terminal: TerminalPort;
  /** Checks the account folder; re-creates a deleted managed folder with mode 0700. */
  readonly fs: FileSystem;
  /** Home folder: working directory of the default account's sign-in. */
  readonly platform: PlatformAdapter;
  readonly logger: Logger;
  /**
   * Receives the LOGIN_* events of the account authentication machine. Defaults to `accounts` when it
   * implements the sink (RegistryAccountService does).
   */
  readonly authEvents?: AccountAuthEventSink;
}

/**
 * Outcome of a sign-in from the verification that followed it and the terminal's exit code
 * (undefined when the user closed the terminal):
 *  - authenticated: 'signed-in'; mismatch (identity, organization or redirected folder): 'mismatch';
 *  - otherwise a closed terminal is 'cancelled' and a non-zero exit 'failed' (AWM-AUTH-004);
 *  - exit 0 while still signed out (or expired): 'still-signed-out';
 *  - exit 0 while the folder's login cannot be confirmed (environment override, unsupported method,
 *    missing folder, verification error): 'failed' with the verification's error code.
 */
export function loginOutcome(
  verification: VerificationRecord,
  exitCode: number | undefined,
): LoginOutcome {
  if (verification.outcome === 'authenticated') return { kind: 'signed-in', verification };
  if (verification.outcome === 'mismatch') return { kind: 'mismatch', verification };
  if (exitCode === undefined) return { kind: 'cancelled', verification };
  if (exitCode !== 0) return { kind: 'failed', errorCode: 'AWM-AUTH-004', exitCode };
  if (verification.outcome === 'unauthenticated' || verification.outcome === 'expired') {
    return { kind: 'still-signed-out', verification };
  }
  return { kind: 'failed', errorCode: verification.errorCode ?? 'AWM-AUTH-004', exitCode };
}

function invalidRequest(field: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason: 'unsupported-value' } });
}

function validateRequest(request: LoginRequest): LoginRequest {
  if (typeof request.accountId !== 'string' || request.accountId.length === 0) {
    throw invalidRequest('accountId');
  }
  if (!LOGIN_METHODS.has(request.method)) throw invalidRequest('method');
  if (!LOGIN_REASONS.has(request.reason)) throw invalidRequest('reason');
  return request;
}

/**
 * Safety interlock: the sign-in terminal must run exactly `<selected executable> auth login ...` and
 * must never pre-fill an e-mail address.
 */
function assertSignInCommand(spec: TerminalLaunchSpec, executable: string): void {
  const [command, subcommand] = spec.args;
  const prefillsEmail = spec.args.some((arg) => arg === '--email' || arg.startsWith('--email='));
  if (
    spec.executable !== executable ||
    command !== 'auth' ||
    subcommand !== 'login' ||
    prefillsEmail
  ) {
    throw new AwmError('AWM-INT-001', { details: { reason: 'unexpected-sign-in-command' } });
  }
}

export class TerminalLoginService implements LoginService {
  private readonly running = new Set<string>();
  private readonly authEvents: AccountAuthEventSink | undefined;
  private readonly logger: Logger;

  constructor(private readonly deps: LoginServiceDeps) {
    this.authEvents =
      deps.authEvents ?? (isAccountAuthEventSink(deps.accounts) ? deps.accounts : undefined);
    this.logger = deps.logger.child('login');
  }

  isInProgress(accountId: string): boolean {
    return this.running.has(accountId);
  }

  async login(request: LoginRequest): Promise<LoginOutcome> {
    const { accountId, method, reason } = validateRequest(request);
    if (this.running.has(accountId)) {
      throw new AwmError('AWM-CONC-003', { details: { operation: 'sign-in' } });
    }
    this.running.add(accountId);
    try {
      return await this.signIn(accountId, method, reason);
    } finally {
      this.running.delete(accountId);
    }
  }

  private async signIn(
    accountId: string,
    method: LoginMethod,
    reason: LoginRequest['reason'],
  ): Promise<LoginOutcome> {
    const account = (await this.deps.accounts.get(accountId)).record;
    const executable = await this.signInExecutable();
    const cwd = await this.workingDirectory(account);
    const spec = this.deps.launchSpecs.login(
      executable,
      account.configDir,
      account.label,
      method,
      cwd,
    );
    assertSignInCommand(spec, executable);
    const terminal = this.openTerminal(accountId, spec);
    this.logger.info('Sign-in terminal opened', { method, reason, kind: account.configDir.kind });
    const exit = await terminal.exited;
    this.emit(accountId, { type: 'LOGIN_FINISHED' });
    const outcome = loginOutcome(await this.verifyAfterSignIn(accountId), exit.exitCode);
    this.logger.info('Sign-in finished', {
      outcome: outcome.kind,
      exitReason: exit.reason,
      exitCode: exit.exitCode,
    });
    return outcome;
  }

  /** `claude auth ...` exists since 2.1.41; older CLIs would treat the words as a prompt. */
  private async signInExecutable(): Promise<string> {
    const selected = (await this.deps.runtime.current()).selected;
    if (selected === undefined) throw new AwmError('AWM-CMP-001');
    const capabilities = await this.deps.runtime.capabilities();
    if (capabilities?.authSubcommands !== true) {
      throw new AwmError('AWM-CMP-002', { details: { reason: 'no-auth-subcommands' } });
    }
    return selected.path;
  }

  /**
   * The account folder (custom) or the home folder (default account). A deleted managed folder is
   * re-created with mode 0700 (the CLI would create it with default modes); a missing imported folder
   * is reported, because recreating it would hide a moved or renamed folder.
   */
  private async workingDirectory(account: AccountRecord): Promise<string> {
    if (account.configDir.kind === 'default') return this.deps.platform.paths.homeDir();
    const folder = account.configDir.path;
    const probe = await probeDirectory(this.deps.fs, folder);
    switch (probe.kind) {
      case 'directory':
        return folder;
      case 'missing':
        if (!account.managedDirectory) {
          throw new AwmError('AWM-CFG-001', { details: { reason: 'missing' } });
        }
        await this.deps.fs.mkdirp(folder, ACCOUNT_DIRECTORY_MODE);
        this.logger.info('Re-created the missing folder of a managed account');
        return folder;
      case 'not-directory':
        throw new AwmError('AWM-CFG-002', { details: { reason: 'not-directory' } });
      case 'inaccessible':
        throw new AwmError(probe.errorCode, { details: { reason: 'folder-not-readable' } });
    }
  }

  private openTerminal(accountId: string, spec: TerminalLaunchSpec): LaunchedTerminal {
    this.emit(accountId, { type: 'LOGIN_STARTED' });
    try {
      return this.deps.terminal.launch(spec, { reveal: true });
    } catch (error) {
      this.emit(accountId, { type: 'LOGIN_FAILED' });
      throw toAwmError(error, 'AWM-PROC-001');
    }
  }

  private async verifyAfterSignIn(accountId: string): Promise<VerificationRecord> {
    try {
      return await this.deps.accounts.verify(accountId, { reason: 'login' });
    } catch (error) {
      this.emit(accountId, { type: 'VERIFY_FAILED' });
      throw toAwmError(error);
    }
  }

  private emit(accountId: string, event: AccountAuthEvent): void {
    this.authEvents?.applyAuthEvent(accountId, event);
  }
}
