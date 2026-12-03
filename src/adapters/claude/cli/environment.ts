/**
 * Child-process environment of one Claude Code account (ADR-0006, ADR-0009, ADR-0012; ACCOUNT_ISOLATION
 * specification R1-R5). Pure: it computes an overlay for the host environment (string = set, null =
 * remove) and reports risky inherited variables by NAME only. It never copies values into findings and
 * never mutates the host environment.
 */
import { AwmError } from '../../../core/errors';
import type { ConfigDirRef } from '../../../domain/account';
import { isFullyQualifiedPath, type PlatformId } from '../../platforms';
import type { AccountEnvironment, EnvironmentFinding } from '../types';

/** Environment of the extension host (or any parent environment) as seen by the overlay. */
export type HostEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * 'probe' (`--version` against the probe folder), 'status' (`auth status`), 'login' (`auth login` in a
 * visible terminal), 'interactive' (sessions, resume, continue, fork).
 */
export type EnvironmentPurpose = 'probe' | 'status' | 'login' | 'interactive';

export interface AccountEnvironmentOptions {
  readonly purpose: EnvironmentPurpose;
  /** Adds CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1 (setting `terminal.skipIdeAutoInstall`). */
  readonly skipIdeAutoInstall?: boolean;
  /** Required for 'probe': the extension's own empty probe folder (absolute); replaces the account. */
  readonly probeDir?: string;
  /** Platform whose rules apply (absolute paths; case-insensitive variable names on win32). */
  readonly platform: PlatformId;
}

export type ConfigDirProblem = 'empty' | 'nul-byte' | 'tilde' | 'relative';

export const CONFIG_DIR_VARIABLE = 'CLAUDE_CONFIG_DIR';
export const SECURE_STORAGE_VARIABLE = 'CLAUDE_SECURESTORAGE_CONFIG_DIR';
export const SKIP_IDE_AUTO_INSTALL_VARIABLE = 'CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL';

/**
 * Markers of a surrounding Claude Code session or IDE terminal. Inherited, they would make the child a
 * "nested" session (hidden from --resume/--continue), attach it to another session or IDE port, or
 * report a wrong entrypoint (CLAUDE_CODE_INTEGRATION.md §6.3, §12.13; COMPATIBILITY_LIMITATIONS.md §10.18).
 */
export const NESTED_SESSION_MARKERS: readonly string[] = Object.freeze([
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_PID',
  'CLAUDE_AGENT_SDK_VERSION',
]);

/** `auth login` would exchange these without the browser flow the user is meant to complete (§5.2). */
export const LOGIN_ONLY_REMOVALS: readonly string[] = Object.freeze([
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_SCOPES',
]);

/** Credential sources that beat the folder's own sign-in (authentication precedence, §6.1). */
export const CREDENTIAL_OVERRIDE_VARIABLES: readonly string[] = Object.freeze([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_FEDERATION_RULE_ID',
  // Federation pair (COMPATIBILITY_LIMITATIONS.md §10.7, ACCOUNT_ISOLATION R5).
  'ANTHROPIC_ORGANIZATION_ID',
]);

/** Third-party providers: the folder's claude.ai sign-in stays unused (§4.3). */
export const PROVIDER_OVERRIDE_VARIABLES: readonly string[] = Object.freeze([
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_MANTLE',
]);

type FindingKind = EnvironmentFinding['kind'];

interface FindingRule {
  readonly variable: string;
  readonly classify: (value: string, platform: PlatformId) => FindingKind;
}

const always =
  (kind: FindingKind): FindingRule['classify'] =>
  () =>
    kind;

/** Detection order is the display order of the findings. */
const FINDING_RULES: readonly FindingRule[] = Object.freeze([
  ...CREDENTIAL_OVERRIDE_VARIABLES.map((variable) => ({
    variable,
    classify: always('credential-override'),
  })),
  ...PROVIDER_OVERRIDE_VARIABLES.map((variable) => ({
    variable,
    classify: always('provider-override'),
  })),
  // Present even when empty: an empty value pins the default credential slot for every folder.
  { variable: SECURE_STORAGE_VARIABLE, classify: always('secure-storage-redirect') },
  {
    variable: CONFIG_DIR_VARIABLE,
    classify: (value: string, platform: PlatformId): FindingKind =>
      configDirProblem(value, platform) === undefined
        ? 'inherited-config-dir'
        : 'invalid-config-dir',
  },
  { variable: 'CLAUDE_CODE_PROJECT_DIR_NAME', classify: always('project-dir-override') },
  { variable: 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', classify: always('env-scrub') },
  ...NESTED_SESSION_MARKERS.map((variable) => ({
    variable,
    classify: always('nested-session-marker'),
  })),
]);

/**
 * Why a CLAUDE_CONFIG_DIR value is unusable, or undefined when it is an absolute path. Claude Code uses
 * the raw value: "~" is not expanded, a relative value is resolved against the cwd, and an EMPTY value
 * makes it keep files relative to the cwd while using the default credentials (ADR-0009; §2.4, §2.5).
 */
export function configDirProblem(
  value: unknown,
  platform: PlatformId,
): ConfigDirProblem | undefined {
  if (typeof value !== 'string' || value.length === 0) return 'empty';
  if (value.includes('\0')) return 'nul-byte';
  if (value.startsWith('~')) return 'tilde';
  return isFullyQualifiedPath(platform, value) ? undefined : 'relative';
}

function invalidProbeDir(reason: string): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field: 'probeDir', reason } });
}

function requireProbeDir(probeDir: string | undefined, platform: PlatformId): string {
  if (probeDir === undefined) throw invalidProbeDir('missing');
  const problem = configDirProblem(probeDir, platform);
  if (problem !== undefined) throw invalidProbeDir(problem);
  return probeDir;
}

/** Exact account string (ADR-0009): never re-spelled, never '' and never "~/.claude" for the default. */
function configDirValue(account: ConfigDirRef, options: AccountEnvironmentOptions): string | null {
  if (options.purpose === 'probe') return requireProbeDir(options.probeDir, options.platform);
  if (account.kind === 'default') return null;
  const problem = configDirProblem(account.path, options.platform);
  if (problem !== undefined) throw new AwmError('AWM-CFG-002', { details: { reason: problem } });
  return account.path;
}

function buildOverlay(
  account: ConfigDirRef,
  options: AccountEnvironmentOptions,
): Record<string, string | null> {
  const overlay: Record<string, string | null> = {};
  for (const name of NESTED_SESSION_MARKERS) overlay[name] = null;
  if (options.purpose === 'login') {
    for (const name of LOGIN_ONLY_REMOVALS) overlay[name] = null;
  }
  // Never set, never forwarded: it would decouple the credential slot from the account folder (§12.3).
  overlay[SECURE_STORAGE_VARIABLE] = null;
  overlay[CONFIG_DIR_VARIABLE] = configDirValue(account, options);
  if (options.skipIdeAutoInstall === true) overlay[SKIP_IDE_AUTO_INSTALL_VARIABLE] = '1';
  return overlay;
}

/** Reads a variable by name; names are case-insensitive on Windows. Only string values count. */
function environmentLookup(
  env: HostEnvironment,
  platform: PlatformId,
): (name: string) => string | undefined {
  if (platform !== 'win32') {
    return (name) => {
      const value = Object.hasOwn(env, name) ? env[name] : undefined;
      return typeof value === 'string' ? value : undefined;
    };
  }
  const byUpperName = new Map<string, string>();
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase();
    if (typeof value === 'string' && !byUpperName.has(upper)) byUpperName.set(upper, value);
  }
  return (name) => byUpperName.get(name.toUpperCase());
}

/** Risky variables of the host environment, by name (the value is only used to classify CLAUDE_CONFIG_DIR). */
export function detectEnvironmentFindings(
  env: HostEnvironment,
  platform: PlatformId,
): readonly EnvironmentFinding[] {
  const lookup = environmentLookup(env, platform);
  const findings: EnvironmentFinding[] = [];
  for (const rule of FINDING_RULES) {
    const value = lookup(rule.variable);
    if (value !== undefined) {
      findings.push(
        Object.freeze({ variable: rule.variable, kind: rule.classify(value, platform) }),
      );
    }
  }
  return Object.freeze(findings);
}

/**
 * Environment for a Claude Code process of `account`:
 *  - CLAUDE_CONFIG_DIR = the exact custom path, removed (null) for the default account, or the probe
 *    folder for 'probe' (the account is then ignored);
 *  - nested-session markers and CLAUDE_SECURESTORAGE_CONFIG_DIR always removed; OAuth refresh variables
 *    also removed for 'login';
 *  - CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1 when requested.
 * Throws AWM-CFG-002 for an unusable custom path and AWM-VAL-001 for a missing/invalid probe folder.
 */
export function buildAccountEnvironment(
  account: ConfigDirRef,
  hostEnv: HostEnvironment,
  options: AccountEnvironmentOptions,
): AccountEnvironment {
  return Object.freeze({
    overlay: Object.freeze(buildOverlay(account, options)),
    findings: detectEnvironmentFindings(hostEnv, options.platform),
  });
}

/** ProcessSpec overlays delete with `undefined`; terminal overlays delete with `null`. */
export function toProcessEnv(
  overlay: Readonly<Record<string, string | null>>,
): Readonly<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(overlay)) env[name] = value ?? undefined;
  return Object.freeze(env);
}
