/**
 * Read-only detection of the official Claude Code extension (ADR-0010, ADR-0013).
 *
 * Reads only `extensions.getExtension(OFFICIAL_EXTENSION_ID)`: `packageJSON.version` (a plain version
 * string, otherwise unknown), `isActive` and `extensionPath`. It never activates the extension, never
 * reads its `exports`, never calls into it and never writes to its folder.
 *
 * The bundled CLI is `<extensionPath>/resources/native-binary/claude` (`claude.exe` on Windows) and is
 * reported only when it is a regular file (links are not followed). The check is asynchronous and cached
 * per extension version and folder: detect() answers synchronously from the cache and starts the check
 * for a version it has not seen; the result is published through onDidChange. `refresh()` re-checks now.
 * onDidChange fires when installed / version / active / bundled binary change, evaluated whenever VS Code
 * reports extension changes (install, uninstall, enable, disable). VS Code has no event for another
 * extension's activation, so `active` is current in detect() but may change without an event.
 */
import * as nodePath from 'node:path';
import * as vscode from 'vscode';
import { toAwmError } from '../../core/errors';
import { Emitter, type Disposable } from '../../core/events';
import type { Logger } from '../../core/logger';
import type { FileSystem } from '../../infrastructure/fs/types';
import { isFullyQualifiedPath, type PlatformId } from '../platforms';
import {
  OFFICIAL_EXTENSION_ID,
  type OfficialExtensionInfo,
  type OfficialExtensionPort,
} from './ports';

/** Marketplace versions are SemVer; anything else (or longer) is reported as unknown. */
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

export interface OfficialExtensionPortDeps {
  /** Only `lstat` is used (the binary must be a regular file, not a link). */
  readonly fs: Pick<FileSystem, 'lstat'>;
  readonly platform: PlatformId;
  readonly logger?: Logger;
}

interface InstalledExtension {
  readonly version: string | undefined;
  readonly active: boolean;
  readonly extensionPath: string | undefined;
}

interface BinaryTarget {
  /** Version + folder: the cache key. */
  readonly key: string;
  readonly path: string;
}

interface BinaryCheck {
  readonly key: string;
  readonly path: string | undefined;
}

const NOT_INSTALLED: OfficialExtensionInfo = Object.freeze({
  installed: false,
  id: OFFICIAL_EXTENSION_ID,
  active: false,
});

/** `<extensionPath>/resources/native-binary/claude[.exe]` with the platform's separators. */
export function bundledBinaryPath(extensionPath: string, platform: PlatformId): string {
  const lib = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  const name = platform === 'win32' ? 'claude.exe' : 'claude';
  return lib.join(extensionPath, 'resources', 'native-binary', name);
}

function manifestVersion(manifest: unknown): string | undefined {
  if (typeof manifest !== 'object' || manifest === null || !('version' in manifest)) {
    return undefined;
  }
  const { version } = manifest;
  return typeof version === 'string' && VERSION_PATTERN.test(version) ? version : undefined;
}

function readExtension(): InstalledExtension | undefined {
  const extension = vscode.extensions.getExtension(OFFICIAL_EXTENSION_ID);
  if (extension === undefined) return undefined;
  const extensionPath: unknown = extension.extensionPath;
  return {
    version: manifestVersion(extension.packageJSON),
    active: extension.isActive === true,
    extensionPath: typeof extensionPath === 'string' ? extensionPath : undefined,
  };
}

function sameInfo(a: OfficialExtensionInfo, b: OfficialExtensionInfo): boolean {
  return (
    a.installed === b.installed &&
    a.version === b.version &&
    a.active === b.active &&
    a.bundledBinaryPath === b.bundledBinaryPath
  );
}

export class VscodeOfficialExtensionPort implements OfficialExtensionPort, Disposable {
  private readonly emitter = new Emitter<OfficialExtensionInfo>();
  readonly onDidChange = this.emitter.event;
  private readonly subscription: vscode.Disposable;
  private binary: BinaryCheck | undefined;
  private inFlight: { readonly key: string; readonly done: Promise<void> } | undefined;
  private last: OfficialExtensionInfo;
  private disposed = false;

  constructor(private readonly deps: OfficialExtensionPortDeps) {
    this.last = this.detect();
    this.subscription = vscode.extensions.onDidChange(() => this.publishIfChanged());
  }

  detect(): OfficialExtensionInfo {
    const extension = readExtension();
    if (extension === undefined) return NOT_INSTALLED;
    const target = this.binaryTarget(extension);
    const cached = target !== undefined && this.binary?.key === target.key;
    if (target !== undefined && !cached) void this.check(target);
    const bundledBinaryPath = cached ? this.binary?.path : undefined;
    return {
      installed: true,
      id: OFFICIAL_EXTENSION_ID,
      ...(extension.version === undefined ? {} : { version: extension.version }),
      active: extension.active,
      ...(bundledBinaryPath === undefined ? {} : { bundledBinaryPath }),
    };
  }

  /** Re-checks the bundled binary of the installed version now and publishes any change. */
  async refresh(): Promise<OfficialExtensionInfo> {
    const extension = readExtension();
    const target = extension === undefined ? undefined : this.binaryTarget(extension);
    if (target !== undefined) await this.check(target);
    this.publishIfChanged();
    return this.last;
  }

  dispose(): void {
    this.disposed = true;
    this.subscription.dispose();
    this.emitter.dispose();
  }

  private binaryTarget(extension: InstalledExtension): BinaryTarget | undefined {
    const folder = extension.extensionPath;
    if (folder === undefined || !isFullyQualifiedPath(this.deps.platform, folder)) return undefined;
    return {
      key: `${extension.version ?? ''}\u0000${folder}`,
      path: bundledBinaryPath(folder, this.deps.platform),
    };
  }

  /** Checks the binary of `target` (joining a running check of the same key); the latest key wins. */
  private check(target: BinaryTarget): Promise<void> {
    if (this.inFlight?.key === target.key) return this.inFlight.done;
    const done = this.regularFile(target.path).then((path) => {
      if (this.inFlight?.key !== target.key) return;
      this.inFlight = undefined;
      this.binary = { key: target.key, path };
      this.publishIfChanged();
    });
    this.inFlight = { key: target.key, done };
    return done;
  }

  private async regularFile(path: string): Promise<string | undefined> {
    try {
      const stat = await this.deps.fs.lstat(path);
      return stat?.type === 'file' ? path : undefined;
    } catch (error) {
      this.deps.logger?.debug('Bundled Claude Code binary could not be checked', {
        code: toAwmError(error).code,
      });
      return undefined;
    }
  }

  private publishIfChanged(): void {
    if (this.disposed) return;
    const info = this.detect();
    if (sameInfo(info, this.last)) return;
    this.last = info;
    this.emitter.fire(info);
  }
}
