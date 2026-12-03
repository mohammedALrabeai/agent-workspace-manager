/**
 * Account of the official Claude Code panel, changed only on an explicit, confirmed request (ADR-0010,
 * FR-SW-05/06/07, FR-BAK-05). The panel reads `claudeCode.environmentVariables`, a machine-scoped setting:
 * a change applies to EVERY window of the current VS Code profile, and is shown as "applied", never as
 * verified (ADR-0007).
 *
 * apply(accountId):
 *   trust -> preflight (official extension >= 2.1.284, local desktop window) -> the setting must be unset or
 *   a well-formed list (anything else is never overwritten: AWM-CFG-008) -> baseline backup the first
 *   time in this profile -> settings transaction: per-apply backup -> marker -> write the list with ONLY
 *   the CLAUDE_CONFIG_DIR entry replaced (removed for the default account; the exact folder string for a
 *   custom account) -> read back -> rollback on failure.
 * restorePrevious(): writes back the value recorded before this extension's last change (the marker), or
 *   the baseline when there is no marker, with the same transaction rules; then clears the marker. When
 *   the setting still holds exactly what this extension wrote, the previous value is restored verbatim;
 *   otherwise only the CLAUDE_CONFIG_DIR entries are restored, so later edits of other entries survive.
 *
 * The marker is written before the setting (and reverted on rollback), so every observer that reacts to
 * the settings change already sees whether the new value came from this extension.
 */
import { configDirProblem } from '../../adapters/claude/cli/environment';
import type { PlatformAdapter } from '../../adapters/platforms/types';
import type {
  EnvironmentInfo,
  MementoPort,
  OfficialExtensionPort,
  SettingsPort,
} from '../../adapters/vscode/ports';
import { AwmError, toAwmError } from '../../core/errors';
import { DisposableStore, type Disposable } from '../../core/events';
import type { Logger } from '../../core/logger';
import type { AccountRecord } from '../../domain/account';
import type { PresenceStore, RegistryStore } from '../../infrastructure/storage/types';
import { isUuid, type Clock } from '../../shared/clock';
import type { AccountService } from '../accounts/types';
import type { BackupService } from '../backup/types';
import type { TrustGuard } from '../security/trust-guard';
import {
  configDirEntryValue,
  entriesOf,
  isConfigDirName,
  parseEnvironmentEntries,
  replaceConfigDirEntries,
  withConfigDir,
  type EnvironmentEntry,
} from './environment-entries';
import { PanelSource } from './panel-source';
import {
  isPanelSwitchVersion,
  isSupportedEnvironment,
  PANEL_BASELINE_KEY,
  PANEL_MARKER_KEY,
  PANEL_SETTING_KEY,
  PANEL_SWITCH_MINIMUM_VERSION,
  panelMarker,
  type PanelMarker,
} from './panel-state';
import {
  jsonEqual,
  settingsSnapshotEntry,
  SettingsTransaction,
  type CapturedSetting,
} from './settings-transaction';
import type { PanelAccountService, PanelAccountState, PanelPreflight } from './types';

export interface PanelAccountServiceDeps {
  readonly accounts: AccountService;
  readonly registry: RegistryStore;
  readonly settingsPort: SettingsPort;
  readonly official: OfficialExtensionPort;
  readonly environment: EnvironmentInfo;
  readonly backup: BackupService;
  /** ExtensionContext.globalState of the current VS Code profile (never synced). */
  readonly profileState: MementoPort;
  readonly trust: TrustGuard;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly platform: PlatformAdapter;
  /** Environment the extension host inherited: an inherited CLAUDE_CONFIG_DIR is a panel source. */
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  /** Other live windows, counted by preflight() (they may share this profile). */
  readonly presence: PresenceStore;
}

export const PANEL_OPERATIONS = Object.freeze({
  baseline: 'settings.baseline',
  apply: 'settings.apply',
  restore: 'settings.restore',
} as const);

/** The value to restore and whether it may replace the whole setting. */
interface RestoreTarget {
  readonly entries: readonly EnvironmentEntry[] | undefined;
  /** Marker of the last write; the previous value is restored verbatim while the setting is unchanged. */
  readonly marker: PanelMarker | undefined;
}

function requireEntries(captured: CapturedSetting): readonly EnvironmentEntry[] {
  const parsed = parseEnvironmentEntries(captured.value);
  if (parsed.kind === 'malformed') {
    throw new AwmError('AWM-CFG-008', {
      details: { reason: 'malformed-setting', setting: PANEL_SETTING_KEY },
    });
  }
  return entriesOf(parsed);
}

function requirePreflight(preflight: PanelPreflight): void {
  if (!preflight.environmentSupported) {
    throw new AwmError('AWM-CMP-005', { details: { feature: 'panel-account' } });
  }
  if (!preflight.officialExtensionInstalled) {
    throw new AwmError('AWM-CMP-003', { details: { feature: 'panel-account' } });
  }
  if (!preflight.versionSupported) {
    throw new AwmError('AWM-CMP-004', {
      details: {
        version: preflight.officialExtensionVersion,
        minimum: PANEL_SWITCH_MINIMUM_VERSION,
      },
    });
  }
}

export class SettingsPanelAccountService implements PanelAccountService, Disposable {
  private readonly logger: Logger;
  private readonly source: PanelSource;
  private readonly transaction: SettingsTransaction;
  private readonly subscriptions = new DisposableStore();
  /** Panel changes of this window run one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: PanelAccountServiceDeps) {
    this.logger = deps.logger.child('panel-account');
    this.source = new PanelSource({ ...deps, logger: this.logger });
    this.transaction = new SettingsTransaction({
      settingsPort: deps.settingsPort,
      backup: deps.backup,
      logger: this.logger,
    });
    // Account matching follows registry changes of this and other windows (reload never throws).
    this.subscriptions.add(deps.registry.onDidChange(() => void this.source.reload()));
    void this.source.reload();
  }

  state(): PanelAccountState {
    return this.source.read();
  }

  /** Reloads the managed accounts used to name the panel's account, then returns the state. */
  async refresh(): Promise<PanelAccountState> {
    await this.source.reload();
    return this.state();
  }

  async preflight(): Promise<PanelPreflight> {
    await this.source.reload();
    const info = this.deps.official.detect();
    const platform = this.deps.platform.info.id;
    const currentValue = configDirEntryValue(
      entriesOf(parseEnvironmentEntries(this.source.settingValue())),
      platform,
    );
    return {
      officialExtensionInstalled: info.installed,
      ...(info.version === undefined ? {} : { officialExtensionVersion: info.version }),
      versionSupported: info.installed && isPanelSwitchVersion(info.version),
      environmentSupported: isSupportedEnvironment(this.deps.environment),
      otherWindowsKnown: await this.countOtherWindows(),
      ...(currentValue === undefined ? {} : { currentValue }),
    };
  }

  async apply(
    accountId: string,
  ): Promise<{ readonly backupId: string; readonly reloadRecommended: boolean }> {
    this.deps.trust.assert('apply-panel-account');
    return this.exclusive(() => this.applyNow(accountId));
  }

  async restorePrevious(): Promise<void> {
    this.deps.trust.assert('apply-panel-account');
    return this.exclusive(() => this.restoreNow());
  }

  /**
   * Backups this service may still need (baseline and the last apply). Pass them to
   * BackupService.applyRetention as protectedBackupIds, otherwise "restore" can lose its source.
   */
  protectedBackupIds(): readonly string[] {
    const ids = [this.baselineId(), this.source.marker()?.backupId];
    return [...new Set(ids.filter((id) => id !== undefined))];
  }

  dispose(): void {
    this.subscriptions.dispose();
  }

  // ----------------------------------------------------------------------------------------------
  // apply
  // ----------------------------------------------------------------------------------------------

  private async applyNow(
    accountId: string,
  ): Promise<{ readonly backupId: string; readonly reloadRecommended: boolean }> {
    requirePreflight(await this.preflight());
    const account = await this.deps.accounts.get(accountId);
    const configDir = this.panelValueOf(account.record, account.directoryExists);
    const current = this.transaction.captureOne(PANEL_SETTING_KEY);
    const entries = requireEntries(current);
    const platform = this.deps.platform.info.id;
    const next = withConfigDir(entries, configDir, current.value, platform);
    await this.ensureBaseline(current);
    const markerBefore = this.deps.profileState.get<unknown>(PANEL_MARKER_KEY);
    const at = this.deps.clock.now().toISOString();
    const previous = current.value === undefined ? undefined : entries;
    const result = await this.transaction.commit({
      operation: PANEL_OPERATIONS.apply,
      description: `Claude Code panel account set to '${account.record.label}'`,
      writes: [{ captured: current, value: next }],
      beforeWrite: (backupId) =>
        this.writeProfileState(PANEL_MARKER_KEY, panelMarker(next, previous, backupId, at)),
      afterRollback: () => this.writeProfileState(PANEL_MARKER_KEY, markerBefore),
    });
    const changed = result.changed.length > 0;
    this.logger.info('Panel account applied to the profile settings', {
      backupId: result.backupId,
      account: account.record.configDir.kind,
      changed,
    });
    return { backupId: result.backupId, reloadRecommended: changed };
  }

  /**
   * Exact folder string for a custom account (ADR-0009), undefined for the default account (its entry is
   * removed, never written as a value). A missing folder is refused: the panel's CLI would create it.
   */
  private panelValueOf(record: AccountRecord, directoryExists: boolean): string | undefined {
    if (record.configDir.kind === 'default') return undefined;
    const problem = configDirProblem(record.configDir.path, this.deps.platform.info.id);
    if (problem !== undefined) {
      throw new AwmError('AWM-CFG-002', { details: { reason: problem } });
    }
    if (!directoryExists) {
      throw new AwmError('AWM-CFG-001', { details: { reason: 'folder-missing' } });
    }
    return record.configDir.path;
  }

  /** The first change in this profile records the original value as the baseline backup. */
  private async ensureBaseline(current: CapturedSetting): Promise<void> {
    if (this.baselineId() !== undefined) return;
    const manifest = await this.deps.backup.create({
      kind: 'automatic',
      operation: PANEL_OPERATIONS.baseline,
      description:
        'Original Claude Code panel settings, before the first change by Agent Workspace Manager',
      paths: [],
      settings: [settingsSnapshotEntry(current)],
    });
    await this.writeProfileState(PANEL_BASELINE_KEY, manifest.id);
    this.logger.info('Baseline of the panel settings recorded', { backupId: manifest.id });
  }

  /** Profile state (VS Code Memento) failures surface as AWM-CFG-008. */
  private async writeProfileState(key: string, value: unknown): Promise<void> {
    try {
      await this.deps.profileState.update(key, value);
    } catch (error) {
      throw new AwmError('AWM-CFG-008', {
        cause: error,
        details: { reason: 'profile-state-unwritable', key },
      });
    }
  }

  private baselineId(): string | undefined {
    const id = this.deps.profileState.get<unknown>(PANEL_BASELINE_KEY);
    return typeof id === 'string' && isUuid(id) ? id : undefined;
  }

  // ----------------------------------------------------------------------------------------------
  // restore
  // ----------------------------------------------------------------------------------------------

  private async restoreNow(): Promise<void> {
    if (!isSupportedEnvironment(this.deps.environment)) {
      throw new AwmError('AWM-CMP-005', { details: { feature: 'panel-account' } });
    }
    const markerRaw = this.deps.profileState.get<unknown>(PANEL_MARKER_KEY);
    const target = await this.restoreTarget();
    const current = this.transaction.captureOne(PANEL_SETTING_KEY);
    const entries = requireEntries(current);
    const platform = this.deps.platform.info.id;
    const untouched =
      target.marker !== undefined && jsonEqual(current.value, target.marker.applied);
    const next = untouched
      ? target.entries
      : replaceConfigDirEntries(
          entries,
          (target.entries ?? []).filter((entry) => isConfigDirName(entry.name, platform)),
          current.value,
          platform,
        );
    const result = await this.transaction.commit({
      operation: PANEL_OPERATIONS.restore,
      description: 'Claude Code panel settings before restoring the previous panel account',
      writes: [{ captured: current, value: next }],
      beforeWrite: () => this.writeProfileState(PANEL_MARKER_KEY, undefined),
      afterRollback: () => this.writeProfileState(PANEL_MARKER_KEY, markerRaw),
    });
    if (this.deps.profileState.get<unknown>(PANEL_MARKER_KEY) !== undefined) {
      await this.writeProfileState(PANEL_MARKER_KEY, undefined);
    }
    this.logger.info('Previous panel settings restored', {
      backupId: result.backupId,
      from: target.marker === undefined ? 'baseline' : 'marker',
      verbatim: untouched,
      changed: result.changed.length > 0,
    });
  }

  private async restoreTarget(): Promise<RestoreTarget> {
    const marker = this.source.marker();
    if (marker !== undefined) return { entries: marker.previous, marker };
    return { entries: await this.baselineEntries(), marker: undefined };
  }

  /** The panel setting recorded in the baseline backup (validated: backups are files on disk). */
  private async baselineEntries(): Promise<readonly EnvironmentEntry[] | undefined> {
    const backupId = this.baselineId();
    if (backupId === undefined) {
      throw new AwmError('AWM-BAK-003', { details: { reason: 'no-previous-panel-value' } });
    }
    const manifest = await this.deps.backup.get(backupId);
    const entry = manifest.settings.find(
      (setting) =>
        setting.scope === 'global' && `${setting.section}.${setting.key}` === PANEL_SETTING_KEY,
    );
    if (entry === undefined) {
      throw new AwmError('AWM-BAK-002', {
        details: { reason: 'settings-entry-missing', backupId },
      });
    }
    const parsed = parseEnvironmentEntries(entry.value);
    if (parsed.kind === 'malformed') {
      throw new AwmError('AWM-BAK-002', {
        details: { reason: 'settings-entry-invalid', backupId },
      });
    }
    return parsed.kind === 'unset' ? undefined : parsed.entries;
  }

  // ----------------------------------------------------------------------------------------------
  // helpers
  // ----------------------------------------------------------------------------------------------

  private async countOtherWindows(): Promise<number> {
    try {
      return (await this.deps.presence.others()).length;
    } catch (error) {
      this.logger.warn('Other windows could not be listed', { code: toAwmError(error).code });
      return 0;
    }
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
