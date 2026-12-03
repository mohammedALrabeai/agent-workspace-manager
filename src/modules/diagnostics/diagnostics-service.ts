/**
 * Diagnostics center (spec §23; FR-DIA-01). Runs every check of ./checks and returns one report.
 *
 *  - Isolation: each check runs on its own; a check that throws or exceeds its deadline becomes one result
 *    with severity 'error' and the AwmError code, and every other check still runs.
 *  - Read-only: nothing is written, nothing is repaired. The CLI is re-discovered (`--version` against the
 *    extension's empty probe folder) and `auth status` runs only with `includeAccountVerification`.
 *  - Privacy: results carry display-safe params only (see ./context). Identity values met while checking are
 *    kept in memory for report redaction (redactionSecrets), never logged and never put into results.
 */
import { ERROR_DEFINITIONS, toAwmError, type RecoveryAction } from '../../core/errors';
import type { Logger } from '../../core/logger';
import { ALL_CHECKS } from './checks';
import {
  DEFAULT_CHECK_TIMEOUT_MS,
  failureOutcome,
  RunContext,
  timeoutOrDefault,
  withDeadline,
  type CheckDefinition,
  type CheckOutcome,
  type DiagnosticsDeps,
} from './context';
import type { CheckSeverity, DiagnosticCheck, DiagnosticReport, DiagnosticsService } from './types';

/** The recovery action of an outcome, or the default one of its error code. */
function recoveryOf(result: CheckOutcome): RecoveryAction | undefined {
  if (result.recovery !== undefined) return result.recovery;
  if (result.errorCode === undefined) return undefined;
  const definition: { readonly summary: string; readonly recovery?: RecoveryAction } =
    ERROR_DEFINITIONS[result.errorCode];
  return definition.recovery;
}

function toDiagnosticCheck(check: CheckDefinition, result: CheckOutcome): DiagnosticCheck {
  const recovery = recoveryOf(result);
  return Object.freeze({
    id: check.id,
    category: check.category,
    severity: result.severity,
    params: Object.freeze({ ...result.params }),
    ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
    ...(recovery === undefined ? {} : { recovery }),
  });
}

function countBySeverity(checks: readonly DiagnosticCheck[]): Record<CheckSeverity, number> {
  const counts: Record<CheckSeverity, number> = { ok: 0, info: 0, warning: 0, error: 0 };
  for (const check of checks) counts[check.severity]++;
  return counts;
}

export class DefaultDiagnosticsService implements DiagnosticsService {
  private readonly logger: Logger;
  private readonly checkTimeoutMs: number;
  /** One run per kind at a time: a second request joins the running one. */
  private readonly running = new Map<boolean, Promise<DiagnosticReport>>();
  private secrets: readonly string[] = [];

  /** `checks` defaults to every built-in check (tests may pass their own). */
  constructor(
    private readonly deps: DiagnosticsDeps,
    private readonly checks: readonly CheckDefinition[] = ALL_CHECKS,
  ) {
    this.logger = deps.logger.child('diagnostics');
    this.checkTimeoutMs = timeoutOrDefault(deps.checkTimeoutMs, DEFAULT_CHECK_TIMEOUT_MS);
  }

  /** Runs all checks. `auth status` runs only when `includeAccountVerification` is exactly true. */
  run(options: { readonly includeAccountVerification: boolean }): Promise<DiagnosticReport> {
    const includeVerification = options?.includeAccountVerification === true;
    const pending = this.running.get(includeVerification);
    if (pending !== undefined) return pending;
    const run = this.execute(includeVerification).finally(() => {
      this.running.delete(includeVerification);
    });
    this.running.set(includeVerification, run);
    return run;
  }

  /**
   * E-mail addresses and organization names/ids of the accounts seen by the latest finished run. Report
   * exporters use them to redact identities wherever they might appear; they are never shown or logged.
   */
  redactionSecrets(): readonly string[] {
    return this.secrets;
  }

  private async execute(includeVerification: boolean): Promise<DiagnosticReport> {
    const context = new RunContext(this.deps, includeVerification);
    this.logger.info('Diagnostics started', { includeVerification });
    const results = await Promise.all(this.checks.map((check) => this.runCheck(check, context)));
    const checks = Object.freeze(results.flat());
    this.secrets = Object.freeze(context.identitySecrets());
    const counts = countBySeverity(checks);
    this.logger.info('Diagnostics finished', {
      checks: checks.length,
      errors: counts.error,
      warnings: counts.warning,
      durationMs: Math.max(0, this.deps.clock.now().getTime() - context.now.getTime()),
    });
    const { info } = this.deps.platform;
    return Object.freeze({
      generatedAt: context.now.toISOString(),
      extensionVersion: this.deps.extensionVersion,
      vscodeVersion: this.deps.environment.vscodeVersion,
      platform: [info.id, info.arch, info.release].filter((part) => part !== '').join(' '),
      checks,
    });
  }

  private async runCheck(check: CheckDefinition, context: RunContext): Promise<DiagnosticCheck[]> {
    try {
      // A synchronous throw becomes a rejection, so it is isolated like an asynchronous one.
      const work = Promise.resolve().then(() => check.run(context));
      const timeout = check.timeoutMs === undefined ? this.checkTimeoutMs : check.timeoutMs;
      const outcomes = timeout === null ? await work : await withDeadline(work, timeout);
      return outcomes.map((result) => toDiagnosticCheck(check, result));
    } catch (error) {
      const failure = toAwmError(error);
      this.logger.warn('A diagnostic check failed', { check: check.id, code: failure.code });
      return [toDiagnosticCheck(check, failureOutcome(failure))];
    }
  }
}
