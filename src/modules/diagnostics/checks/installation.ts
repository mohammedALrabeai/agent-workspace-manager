/**
 * Installation checks (ADR-0013; FR-CLI-01, FR-CLI-02): which Claude Code CLI binaries exist, which one
 * is used, whether its version is supported, whether a configured executable path works, and how far the
 * selected CLI is from the binary bundled with the official extension (different versions write different
 * records into the same account folder; SESSION_STORAGE_RESEARCH.md §6.5).
 *
 * The installation is re-discovered for the report (`--version` probes against the extension's own empty
 * probe folder only; ADR-0012). No account is touched.
 */
import {
  formatVersion,
  parseVersionNumbers,
  supportStatus,
  TESTED_RANGE,
  type VersionNumbers,
} from '../../../adapters/claude/cli';
import type { ClaudeExecutableCandidate, ClaudeInstallation } from '../../../adapters/claude/types';
import type { OfficialExtensionInfo } from '../../../adapters/vscode/ports';
import {
  asErrorCode,
  outcome,
  type CheckContext,
  type CheckDefinition,
  type CheckOutcome,
} from '../context';

const UNKNOWN_VERSION = 'unknown';

function versionText(version: VersionNumbers | undefined): string {
  return version === undefined ? UNKNOWN_VERSION : formatVersion(version);
}

function isUsable(candidate: ClaudeExecutableCandidate): boolean {
  return candidate.errorCode === undefined && candidate.version !== undefined;
}

const cliFound: CheckDefinition = {
  id: 'cli.found',
  category: 'installation',
  async run(context) {
    const installation = await context.installation();
    const selected = installation.selected;
    if (selected === undefined) {
      return [
        outcome(
          'error',
          { candidates: installation.candidates.length },
          { errorCode: 'AWM-CMP-001' },
        ),
      ];
    }
    return [outcome('ok', { source: selected.source, version: versionText(selected.version) })];
  },
};

const cliSelected: CheckDefinition = {
  id: 'cli.selected',
  category: 'installation',
  async run(context) {
    const installation = await context.installation();
    const selected = installation.selected;
    if (selected === undefined) return [];
    return [
      outcome('ok', {
        path: context.display(selected.path),
        source: selected.source,
        version: versionText(selected.version),
        selection: installation.selectionReason,
      }),
    ];
  },
};

const cliVersionSupport: CheckDefinition = {
  id: 'cli.version-support',
  category: 'installation',
  async run(context) {
    const version = (await context.installation()).selected?.version;
    if (version === undefined) return [];
    const status = supportStatus(version);
    const params = {
      version: formatVersion(version),
      status,
      minimum: TESTED_RANGE.min,
      maxTested: TESTED_RANGE.maxTested,
    };
    switch (status) {
      case 'supported':
        return [outcome('ok', params)];
      case 'untested-newer':
        return [outcome('info', params)];
      case 'too-old':
        return [outcome('error', params, { errorCode: 'AWM-CMP-002' })];
    }
  },
};

/** The user's `claude.executablePath` setting: when set but unusable, nothing is selected (ADR-0013). */
const cliSettingInvalid: CheckDefinition = {
  id: 'cli.setting-invalid',
  category: 'installation',
  async run(context) {
    const configured = context.deps.settings.current().claudeExecutablePath?.trim();
    if (configured === undefined || configured === '') return [];
    const params = { path: context.display(configured) };
    const candidate = (await context.installation()).candidates.find(
      (entry) => entry.source === 'setting',
    );
    if (candidate === undefined) {
      return [
        outcome(
          'error',
          { ...params, reason: 'not-discovered' },
          { errorCode: 'AWM-CMP-001', recovery: 'openSettings' },
        ),
      ];
    }
    if (!isUsable(candidate)) {
      const errorCode = asErrorCode(candidate.errorCode) ?? 'AWM-CMP-002';
      return [outcome('error', params, { errorCode, recovery: 'openSettings' })];
    }
    return [outcome('ok', { ...params, version: versionText(candidate.version) })];
  },
};

type Skew = 'none' | 'patch' | 'minor' | 'major';

function skewOf(a: VersionNumbers, b: VersionNumbers): Skew {
  if (a.major !== b.major) return 'major';
  if (a.minor !== b.minor) return 'minor';
  return a.patch === b.patch ? 'none' : 'patch';
}

interface BundledVersion {
  readonly version: VersionNumbers;
  /** 'probe': the bundled binary answered `--version`; 'extension': the extension's own version. */
  readonly source: 'probe' | 'extension';
}

/** Version of the official extension's bundled binary (it follows the extension's version). */
function bundledVersion(
  installation: ClaudeInstallation,
  official: OfficialExtensionInfo,
): BundledVersion | undefined {
  const probed = installation.candidates.find(
    (candidate) => candidate.source === 'official-extension' && isUsable(candidate),
  )?.version;
  if (probed !== undefined) return { version: probed, source: 'probe' };
  if (!official.installed || official.bundledBinaryPath === undefined) return undefined;
  const version =
    typeof official.version === 'string' ? parseVersionNumbers(official.version.trim()) : undefined;
  return version === undefined ? undefined : { version, source: 'extension' };
}

/**
 * Selected CLI versus the official extension's bundled binary. A different minor (or major) version is a
 * warning (ADR-0013); a patch difference is reported as information, because Claude Code ships patch
 * releases often and even those change what is written into the account folders.
 */
const cliVersionSkew: CheckDefinition = {
  id: 'cli.version-skew',
  category: 'installation',
  async run(context) {
    const installation = await context.installation();
    const selected = installation.selected?.version;
    if (selected === undefined) return [];
    const bundled = bundledVersion(installation, context.official());
    if (bundled === undefined) return [];
    const skew = skewOf(selected, bundled.version);
    const params = {
      selectedVersion: formatVersion(selected),
      bundledVersion: formatVersion(bundled.version),
      bundledSource: bundled.source,
      skew,
    };
    switch (skew) {
      case 'none':
        return [outcome('ok', params)];
      case 'patch':
        return [outcome('info', params)];
      case 'minor':
      case 'major':
        return [outcome('warning', params, { recovery: 'installClaude' })];
    }
  },
};

function describeCandidate(candidate: ClaudeExecutableCandidate, context: CheckContext): string {
  const facts: string[] = [candidate.source];
  if (candidate.version !== undefined) facts.push(formatVersion(candidate.version));
  if (candidate.errorCode !== undefined) facts.push(candidate.errorCode);
  return `${context.display(candidate.path)} (${facts.join(', ')})`;
}

/** Every candidate found, with its source, version or error (ADR-0013: diagnostics list all of them). */
const cliCandidates: CheckDefinition = {
  id: 'cli.candidates',
  category: 'installation',
  async run(context): Promise<readonly CheckOutcome[]> {
    const candidates = (await context.installation()).candidates;
    const usable = candidates.filter(isUsable).length;
    const failed = candidates.length - usable;
    const params = {
      count: candidates.length,
      usable,
      failed,
      candidates:
        candidates.length === 0
          ? undefined
          : candidates.map((candidate) => describeCandidate(candidate, context)).join('; '),
    };
    return [outcome(candidates.length === 0 || failed > 0 ? 'info' : 'ok', params)];
  },
};

export const INSTALLATION_CHECKS: readonly CheckDefinition[] = [
  cliFound,
  cliSelected,
  cliVersionSupport,
  cliSettingInvalid,
  cliVersionSkew,
  cliCandidates,
];
