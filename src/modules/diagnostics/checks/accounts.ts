/**
 * Account checks (ACCOUNT_ISOLATION_SPECIFICATION; FR-ACC-06..10; ADR-0012): every managed account's
 * folder, permissions, last known sign-in state, duplicates and risky folder paths. `auth status` runs ONLY
 * when the user asked for it (`includeAccountVerification`), one account at a time, never killed.
 *
 * Identity values (e-mail, organization) are never put into params; the run context notes them for report
 * redaction.
 */
import type { PathService, PlatformId } from '../../../adapters/platforms/types';
import { toAwmError, type ErrorCode } from '../../../core/errors';
import {
  sameIdentity,
  type AccountIdentity,
  type VerificationOutcome,
  type VerificationRecord,
} from '../../../domain/account';
import { probeDirectory, type AccountView } from '../../accounts';
import {
  accountParams,
  asErrorCode,
  eachIsolated,
  isolated,
  outcome,
  withDeadline,
  type CheckContext,
  type CheckDefinition,
  type CheckOutcome,
  type OutcomeOptions,
} from '../context';
import type { CheckSeverity } from '../types';

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const CLI_VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;
/** Group and other permission bits: managed folders must be owner-only (0700). */
const GROUP_OTHER_BITS = 0o077;
const ONEDRIVE_SEGMENT = /^onedrive\b/i;

/** Hebrew, Arabic, Syriac, Thaana, N'Ko, Samaritan, Mandaic and their presentation forms. */
const RIGHT_TO_LEFT_RANGES: readonly (readonly [number, number])[] = [
  [0x0590, 0x08ff],
  [0xfb1d, 0xfdff],
  [0xfe70, 0xfeff],
];

/** UTF-16 code units (all ranges checked here lie in the Basic Multilingual Plane). */
function codeUnits(text: string): number[] {
  const units: number[] = [];
  for (let index = 0; index < text.length; index++) units.push(text.charCodeAt(index));
  return units;
}

/** Any character outside ASCII (Claude Code turns each UTF-16 unit of it into "-" in folder names). */
function hasNonAscii(text: string): boolean {
  return codeUnits(text).some((unit) => unit > 0x7f);
}

function hasRightToLeft(text: string): boolean {
  return codeUnits(text).some((unit) =>
    RIGHT_TO_LEFT_RANGES.some(([first, last]) => unit >= first && unit <= last),
  );
}

// ------------------------------------------------------------------------------------------------
// account.directory
// ------------------------------------------------------------------------------------------------

const accountDirectory: CheckDefinition = {
  id: 'account.directory',
  category: 'accounts',
  async run(context) {
    return eachIsolated(await context.accounts(), accountParams, async (view) => {
      const kind = view.record.configDir.kind;
      const params = { ...accountParams(view), kind, path: context.display(view.configDirPath) };
      const folder = await probeDirectory(context.deps.fs, view.configDirPath);
      switch (folder.kind) {
        case 'directory':
          return [outcome('ok', params)];
        case 'missing':
          // The default folder is created by Claude Code on first use; a custom one must exist (R3).
          return kind === 'default'
            ? [outcome('info', { ...params, exists: false })]
            : [outcome('error', params, { errorCode: 'AWM-CFG-001' })];
        case 'not-directory':
          return [outcome('error', params, { errorCode: 'AWM-CFG-002' })];
        case 'inaccessible':
          return [outcome('error', params, { errorCode: folder.errorCode })];
      }
    });
  },
};

// ------------------------------------------------------------------------------------------------
// account.permissions
// ------------------------------------------------------------------------------------------------

/** POSIX only: folders created by the extension must have no group/other permission bits. */
const accountPermissions: CheckDefinition = {
  id: 'account.permissions',
  category: 'accounts',
  async run(context) {
    if (context.platformId === 'win32') return [];
    const managed = (await context.accounts()).filter(
      (view) => view.record.managedDirectory && view.record.configDir.kind === 'custom',
    );
    return eachIsolated(managed, accountParams, async (view) => {
      const info = await context.deps.fs.stat(view.configDirPath);
      // A missing or invalid folder is reported by account.directory.
      if (info === undefined || info.type !== 'directory') return [];
      const mode = info.mode & 0o777;
      const params = { ...accountParams(view), mode: mode.toString(8).padStart(3, '0') };
      return (mode & GROUP_OTHER_BITS) === 0
        ? [outcome('ok', params)]
        : [outcome('warning', params, { errorCode: 'AWM-PERM-003' })];
    });
  },
};

// ------------------------------------------------------------------------------------------------
// Verification results (last known and fresh)
// ------------------------------------------------------------------------------------------------

interface Verdict {
  readonly severity: CheckSeverity;
  readonly errorCode?: ErrorCode;
}

const VERDICTS: Readonly<Record<VerificationOutcome, Verdict>> = {
  authenticated: { severity: 'ok' },
  unauthenticated: { severity: 'warning', errorCode: 'AWM-AUTH-001' },
  expired: { severity: 'warning', errorCode: 'AWM-AUTH-009' },
  mismatch: { severity: 'error', errorCode: 'AWM-AUTH-002' },
  'unsupported-auth': { severity: 'warning', errorCode: 'AWM-AUTH-006' },
  'env-override': { severity: 'warning', errorCode: 'AWM-AUTH-007' },
  'missing-directory': { severity: 'error', errorCode: 'AWM-CFG-001' },
  error: { severity: 'warning', errorCode: 'AWM-INT-001' },
};

/** Fallback for an outcome this release does not know (the registry file is untrusted input). */
const UNKNOWN_OUTCOME: Verdict = { severity: 'warning', errorCode: 'AWM-INT-001' };

function verdictOf(record: VerificationRecord): Verdict {
  const verdict = Object.hasOwn(VERDICTS, record.outcome)
    ? VERDICTS[record.outcome]
    : UNKNOWN_OUTCOME;
  if (verdict.errorCode === undefined) return verdict;
  // The record's own code is more precise (e.g. AWM-AUTH-008 organization change, AWM-CMP-002).
  return {
    severity: verdict.severity,
    errorCode: asErrorCode(record.errorCode) ?? verdict.errorCode,
  };
}

function ageInMinutes(at: string, now: Date): number | undefined {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return undefined;
  return Math.max(0, Math.floor((now.getTime() - time) / 60_000));
}

function verificationOutcome(
  view: AccountView,
  record: VerificationRecord,
  context: CheckContext,
): CheckOutcome {
  const verdict = verdictOf(record);
  const valid = ISO_TIMESTAMP.test(record.at);
  const params = {
    ...accountParams(view),
    outcome: Object.hasOwn(VERDICTS, record.outcome) ? record.outcome : 'unknown',
    at: valid ? record.at : undefined,
    ageMinutes: valid ? ageInMinutes(record.at, context.now) : undefined,
    cliVersion:
      record.cliVersion !== undefined && CLI_VERSION.test(record.cliVersion)
        ? record.cliVersion
        : undefined,
  };
  const options: OutcomeOptions =
    verdict.errorCode === undefined ? {} : { errorCode: verdict.errorCode };
  return outcome(verdict.severity, params, options);
}

/**
 * The newest verification known to this window: outcome and age, without running the CLI. A successful
 * verification older than `verification.maxAgeMinutes` no longer proves the account (ADR-0012).
 */
const accountLastVerification: CheckDefinition = {
  id: 'account.last-verification',
  category: 'accounts',
  async run(context) {
    const maxAgeMinutes = context.deps.settings.current().verificationMaxAgeMinutes;
    return eachIsolated(await context.accounts(), accountParams, (view) => {
      const record = view.lastVerification ?? view.record.lastVerification;
      if (record === undefined) {
        return [
          outcome(
            'info',
            { ...accountParams(view), outcome: 'never' },
            { recovery: 'verifyAccount' },
          ),
        ];
      }
      const result = verificationOutcome(view, record, context);
      const age = result.params.ageMinutes;
      const stale = typeof age !== 'number' || age > maxAgeMinutes;
      if (record.outcome === 'authenticated' && stale) {
        return [outcome('info', { ...result.params, stale: true }, { recovery: 'verifyAccount' })];
      }
      return [result];
    });
  },
};

/** Why verification cannot run with the selected CLI (ADR-0012: safe `auth status` only). */
async function verificationBlocker(context: CheckContext): Promise<ErrorCode | undefined> {
  const capabilities = await context.capabilities();
  if (capabilities === undefined) return 'AWM-CMP-001';
  return capabilities.authSubcommands && capabilities.safeAuthStatus ? undefined : 'AWM-CMP-002';
}

/**
 * Fresh `auth status` per account, only on explicit request, sequentially (one CLI process at a time).
 * With an unusable CLI nothing is run, so the stored last verification is not overwritten by an error.
 */
const accountVerification: CheckDefinition = {
  id: 'account.verification',
  category: 'accounts',
  // Each account has its own deadline below; the number of accounts decides the total duration.
  timeoutMs: null,
  async run(context) {
    if (!context.includeAccountVerification) return [];
    const views = await context.accounts();
    if (views.length === 0) return [];
    const blocker = await verificationBlocker(context);
    if (blocker !== undefined) {
      return views.map((view) =>
        outcome('warning', { ...accountParams(view), skipped: true }, { errorCode: blocker }),
      );
    }
    const results: CheckOutcome[] = [];
    for (const view of views) {
      const verified = await isolated(accountParams(view), async () => {
        const verification = context.deps.accounts.verify(view.record.id, {
          reason: 'diagnostics',
        });
        const record = await withDeadline(verification, context.verificationTimeoutMs);
        context.noteIdentity(record.identity);
        return [verificationOutcome(view, record, context)];
      });
      results.push(...verified);
    }
    return results;
  },
};

// ------------------------------------------------------------------------------------------------
// account.duplicate
// ------------------------------------------------------------------------------------------------

/** Comparison key of a folder (realpath + case rule); its lexical key when it cannot be resolved. */
async function folderKey(paths: PathService, path: string, linux: boolean): Promise<string> {
  try {
    const canonical = await paths.canonicalize(path);
    return paths.toKey(canonical, await paths.isCaseSensitive(canonical));
  } catch {
    return paths.toKey(path, linux);
  }
}

function knownIdentity(view: AccountView): AccountIdentity | undefined {
  return view.identity ?? view.lastVerification?.identity ?? view.record.expectedIdentity;
}

/** Same person and organization: both e-mails known and equal, organizations not different. */
function sameVerifiedIdentity(
  a: AccountIdentity | undefined,
  b: AccountIdentity | undefined,
): boolean {
  return Boolean(a?.email) && Boolean(b?.email) && sameIdentity(a, b);
}

/**
 * Items grouped so that every member is related to every other member (in list order); only groups of
 * two or more. Identities may be partial (an e-mail without an organization), so relatedness is not
 * transitive: "a@x (org 1)" and "a@x (org 2)" must not end up together through an "a@x" without one.
 */
function groupsOf<T>(items: readonly T[], related: (a: T, b: T) => boolean): T[][] {
  const assigned = new Set<T>();
  const groups: T[][] = [];
  for (const [position, first] of items.entries()) {
    if (assigned.has(first)) continue;
    const group = [first];
    for (const other of items.slice(position + 1)) {
      if (!assigned.has(other) && group.every((member) => related(member, other))) {
        assigned.add(other);
        group.push(other);
      }
    }
    if (group.length > 1) groups.push(group);
  }
  return groups;
}

interface AccountFacts {
  readonly view: AccountView;
  readonly folderKey: string;
  readonly identity: AccountIdentity | undefined;
}

function duplicateOutcome(
  members: readonly AccountFacts[],
  reason: 'same-folder' | 'same-identity',
): CheckOutcome {
  return outcome(
    'warning',
    {
      reason,
      accounts: members.map((member) => member.view.record.label).join(', '),
      accountIds: members.map((member) => member.view.record.id).join(','),
    },
    reason === 'same-folder' ? { errorCode: 'AWM-CFG-005' } : {},
  );
}

/**
 * Two accounts on one folder (for example the default account and a custom account spelled "~/.claude"),
 * or two folders signed in to the same identity (FR-ACC-10).
 */
const accountDuplicate: CheckDefinition = {
  id: 'account.duplicate',
  category: 'accounts',
  async run(context) {
    const views = await context.accounts();
    const paths = context.deps.platform.paths;
    const linux = context.platformId === 'linux';
    const facts = await Promise.all(
      views.map(async (view): Promise<AccountFacts> => ({
        view,
        folderKey: await folderKey(paths, view.configDirPath, linux),
        identity: knownIdentity(view),
      })),
    );
    const results = [
      ...groupsOf(facts, (a, b) => a.folderKey === b.folderKey).map((group) =>
        duplicateOutcome(group, 'same-folder'),
      ),
      ...groupsOf(facts, (a, b) => sameVerifiedIdentity(a.identity, b.identity)).map((group) =>
        duplicateOutcome(group, 'same-identity'),
      ),
    ];
    return results.length > 0 ? results : [outcome('ok', { accounts: views.length })];
  },
};

// ------------------------------------------------------------------------------------------------
// account.path-risk
// ------------------------------------------------------------------------------------------------

export type AccountPathRisk = 'non-ascii' | 'rtl-unsupported-cli' | 'onedrive' | 'unc';

/**
 * Risks of an account folder path. Windows (COMPATIBILITY_LIMITATIONS.md §7.15, §10.19): non-ASCII,
 * right-to-left text with a CLI older than 2.1.334, OneDrive and UNC locations. Any OS: non-ASCII
 * characters, which Claude Code turns into "-" in folder names (collisions, §7.10).
 */
export function accountPathRisks(
  path: string,
  platform: PlatformId,
  rtlPathsSafe: boolean,
): AccountPathRisk[] {
  const risks: AccountPathRisk[] = [];
  if (hasNonAscii(path)) risks.push('non-ascii');
  if (platform !== 'win32') return risks;
  if (hasRightToLeft(path) && !rtlPathsSafe) risks.push('rtl-unsupported-cli');
  if (path.split(/[\\/]+/).some((segment) => ONEDRIVE_SEGMENT.test(segment))) {
    risks.push('onedrive');
  }
  if (/^[\\/]{2}/.test(path)) risks.push('unc');
  return risks;
}

/** Windows: does the selected CLI print RTL path segments correctly (2.1.334+)? */
async function rtlPathsSafe(context: CheckContext): Promise<boolean> {
  if (context.platformId !== 'win32') return true;
  try {
    return (await context.capabilities())?.rtlPathsSafeOnWindows === true;
  } catch (error) {
    context.deps.logger.debug('CLI capabilities are unavailable for the account path check', {
      code: toAwmError(error).code,
    });
    return false;
  }
}

const accountPathRisk: CheckDefinition = {
  id: 'account.path-risk',
  category: 'accounts',
  async run(context) {
    const views = await context.accounts();
    const rtlSafe = await rtlPathsSafe(context);
    return eachIsolated(views, accountParams, (view) => {
      const risks = accountPathRisks(view.configDirPath, context.platformId, rtlSafe);
      if (risks.length === 0) return [outcome('ok', accountParams(view))];
      const params = {
        ...accountParams(view),
        path: context.display(view.configDirPath),
        risks: risks.join(','),
      };
      if (context.platformId !== 'win32') return [outcome('info', params)];
      const options: OutcomeOptions = risks.includes('rtl-unsupported-cli')
        ? { errorCode: 'AWM-CMP-006', recovery: 'installClaude' }
        : {};
      return [outcome('warning', params, options)];
    });
  },
};

export const ACCOUNT_CHECKS: readonly CheckDefinition[] = [
  accountDirectory,
  accountPermissions,
  accountLastVerification,
  accountVerification,
  accountDuplicate,
  accountPathRisk,
];
