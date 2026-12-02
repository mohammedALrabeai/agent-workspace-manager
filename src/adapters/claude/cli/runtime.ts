/**
 * ClaudeRuntime: the discovery result shared by every module. Discovery runs on the first request and on
 * explicit refreshes (settings changed, official extension updated, user request); every refresh fires
 * onDidChange with the new installation. Probes run against `<dataRoot>/probe`, an empty folder owned by
 * the extension (mode 0700), never against a real account (ADR-0012).
 */
import * as nodePath from 'node:path';
import { Emitter, type Disposable } from '../../../core/events';
import { NULL_LOGGER, type Logger } from '../../../core/logger';
import type { FileSystem } from '../../../infrastructure/fs';
import type { ExecutableFileSystem, ProcessRunner } from '../../../infrastructure/process';
import type { PlatformAdapter } from '../../platforms';
import type {
  ClaudeCapabilities,
  ClaudeInstallation,
  ClaudeRuntime,
  DiscoveryOptions,
} from '../types';
import { discoverClaude, type DiscoveryPlatform } from './discovery';
import type { HostEnvironment } from './environment';
import { capabilitiesFor } from './version';

export const PROBE_DIR_NAME = 'probe';
export const PROBE_DIR_MODE = 0o700;

export interface CachedClaudeRuntimeDeps {
  /** Current discovery inputs (setting + official extension binary), read at every discovery. */
  readonly discoveryOptions: () => DiscoveryOptions;
  readonly platform: DiscoveryPlatform & Pick<PlatformAdapter, 'dataRoot'>;
  readonly runner: ProcessRunner;
  readonly fileSystem: Pick<FileSystem, 'mkdirp'>;
  /** Environment probes inherit (default: process.env). */
  readonly hostEnv?: HostEnvironment;
  readonly logger?: Logger;
  readonly executableFileSystem?: ExecutableFileSystem;
}

export class CachedClaudeRuntime implements ClaudeRuntime, Disposable {
  private readonly emitter = new Emitter<ClaudeInstallation>();
  private cached: Promise<ClaudeInstallation> | undefined;
  readonly onDidChange = this.emitter.event;

  constructor(private readonly deps: CachedClaudeRuntimeDeps) {}

  /** `<dataRoot>/probe` with the platform's path rules. */
  probeDir(): string {
    const lib = this.deps.platform.info.id === 'win32' ? nodePath.win32 : nodePath.posix;
    return lib.join(this.deps.platform.dataRoot(), PROBE_DIR_NAME);
  }

  /** Cached discovery result; discovers on the first call (and again after a failed discovery). */
  current(): Promise<ClaudeInstallation> {
    return this.cached ?? this.startDiscovery();
  }

  /** Re-discovers and fires onDidChange, unless a newer refresh superseded this one. */
  async refresh(): Promise<ClaudeInstallation> {
    const discovery = this.startDiscovery();
    const installation = await discovery;
    if (this.cached === discovery) this.emitter.fire(installation);
    return installation;
  }

  async capabilities(): Promise<ClaudeCapabilities | undefined> {
    const version = (await this.current()).selected?.version;
    return version === undefined ? undefined : capabilitiesFor(version);
  }

  dispose(): void {
    this.emitter.dispose();
  }

  private startDiscovery(): Promise<ClaudeInstallation> {
    const discovery = this.discover();
    this.cached = discovery;
    // A failed discovery (e.g. the probe folder cannot be created) is retried by the next request.
    void discovery.catch(() => {
      if (this.cached === discovery) this.cached = undefined;
    });
    return discovery;
  }

  private async discover(): Promise<ClaudeInstallation> {
    // Snapshot the options synchronously: a refresh reflects the settings at the moment it was requested.
    const options = this.deps.discoveryOptions();
    const probeDir = this.probeDir();
    await this.deps.fileSystem.mkdirp(probeDir, PROBE_DIR_MODE);
    return discoverClaude(options, {
      platform: this.deps.platform,
      runner: this.deps.runner,
      probeDir,
      hostEnv: this.deps.hostEnv ?? process.env,
      logger: this.deps.logger ?? NULL_LOGGER,
      executableFileSystem: this.deps.executableFileSystem,
    });
  }
}
