/**
 * Version gates of the official Claude Code extension (ADR-0010; COMPATIBILITY_LIMITATIONS.md §8 V15;
 * COMPATIBILITY_MATRIX.md "Claude Code versions"). The extension is only detected, never modified.
 *
 *  - The "panel account" switch writes CLAUDE_CONFIG_DIR into `claudeCode.environmentVariables`; the
 *    extension honours an absolute value there from 2.1.284 on, so the switch is offered only from it.
 *  - Versions newer than the last one this release was checked against are allowed but flagged. The
 *    extension bundles the CLI of its own version, so the CLI's tested upper bound applies to both.
 */
import {
  formatVersion,
  isAtLeast,
  parseVersionNumbers,
  supportStatus,
  TESTED_RANGE,
} from '../../adapters/claude/cli';
import type { OfficialExtensionInfo } from '../../adapters/vscode/ports';

/** Official extension version from which an absolute CLAUDE_CONFIG_DIR entry is honoured. */
export const OFFICIAL_PANEL_SWITCH_MINIMUM = '2.1.284';

/** Newest official extension version this release was checked against. */
export const OFFICIAL_EXTENSION_MAX_TESTED = TESTED_RANGE.maxTested;

export type OfficialExtensionVersionStatus =
  | 'not-installed'
  /** Installed, but the version is missing or not "X.Y.Z". */
  | 'unknown'
  /** Older than OFFICIAL_PANEL_SWITCH_MINIMUM: the panel account cannot be switched safely. */
  | 'too-old'
  | 'supported'
  /** Newer than OFFICIAL_EXTENSION_MAX_TESTED: allowed, flagged as untested. */
  | 'untested-newer';

export interface OfficialExtensionSupport {
  readonly installed: boolean;
  /** Normalized "X.Y.Z" when installed with a parseable version. */
  readonly version?: string;
  readonly versionStatus: OfficialExtensionVersionStatus;
  /** True only for an installed extension whose version is known and >= OFFICIAL_PANEL_SWITCH_MINIMUM. */
  readonly panelSwitchSupported: boolean;
}

/** Evaluates what the detected `anthropic.claude-code` extension can be used for. */
export function evaluateOfficialExtension(info: OfficialExtensionInfo): OfficialExtensionSupport {
  if (!info.installed) {
    return { installed: false, versionStatus: 'not-installed', panelSwitchSupported: false };
  }
  const parsed =
    typeof info.version === 'string' ? parseVersionNumbers(info.version.trim()) : undefined;
  if (parsed === undefined) {
    return { installed: true, versionStatus: 'unknown', panelSwitchSupported: false };
  }
  const version = formatVersion(parsed);
  if (!isAtLeast(parsed, OFFICIAL_PANEL_SWITCH_MINIMUM)) {
    return { installed: true, version, versionStatus: 'too-old', panelSwitchSupported: false };
  }
  const newer = supportStatus(parsed) === 'untested-newer';
  return {
    installed: true,
    version,
    versionStatus: newer ? 'untested-newer' : 'supported',
    panelSwitchSupported: true,
  };
}
