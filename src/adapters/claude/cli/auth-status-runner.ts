/**
 * Runs `claude auth status --json` for one account (ADR-0012):
 *  - only on CLIs with `auth` subcommands AND the safe-refresh fix (>= 2.1.317): on an older CLI the
 *    words would be sent as a PROMPT (< 2.1.41) or an interrupted run could spend the refresh token;
 *  - the exact environment terminals of that account use (buildAccountEnvironment, purpose 'status');
 *  - on timeout the process is abandoned, never killed (it may be saving a refreshed token);
 *  - single-flight per account: concurrent calls share one process;
 *  - stdout/stderr are never logged; only the result kind, exit code and field presence are.
 */
import { AwmError } from '../../../core/errors';
import type { Logger } from '../../../core/logger';
import type { ConfigDirRef } from '../../../domain/account';
import type { ProcessResult, ProcessRunner, ProcessSpec } from '../../../infrastructure/process';
import type { PlatformId } from '../../platforms';
import type { AuthStatusRequest, AuthStatusResult, AuthStatusRunner } from '../types';
import { parseAuthStatusOutput } from './auth-status-parser';
import { buildAccountEnvironment, toProcessEnv, type HostEnvironment } from './environment';
import { mapLaunchFailure } from './launch-safety';
import { capabilitiesFor, COMPATIBILITY_GATES, formatVersion } from './version';

export const AUTH_STATUS_ARGS: readonly string[] = Object.freeze(['auth', 'status', '--json']);
/** ADR-0012: at least 60 s; the process is abandoned, not killed, when it elapses. */
export const DEFAULT_AUTH_STATUS_TIMEOUT_MS = 60_000;
export const AUTH_STATUS_MAX_OUTPUT_BYTES = 256 * 1024;

export interface CliAuthStatusRunnerDeps {
  readonly runner: ProcessRunner;
  /** Environment the runner's children inherit (the extension host's). */
  readonly hostEnv: HostEnvironment;
  readonly platform: PlatformId;
  readonly logger: Logger;
}

/** Single-flight key: the default account, or the exact custom string (never a re-spelled path). */
export function authStatusKey(account: ConfigDirRef): string {
  return account.kind === 'default' ? 'default' : `custom:${account.path}`;
}

/** AWM-CMP-002 when the CLI version must not run `auth status`; undefined when it may. */
function unsupportedVersion(request: AuthStatusRequest): AwmError | undefined {
  const capabilities = capabilitiesFor(request.version);
  if (capabilities.authSubcommands && capabilities.safeAuthStatus) return undefined;
  return new AwmError('AWM-CMP-002', {
    details: {
      operation: 'auth-status',
      version: formatVersion(request.version),
      required: COMPATIBILITY_GATES.safeAuthStatus.minimum,
    },
  });
}

function toResult(result: ProcessResult): AuthStatusResult {
  if (result.timedOut) return Object.freeze({ kind: 'timeout' });
  return parseAuthStatusOutput(result.stdout, result.exitCode);
}

export class CliAuthStatusRunner implements AuthStatusRunner {
  private readonly inFlight = new Map<string, Promise<AuthStatusResult>>();

  constructor(private readonly deps: CliAuthStatusRunnerDeps) {}

  /**
   * Throws AWM-CMP-002 below 2.1.317 (before anything is started), AWM-CFG-002 for an unusable custom
   * config dir, AWM-CMP-007 when a Windows batch launcher cannot be started safely, and the runner's
   * AWM-VAL-001 / AWM-PROC-001 for invalid specs or start failures.
   */
  run(request: AuthStatusRequest): Promise<AuthStatusResult> {
    const refusal = unsupportedVersion(request);
    if (refusal !== undefined) return Promise.reject(refusal);
    const key = authStatusKey(request.account);
    const running = this.inFlight.get(key);
    if (running !== undefined) return running;
    const started = this.execute(request).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, started);
    return started;
  }

  private spec(request: AuthStatusRequest): ProcessSpec {
    const { overlay } = buildAccountEnvironment(request.account, this.deps.hostEnv, {
      purpose: 'status',
      platform: this.deps.platform,
    });
    return {
      executable: request.executable,
      args: AUTH_STATUS_ARGS,
      env: toProcessEnv(overlay),
      envMode: 'inherit',
      cwd: request.cwd,
      timeoutMs: request.timeoutMs ?? DEFAULT_AUTH_STATUS_TIMEOUT_MS,
      onTimeout: 'abandon',
      maxOutputBytes: AUTH_STATUS_MAX_OUTPUT_BYTES,
    };
  }

  private async execute(request: AuthStatusRequest): Promise<AuthStatusResult> {
    const spec = this.spec(request);
    let processResult: ProcessResult;
    try {
      processResult = await this.deps.runner.run(spec);
    } catch (error) {
      const failure = mapLaunchFailure(error);
      this.deps.logger.warn('Claude auth status could not be started', {
        code: failure.code,
        account: request.account.kind,
      });
      throw failure;
    }
    const result = toResult(processResult);
    this.logResult(request, result);
    return result;
  }

  private logResult(request: AuthStatusRequest, result: AuthStatusResult): void {
    const status = result.kind === 'ok' ? result.status : undefined;
    this.deps.logger.info('Claude auth status finished', {
      kind: result.kind,
      exitCode: result.kind === 'timeout' ? undefined : (result.exitCode ?? 'none'),
      account: request.account.kind,
      hasEmail: status === undefined ? undefined : status.identity.email !== undefined,
      hasOrgId: status === undefined ? undefined : status.identity.orgId !== undefined,
      hasConfigDirectory: status === undefined ? undefined : status.configDirectory !== undefined,
      hasLoginExpiresAt: status === undefined ? undefined : status.loginExpiresAt !== undefined,
    });
  }
}
