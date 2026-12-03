/**
 * Environment checks (ACCOUNT_ISOLATION_SPECIFICATION R4/R5; COMPATIBILITY_LIMITATIONS.md §7.5, §7.16,
 * §7.17, §10.3, §10.7): is this window supported, and does anything in the environment override the
 * account folders the extension manages?
 *
 * Variables are reported by NAME only. Their values are read solely to classify them (e.g. "CLAUDE_CONFIG_DIR
 * is relative", "CLAUDE_SECURESTORAGE_CONFIG_DIR is empty") and never leave this file. Shell start-up files
 * are searched for the text CLAUDE_CONFIG_DIR; only the display path of a matching file is reported.
 */
import * as nodePath from 'node:path';

import {
  CONFIG_DIR_VARIABLE,
  configDirProblem,
  SECURE_STORAGE_VARIABLE,
  type HostEnvironment,
} from '../../../adapters/claude/cli';
import type { EnvironmentFinding } from '../../../adapters/claude/types';
import type { PlatformId } from '../../../adapters/platforms/types';
import { toAwmError } from '../../../core/errors';
import { evaluateEnvironment } from '../../compatibility';
import { outcome, type CheckContext, type CheckDefinition, type CheckOutcome } from '../context';

/** Shell start-up files are small; larger files are skipped (never read whole). */
export const SHELL_PROFILE_MAX_BYTES = 256 * 1024;

/** POSIX shell start-up files (also used by Git Bash on Windows), relative to the home folder. */
const SHELL_STARTUP_FILES: readonly (readonly string[])[] = [
  ['.zshenv'],
  ['.zprofile'],
  ['.zshrc'],
  ['.zlogin'],
  ['.bash_profile'],
  ['.bash_login'],
  ['.bashrc'],
  ['.profile'],
  ['.config', 'fish', 'config.fish'],
];

const POWERSHELL_PROFILE_NAMES: readonly string[] = [
  'Microsoft.PowerShell_profile.ps1',
  'Microsoft.VSCode_profile.ps1',
  'profile.ps1',
];

/** PowerShell profile folders: Documents may be redirected into OneDrive on Windows. */
const POWERSHELL_PROFILE_FOLDERS: Readonly<Record<PlatformId, readonly (readonly string[])[]>> = {
  win32: [
    ['Documents', 'PowerShell'],
    ['Documents', 'WindowsPowerShell'],
    ['OneDrive', 'Documents', 'PowerShell'],
    ['OneDrive', 'Documents', 'WindowsPowerShell'],
  ],
  darwin: [['.config', 'powershell']],
  linux: [['.config', 'powershell']],
};

/** Value of a variable; names are case-insensitive on Windows. Used for classification only. */
function variableValue(
  env: HostEnvironment,
  name: string,
  platform: PlatformId,
): string | undefined {
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    const matches = platform === 'win32' ? key.toUpperCase() === upper : key === name;
    if (matches && typeof value === 'string') return value;
  }
  return undefined;
}

function findingsOfKind(
  context: CheckContext,
  kinds: ReadonlySet<EnvironmentFinding['kind']>,
): readonly EnvironmentFinding[] {
  return context.environmentFindings().filter((finding) => kinds.has(finding.kind));
}

const envSupported: CheckDefinition = {
  id: 'env.supported',
  category: 'environment',
  run(context) {
    const support = evaluateEnvironment(context.deps.environment, context.descriptor());
    const params = {
      appName: support.appName,
      reason: support.reason,
      remoteName: support.remoteName,
    };
    if (support.supported) return [outcome(support.reason === undefined ? 'ok' : 'info', params)];
    // A virtual folder limits this workspace only; web and remote windows cannot run the CLI locally.
    const severity = support.reason === 'non-file-workspace' ? 'warning' : 'error';
    return [outcome(severity, params, { errorCode: 'AWM-CMP-005' })];
  },
};

const CONFIG_DIR_KINDS: ReadonlySet<EnvironmentFinding['kind']> = new Set([
  'inherited-config-dir',
  'invalid-config-dir',
]);

/** CLAUDE_CONFIG_DIR inherited by VS Code changes which login the default account uses (ADR-0009). */
const envInheritedConfigDir: CheckDefinition = {
  id: 'env.inherited-config-dir',
  category: 'environment',
  run(context) {
    const finding = findingsOfKind(context, CONFIG_DIR_KINDS)[0];
    if (finding === undefined) return [outcome('ok', { variable: CONFIG_DIR_VARIABLE })];
    if (finding.kind === 'inherited-config-dir') {
      return [
        outcome(
          'warning',
          { variable: finding.variable, valid: true },
          { errorCode: 'AWM-CFG-003' },
        ),
      ];
    }
    const value = variableValue(context.hostEnvironment(), CONFIG_DIR_VARIABLE, context.platformId);
    const problem = configDirProblem(value, context.platformId);
    return [
      outcome(
        'warning',
        { variable: finding.variable, valid: false, problem },
        {
          errorCode: 'AWM-CFG-002',
        },
      ),
    ];
  },
};

const CREDENTIAL_KINDS: ReadonlySet<EnvironmentFinding['kind']> = new Set([
  'credential-override',
  'provider-override',
]);

/** Credentials in the environment win over every folder's sign-in (R5): one result per variable. */
const envCredentialOverride: CheckDefinition = {
  id: 'env.credential-override',
  category: 'environment',
  run(context) {
    const found = findingsOfKind(context, CREDENTIAL_KINDS).map((finding) => ({
      variable: finding.variable,
      kind: finding.kind === 'credential-override' ? 'credential' : 'provider',
    }));
    if (found.length === 0) return [outcome('ok', { count: 0 })];
    return found.map((entry) => outcome('warning', entry, { errorCode: 'AWM-AUTH-007' }));
  },
};

const SECURE_STORAGE_KINDS: ReadonlySet<EnvironmentFinding['kind']> = new Set([
  'secure-storage-redirect',
]);

/** CLAUDE_SECURESTORAGE_CONFIG_DIR points every account at one credential slot (even when empty). */
const envSecureStorageRedirect: CheckDefinition = {
  id: 'env.secure-storage-redirect',
  category: 'environment',
  run(context) {
    const finding = findingsOfKind(context, SECURE_STORAGE_KINDS)[0];
    if (finding === undefined) return [outcome('ok', { variable: SECURE_STORAGE_VARIABLE })];
    const value = variableValue(context.hostEnvironment(), finding.variable, context.platformId);
    return [
      outcome(
        'warning',
        { variable: finding.variable, empty: value === undefined || value === '' },
        { errorCode: 'AWM-AUTH-007' },
      ),
    ];
  },
};

/** Builds a check that reports one adapter finding kind by name. */
function variableCheck(
  id: string,
  variable: string,
  kind: EnvironmentFinding['kind'],
  severity: 'info' | 'warning',
): CheckDefinition {
  const kinds: ReadonlySet<EnvironmentFinding['kind']> = new Set([kind]);
  return {
    id,
    category: 'environment',
    run(context) {
      const finding = findingsOfKind(context, kinds)[0];
      return finding === undefined
        ? [outcome('ok', { variable })]
        : [outcome(severity, { variable: finding.variable })];
    },
  };
}

/** CLAUDE_CODE_PROJECT_DIR_NAME stores every session in one fixed project folder. */
const envProjectDirOverride = variableCheck(
  'env.project-dir-override',
  'CLAUDE_CODE_PROJECT_DIR_NAME',
  'project-dir-override',
  'warning',
);

/** CLAUDE_CODE_SUBPROCESS_ENV_SCRUB removes CLAUDE_CONFIG_DIR from hooks and scripts (§7.17). */
const envSubprocessScrub = variableCheck(
  'env.subprocess-scrub',
  'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
  'env-scrub',
  'info',
);

/** Start-up files of the user's shells (POSIX shells everywhere, PowerShell per platform). */
export function shellProfilePaths(home: string, platform: PlatformId): string[] {
  const lib = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  const files = SHELL_STARTUP_FILES.map((parts) => lib.join(home, ...parts));
  for (const folder of POWERSHELL_PROFILE_FOLDERS[platform]) {
    for (const name of POWERSHELL_PROFILE_NAMES) files.push(lib.join(home, ...folder, name));
  }
  return files;
}

/** True when a line that is not a whole-line comment mentions CLAUDE_CONFIG_DIR (any case). */
export function mentionsConfigDir(text: string): boolean {
  return text
    .split(/\r\n|\r|\n/)
    .some((line) => !line.trimStart().startsWith('#') && /CLAUDE_CONFIG_DIR/i.test(line));
}

type ProfileScan = 'match' | 'clean' | 'missing' | 'skipped';

async function scanProfile(context: CheckContext, file: string): Promise<ProfileScan> {
  let text: string;
  try {
    text = await context.deps.fs.readText(file, { maxBytes: SHELL_PROFILE_MAX_BYTES });
  } catch (error) {
    // Missing files are normal; unreadable or oversized ones are skipped (counted, never quoted).
    return toAwmError(error).code === 'AWM-FS-001' ? 'missing' : 'skipped';
  }
  return mentionsConfigDir(text) ? 'match' : 'clean';
}

/** A shell that exports CLAUDE_CONFIG_DIR overrides the window's terminal account (§7.16, #113452). */
const shellExportsConfigDir: CheckDefinition = {
  id: 'shell.exports-config-dir',
  category: 'environment',
  async run(context): Promise<readonly CheckOutcome[]> {
    const files = shellProfilePaths(context.deps.platform.paths.homeDir(), context.platformId);
    const scans = await Promise.all(files.map((file) => scanProfile(context, file)));
    const matches = files.filter((_, index) => scans[index] === 'match');
    if (matches.length > 0) {
      return matches.map((file) =>
        outcome('warning', { file: context.display(file) }, { errorCode: 'AWM-CFG-003' }),
      );
    }
    return [
      outcome('ok', {
        scanned: scans.filter((scan) => scan === 'clean').length,
        skipped: scans.filter((scan) => scan === 'skipped').length,
      }),
    ];
  },
};

export const ENVIRONMENT_CHECKS: readonly CheckDefinition[] = [
  envSupported,
  envInheritedConfigDir,
  envCredentialOverride,
  envSecureStorageRedirect,
  envProjectDirOverride,
  envSubprocessScrub,
  shellExportsConfigDir,
];
