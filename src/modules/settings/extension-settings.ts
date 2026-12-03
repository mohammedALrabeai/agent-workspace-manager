import type { SettingsPort } from '../../adapters/vscode/ports';
import { Emitter, type Disposable } from '../../core/events';
import { PREFIX, SETTINGS } from '../../shared/ids';
import type { ExtensionSettings, ExtensionSettingsSnapshot } from './types';

const DEFAULTS: ExtensionSettingsSnapshot = {
  useOfficialExtensionBinary: true,
  verifyOnWindowOpen: false,
  verificationMaxAgeMinutes: 1440,
  applyToNewTerminals: true,
  skipIdeAutoInstall: false,
  showPreviews: true,
  maxSessionsPerAccount: 300,
  enableGlobalSharing: false,
  maxAutomaticBackups: 20,
  backupMaxAgeDays: 30,
  statusBarEnabled: true,
  showIdentityInTooltip: false,
  redactReports: true,
};

type SettingKey = (typeof SETTINGS)[keyof typeof SETTINGS];

/**
 * Typed reader of this extension's settings. Only the User/Profile (global) layer is read: every
 * setting is machine/application scoped, and ignoring workspace values is defence in depth against
 * repositories that try to redirect executables or enable sharing.
 */
export class ConfigurationExtensionSettings implements ExtensionSettings, Disposable {
  private snapshot: ExtensionSettingsSnapshot;
  private readonly emitter = new Emitter<ExtensionSettingsSnapshot>();
  private readonly subscription: Disposable;
  readonly onDidChange = this.emitter.event;

  constructor(private readonly settings: SettingsPort) {
    this.snapshot = this.read();
    this.subscription = settings.onDidChange((e) => {
      if (e.affects(PREFIX)) {
        this.snapshot = this.read();
        this.emitter.fire(this.snapshot);
      }
    });
  }

  current(): ExtensionSettingsSnapshot {
    return this.snapshot;
  }

  dispose(): void {
    this.subscription.dispose();
    this.emitter.dispose();
  }

  private global(key: SettingKey): unknown {
    return this.settings.inspect<unknown>(`${PREFIX}.${key}`).globalValue;
  }

  private bool(key: SettingKey, fallback: boolean): boolean {
    const v = this.global(key);
    return typeof v === 'boolean' ? v : fallback;
  }

  private int(key: SettingKey, fallback: number, min: number, max: number): number {
    const v = this.global(key);
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
    return Math.min(max, Math.max(min, Math.round(v)));
  }

  private optionalString(key: SettingKey): string | undefined {
    const v = this.global(key);
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
  }

  private read(): ExtensionSettingsSnapshot {
    const executable = this.optionalString(SETTINGS.claudeExecutablePath);
    const accountsRoot = this.optionalString(SETTINGS.accountsRoot);
    return {
      ...(executable ? { claudeExecutablePath: executable } : {}),
      ...(accountsRoot ? { accountsRoot } : {}),
      useOfficialExtensionBinary: this.bool(
        SETTINGS.claudeUseOfficialExtensionBinary,
        DEFAULTS.useOfficialExtensionBinary,
      ),
      verifyOnWindowOpen: this.bool(
        SETTINGS.verificationVerifyOnWindowOpen,
        DEFAULTS.verifyOnWindowOpen,
      ),
      verificationMaxAgeMinutes: this.int(
        SETTINGS.verificationMaxAgeMinutes,
        DEFAULTS.verificationMaxAgeMinutes,
        5,
        43_200,
      ),
      applyToNewTerminals: this.bool(
        SETTINGS.terminalApplyToNewTerminals,
        DEFAULTS.applyToNewTerminals,
      ),
      skipIdeAutoInstall: this.bool(
        SETTINGS.terminalSkipIdeAutoInstall,
        DEFAULTS.skipIdeAutoInstall,
      ),
      showPreviews: this.bool(SETTINGS.sessionsShowPreviews, DEFAULTS.showPreviews),
      maxSessionsPerAccount: this.int(
        SETTINGS.sessionsMaxPerAccount,
        DEFAULTS.maxSessionsPerAccount,
        20,
        5000,
      ),
      enableGlobalSharing: this.bool(
        SETTINGS.historyEnableGlobalSharing,
        DEFAULTS.enableGlobalSharing,
      ),
      maxAutomaticBackups: this.int(
        SETTINGS.backupMaxAutomaticBackups,
        DEFAULTS.maxAutomaticBackups,
        1,
        500,
      ),
      backupMaxAgeDays: this.int(SETTINGS.backupMaxAgeDays, DEFAULTS.backupMaxAgeDays, 0, 3650),
      statusBarEnabled: this.bool(SETTINGS.statusBarEnabled, DEFAULTS.statusBarEnabled),
      showIdentityInTooltip: this.bool(
        SETTINGS.statusBarShowIdentityInTooltip,
        DEFAULTS.showIdentityInTooltip,
      ),
      redactReports: this.bool(SETTINGS.diagnosticsRedactReports, DEFAULTS.redactReports),
    };
  }
}

export { DEFAULTS as SETTINGS_DEFAULTS };
