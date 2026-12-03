/**
 * The ClaudeRuntime every module uses (ADR-0013, ADR-0015): the cached runtime of the CLI adapter, fed
 * with the discovery inputs of the moment and wrapped so that
 *  - the official extension's state is refreshed once before the first discovery: its bundled binary is
 *    checked asynchronously, and a discovery right after start-up would otherwise miss it;
 *  - a change of the inputs (`claude.executablePath`, `claude.useOfficialExtensionBinary`, the official
 *    extension's bundled binary or version) discovers the CLI again - but only once a discovery has
 *    happened. Until then the next request reads the current inputs anyway, so start-up never starts
 *    the CLI because of an event.
 */
import type {
  ClaudeCapabilities,
  ClaudeInstallation,
  ClaudeRuntime,
  DiscoveryOptions,
} from '../adapters/claude/types';
import type { OfficialExtensionInfo, OfficialExtensionPort } from '../adapters/vscode/ports';
import { toAwmError } from '../core/errors';
import { DisposableStore, type Disposable, type Event } from '../core/events';
import type { Logger } from '../core/logger';
import type { ExtensionSettings, ExtensionSettingsSnapshot } from '../modules/settings/types';

export type DiscoverySettings = Pick<
  ExtensionSettingsSnapshot,
  'claudeExecutablePath' | 'useOfficialExtensionBinary'
>;

/**
 * Discovery inputs: the machine-scoped executable setting, the official extension's bundled binary
 * (only while `claude.useOfficialExtensionBinary` allows it) and the environment used for PATH lookup.
 */
export function discoveryOptions(
  settings: DiscoverySettings,
  official: OfficialExtensionInfo,
  env: Readonly<Record<string, string | undefined>>,
): DiscoveryOptions {
  const officialBinary = settings.useOfficialExtensionBinary
    ? official.bundledBinaryPath
    : undefined;
  return {
    ...(settings.claudeExecutablePath === undefined
      ? {}
      : { configuredPath: settings.claudeExecutablePath }),
    ...(officialBinary === undefined ? {} : { officialExtensionBinary: officialBinary }),
    env,
  };
}

/** What a discovery depends on; the official version counts while its bundled binary is used. */
function inputsKey(options: DiscoveryOptions, official: OfficialExtensionInfo): string {
  const usesOfficialBinary = options.officialExtensionBinary !== undefined;
  return JSON.stringify([
    options.configuredPath ?? null,
    options.officialExtensionBinary ?? null,
    usesOfficialBinary ? (official.version ?? null) : null,
  ]);
}

export interface DiscoveryRuntimeDeps {
  /** The cached runtime; its discovery reads the same inputs as `inputs()`. */
  readonly runtime: ClaudeRuntime;
  readonly settings: Pick<ExtensionSettings, 'onDidChange'>;
  readonly official: OfficialExtensionPort;
  /** Current discovery inputs. */
  readonly inputs: () => DiscoveryOptions;
  readonly logger: Logger;
}

export class DiscoveryRuntime implements ClaudeRuntime, Disposable {
  readonly onDidChange: Event<ClaudeInstallation>;
  private readonly logger: Logger;
  private readonly subscriptions = new DisposableStore();
  private officialRefresh: Promise<void> | undefined;
  /** True once a discovery was requested after the official extension's state was refreshed. */
  private discovered = false;
  private key: string;
  private disposed = false;

  constructor(private readonly deps: DiscoveryRuntimeDeps) {
    this.logger = deps.logger.child('claude-runtime');
    this.onDidChange = deps.runtime.onDidChange;
    this.key = this.currentKey();
    this.subscriptions.add(deps.settings.onDidChange(() => this.inputsMayHaveChanged()));
    this.subscriptions.add(deps.official.onDidChange(() => this.inputsMayHaveChanged()));
  }

  async current(): Promise<ClaudeInstallation> {
    await this.beforeDiscovery();
    return this.deps.runtime.current();
  }

  async refresh(): Promise<ClaudeInstallation> {
    await this.beforeDiscovery();
    return this.deps.runtime.refresh();
  }

  async capabilities(): Promise<ClaudeCapabilities | undefined> {
    await this.beforeDiscovery();
    return this.deps.runtime.capabilities();
  }

  dispose(): void {
    this.disposed = true;
    this.subscriptions.dispose();
  }

  /**
   * Refreshes the official extension's state once. The flag is set afterwards: input changes reported
   * by that refresh are already part of the discovery that follows, so they never cause a second one.
   */
  private async beforeDiscovery(): Promise<void> {
    await (this.officialRefresh ??= this.refreshOfficialExtension());
    this.discovered = true;
  }

  private async refreshOfficialExtension(): Promise<void> {
    try {
      await this.deps.official.refresh();
    } catch (error) {
      this.logger.warn('The Claude Code extension could not be checked before discovery', {
        code: toAwmError(error).code,
      });
    }
  }

  private inputsMayHaveChanged(): void {
    if (this.disposed) return;
    const key = this.currentKey();
    if (key === this.key) return;
    this.key = key;
    if (!this.discovered) return;
    this.logger.info('Claude Code discovery inputs changed; discovering again');
    this.refresh().catch((error: unknown) => {
      this.logger.warn('Claude Code could not be discovered again', {
        code: toAwmError(error).code,
      });
    });
  }

  private currentKey(): string {
    return inputsKey(this.deps.inputs(), this.deps.official.detect());
  }
}
