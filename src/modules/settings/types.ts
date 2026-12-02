import type { Event } from '../../core/events';

/**
 * Typed view of this extension's own settings. Security-relevant values are read from the User/Profile
 * (global) layer only — workspace values are ignored even if present (defence in depth).
 */
export interface ExtensionSettingsSnapshot {
  readonly claudeExecutablePath?: string;
  readonly useOfficialExtensionBinary: boolean;
  readonly accountsRoot?: string;
  readonly verifyOnWindowOpen: boolean;
  readonly verificationMaxAgeMinutes: number;
  readonly applyToNewTerminals: boolean;
  readonly skipIdeAutoInstall: boolean;
  readonly showPreviews: boolean;
  readonly maxSessionsPerAccount: number;
  readonly enableGlobalSharing: boolean;
  readonly maxAutomaticBackups: number;
  readonly backupMaxAgeDays: number;
  readonly statusBarEnabled: boolean;
  readonly showIdentityInTooltip: boolean;
  readonly redactReports: boolean;
}

export interface ExtensionSettings {
  current(): ExtensionSettingsSnapshot;
  readonly onDidChange: Event<ExtensionSettingsSnapshot>;
}
