/**
 * Live view of the official panel's account source for both switching services. Settings, the official
 * extension, the environment and the profile marker are read on every call; the managed accounts and
 * the canonical keys of their folders are cached by reload(), so read() stays synchronous.
 */
import { CONFIG_DIR_VARIABLE } from '../../adapters/claude/cli/environment';
import type { PlatformAdapter } from '../../adapters/platforms/types';
import type {
  EnvironmentInfo,
  MementoPort,
  OfficialExtensionPort,
  SettingsPort,
} from '../../adapters/vscode/ports';
import { toAwmError } from '../../core/errors';
import type { Logger } from '../../core/logger';
import type { RegistryStore } from '../../infrastructure/storage/types';
import { ConfigDirKeys } from './config-dir-keys';
import {
  configDirEntryValue,
  entriesOf,
  environmentValue,
  parseEnvironmentEntries,
} from './environment-entries';
import {
  derivePanelState,
  PANEL_MARKER_KEY,
  PANEL_SETTING_KEY,
  parsePanelMarker,
  type PanelAccountCandidate,
  type PanelMarker,
} from './panel-state';
import type { PanelAccountState } from './types';

export interface PanelSourceDeps {
  readonly settingsPort: SettingsPort;
  readonly official: OfficialExtensionPort;
  readonly environment: EnvironmentInfo;
  readonly hostEnv: Readonly<Record<string, string | undefined>>;
  readonly platform: PlatformAdapter;
  readonly profileState: MementoPort;
  readonly registry: RegistryStore;
  readonly logger: Logger;
}

export class PanelSource {
  private accounts: readonly PanelAccountCandidate[] = [];
  private readonly keys: ConfigDirKeys;

  constructor(private readonly deps: PanelSourceDeps) {
    this.keys = new ConfigDirKeys(deps.platform, deps.logger);
  }

  /** User/Profile value of claudeCode.environmentVariables. */
  settingValue(): unknown {
    return this.deps.settingsPort.inspect<unknown>(PANEL_SETTING_KEY).globalValue;
  }

  marker(): PanelMarker | undefined {
    return parsePanelMarker(this.deps.profileState.get<unknown>(PANEL_MARKER_KEY));
  }

  /**
   * Re-reads the managed accounts and resolves the keys of their folders and of the values the panel
   * may use. Never throws: on a registry failure the previous accounts are kept.
   */
  async reload(): Promise<void> {
    try {
      const doc = await this.deps.registry.read();
      this.accounts = doc.accounts.map((account) => ({
        id: account.id,
        configDir: account.configDir,
      }));
    } catch (error) {
      this.deps.logger.warn('Accounts could not be read for the panel account', {
        code: toAwmError(error).code,
      });
    }
    const platform = this.deps.platform.info.id;
    const folders = this.accounts.flatMap((account) =>
      account.configDir.kind === 'custom' ? [account.configDir.path] : [],
    );
    const fromSetting = configDirEntryValue(
      entriesOf(parseEnvironmentEntries(this.settingValue())),
      platform,
    );
    const inherited = environmentValue(this.deps.hostEnv, CONFIG_DIR_VARIABLE, platform);
    await this.keys.resolve(
      [...folders, fromSetting, inherited].filter((value) => value !== undefined),
    );
  }

  read(): PanelAccountState {
    return derivePanelState({
      official: this.deps.official.detect(),
      environment: this.deps.environment,
      settingValue: this.settingValue(),
      hostEnv: this.deps.hostEnv,
      platform: this.deps.platform.info.id,
      accounts: this.accounts,
      keyOf: (path) => this.keys.keyOf(path),
      marker: this.marker(),
    });
  }
}
