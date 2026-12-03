import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bundledBinaryPath,
  VscodeOfficialExtensionPort,
  type OfficialExtensionPortDeps,
} from '../../../../src/adapters/vscode/official-extension-port';
import {
  OFFICIAL_EXTENSION_ID,
  type OfficialExtensionInfo,
} from '../../../../src/adapters/vscode/ports';
import { AwmError } from '../../../../src/core/errors';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import type { FileStat } from '../../../../src/infrastructure/fs/types';
import { fake } from '../../../support/vscode-fake';
import { deferred, settle } from './support';

const EXTENSION_DIR = '/Users/dev/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64';
const BINARY = `${EXTENSION_DIR}/resources/native-binary/claude`;

function stat(type: FileStat['type']): FileStat {
  return { type, sizeBytes: 1, mtimeMs: 0, birthtimeMs: 0, mode: 0o755, dev: 1, ino: 1 };
}

type Lstat = OfficialExtensionPortDeps['fs']['lstat'];

/** lstat answering from a table of paths (anything else does not exist). */
function fileSystem(entries: Record<string, FileStat['type']> = { [BINARY]: 'file' }) {
  const lstat = vi.fn<Lstat>(async (path) => {
    const type = entries[path];
    return type === undefined ? undefined : stat(type);
  });
  return { lstat };
}

const ports: VscodeOfficialExtensionPort[] = [];

function createPort(deps: Partial<OfficialExtensionPortDeps> = {}): VscodeOfficialExtensionPort {
  const port = new VscodeOfficialExtensionPort({ fs: fileSystem(), platform: 'darwin', ...deps });
  ports.push(port);
  return port;
}

function events(port: VscodeOfficialExtensionPort): OfficialExtensionInfo[] {
  const seen: OfficialExtensionInfo[] = [];
  port.onDidChange((info) => seen.push(info));
  return seen;
}

beforeEach(() => {
  fake.reset();
});

afterEach(() => {
  ports.splice(0).forEach((port) => port.dispose());
});

describe('bundledBinaryPath', () => {
  it('uses the platform file name and separators', () => {
    expect(bundledBinaryPath(EXTENSION_DIR, 'darwin')).toBe(BINARY);
    expect(bundledBinaryPath('C:\\Users\\dev\\.vscode\\extensions\\x', 'win32')).toBe(
      'C:\\Users\\dev\\.vscode\\extensions\\x\\resources\\native-binary\\claude.exe',
    );
  });
});

describe('VscodeOfficialExtensionPort.detect', () => {
  it('reports a missing extension without touching the file system', () => {
    const fs = fileSystem();
    const port = createPort({ fs });
    expect(port.detect()).toEqual({ installed: false, id: OFFICIAL_EXTENSION_ID, active: false });
    expect(fs.lstat).not.toHaveBeenCalled();
  });

  it('reports version and activity, then the bundled binary once it has been checked', async () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', true, EXTENSION_DIR);
    const fs = fileSystem();
    const port = createPort({ fs });
    const seen = events(port);
    expect(port.detect()).toEqual({
      installed: true,
      id: OFFICIAL_EXTENSION_ID,
      version: '2.1.334',
      active: true,
    });
    await settle();
    const expected = {
      installed: true,
      id: OFFICIAL_EXTENSION_ID,
      version: '2.1.334',
      active: true,
      bundledBinaryPath: BINARY,
    };
    expect(seen).toEqual([expected]);
    expect(port.detect()).toEqual(expected);
    expect(fs.lstat.mock.calls).toEqual([[BINARY]]);
  });

  it('checks each version once (cache) and once at a time (in flight)', async () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const fs = fileSystem();
    const port = createPort({ fs });
    port.detect();
    port.detect();
    await settle();
    port.detect();
    expect(fs.lstat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a link', 'symlink'],
    ['a directory', 'directory'],
    ['something else', 'other'],
  ] as const)('does not report the binary when it is %s', async (_label, type) => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const port = createPort({ fs: fileSystem({ [BINARY]: type }) });
    await settle();
    expect(port.detect().bundledBinaryPath).toBeUndefined();
  });

  it('does not report a binary that is missing', async () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const port = createPort({ fs: fileSystem({}) });
    await settle();
    expect(port.detect().bundledBinaryPath).toBeUndefined();
  });

  it('logs the error code (never the path) when the check fails', async () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const sink = new MemoryLogSink();
    const lstat = vi.fn<Lstat>(async () => {
      throw new AwmError('AWM-PERM-001');
    });
    const port = createPort({ fs: { lstat }, logger: createLogger(sink) });
    await settle();
    expect(port.detect().bundledBinaryPath).toBeUndefined();
    expect(sink.lines).toEqual([
      {
        level: 'debug',
        line: '[awm] Bundled Claude Code binary could not be checked {code=AWM-PERM-001}',
      },
    ]);
  });

  it('ignores the binary check failure without a logger', async () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const lstat = vi.fn<Lstat>(async () => {
      throw new Error('EACCES');
    });
    const port = createPort({ fs: { lstat } });
    await settle();
    expect(port.detect()).toMatchObject({ installed: true, version: '2.1.334' });
  });

  it('skips the check without a usable extension folder', async () => {
    const fs = fileSystem();
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334');
    createPort({ fs }).detect();
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, 'relative/extension');
    createPort({ fs }).detect();
    await settle();
    expect(fs.lstat).not.toHaveBeenCalled();
  });

  it.each([
    ['a number', 2],
    ['an empty string', ''],
    ['text with spaces', '2.1.334 beta'],
    ['markup', '<b>2</b>'],
    ['a very long string', `1.${'0'.repeat(80)}`],
  ])('reports no version for %s', (_label, version) => {
    fake.state.extensions.set(OFFICIAL_EXTENSION_ID, {
      id: OFFICIAL_EXTENSION_ID,
      isActive: false,
      packageJSON: { version },
    });
    const info = createPort().detect();
    expect(info.installed).toBe(true);
    expect(info.version).toBeUndefined();
  });

  it('still checks the binary of an extension whose version is unreadable', async () => {
    fake.state.extensions.set(OFFICIAL_EXTENSION_ID, {
      id: OFFICIAL_EXTENSION_ID,
      isActive: false,
      packageJSON: { version: 42 },
      extensionPath: EXTENSION_DIR,
    });
    const port = createPort();
    await settle();
    expect(port.detect()).toEqual({
      installed: true,
      id: OFFICIAL_EXTENSION_ID,
      active: false,
      bundledBinaryPath: BINARY,
    });
  });

  it('reports no version without a manifest', () => {
    fake.state.extensions.set(OFFICIAL_EXTENSION_ID, {
      id: OFFICIAL_EXTENSION_ID,
      isActive: false,
      packageJSON: null as unknown as Record<string, unknown>,
    });
    expect(createPort().detect().version).toBeUndefined();
  });

  it('accepts pre-release and build versions', () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.2.0-rc.1+build.7');
    expect(createPort().detect().version).toBe('2.2.0-rc.1+build.7');
  });

  it('never activates the extension nor reads its exports', () => {
    const activate = vi.fn();
    const record = {
      id: OFFICIAL_EXTENSION_ID,
      isActive: false,
      packageJSON: { version: '2.1.334' },
      activate,
      get exports(): unknown {
        throw new Error('exports must not be read');
      },
    };
    fake.state.extensions.set(OFFICIAL_EXTENSION_ID, record);
    expect(createPort().detect()).toMatchObject({ installed: true, active: false });
    expect(activate).not.toHaveBeenCalled();
  });
});

describe('VscodeOfficialExtensionPort.onDidChange', () => {
  it('fires on install, activation, update and uninstall, and not without a change', async () => {
    const port = createPort({ fs: fileSystem({}) });
    const seen = events(port);
    fake.fireExtensionsChange();
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    fake.fireExtensionsChange();
    await settle();
    const installed = fake.state.extensions.get(OFFICIAL_EXTENSION_ID);
    if (installed) installed.isActive = true;
    fake.fireExtensionsChange();
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.340', true, `${EXTENSION_DIR}-new`);
    fake.fireExtensionsChange();
    await settle();
    fake.state.extensions.delete(OFFICIAL_EXTENSION_ID);
    fake.fireExtensionsChange();
    expect(seen.map((i) => [i.installed, i.version, i.active])).toEqual([
      [true, '2.1.334', false],
      [true, '2.1.334', true],
      [true, '2.1.340', true],
      [false, undefined, false],
    ]);
  });

  it('publishes the binary of a new version after re-checking it', async () => {
    const newDir = `${EXTENSION_DIR.replace('2.1.334', '2.1.340')}`;
    const newBinary = `${newDir}/resources/native-binary/claude`;
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const fs = fileSystem({ [BINARY]: 'file', [newBinary]: 'file' });
    const port = createPort({ fs });
    await settle();
    const seen = events(port);
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.340', false, newDir);
    fake.fireExtensionsChange();
    await settle();
    expect(seen.map((i) => [i.version, i.bundledBinaryPath])).toEqual([
      ['2.1.340', undefined],
      ['2.1.340', newBinary],
    ]);
    expect(fs.lstat.mock.calls).toEqual([[BINARY], [newBinary]]);
  });

  it('drops the result of a check that was overtaken by a newer version', async () => {
    const newDir = `${EXTENSION_DIR}-new`;
    const newBinary = `${newDir}/resources/native-binary/claude`;
    const answers = new Map([
      [BINARY, deferred<FileStat | undefined>()],
      [newBinary, deferred<FileStat | undefined>()],
    ]);
    const lstat = vi.fn<Lstat>((path) => answers.get(path)?.promise ?? Promise.resolve(undefined));
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const port = createPort({ fs: { lstat } });
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.340', false, newDir);
    fake.fireExtensionsChange();
    answers.get(newBinary)?.resolve(stat('file'));
    await settle();
    answers.get(BINARY)?.resolve(stat('file'));
    await settle();
    expect(port.detect()).toMatchObject({ version: '2.1.340', bundledBinaryPath: newBinary });
    expect(lstat).toHaveBeenCalledTimes(2);
  });

  it('stops publishing once disposed, even for checks still running', async () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const port = createPort();
    const seen = events(port);
    port.dispose();
    await settle();
    fake.fireExtensionsChange();
    expect(seen).toEqual([]);
  });
});

describe('VscodeOfficialExtensionPort.refresh', () => {
  it('re-checks the binary even when cached and resolves with the current info', async () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const entries: Record<string, FileStat['type']> = {};
    const fs = fileSystem(entries);
    const port = createPort({ fs });
    await settle();
    expect(port.detect().bundledBinaryPath).toBeUndefined();
    entries[BINARY] = 'file';
    const seen = events(port);
    await expect(port.refresh()).resolves.toMatchObject({ bundledBinaryPath: BINARY });
    expect(seen).toHaveLength(1);
    expect(fs.lstat).toHaveBeenCalledTimes(2);
  });

  it('joins a check that is already running', async () => {
    fake.installExtension(OFFICIAL_EXTENSION_ID, '2.1.334', false, EXTENSION_DIR);
    const fs = fileSystem();
    const port = createPort({ fs });
    await expect(port.refresh()).resolves.toMatchObject({ bundledBinaryPath: BINARY });
    expect(fs.lstat).toHaveBeenCalledTimes(1);
  });

  it('resolves without checking when the extension is not installed', async () => {
    const fs = fileSystem();
    await expect(createPort({ fs }).refresh()).resolves.toEqual({
      installed: false,
      id: OFFICIAL_EXTENSION_ID,
      active: false,
    });
    expect(fs.lstat).not.toHaveBeenCalled();
  });
});
