/**
 * The case-sensitivity probe's default file-system access must not follow links. Simulated with a mocked
 * node:fs/promises (no real I/O): on a case-sensitive Linux volume, "/home/tester/pROJ" is a symbolic
 * link to "/home/tester/Proj". Following it makes both spellings look like one entry, so the volume
 * would be reported (and cached) as case-insensitive, and the different folders "Proj" and "proj" would
 * share one workspace key.
 */
import type * as NodeFsPromises from 'node:fs/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createPathService, createPlatformAdapter } from '../../../src/adapters/platforms';
import { errnoError, identityRealpath } from './fakes';

interface Entry {
  readonly dev: bigint;
  readonly ino: bigint;
  /** Set for symbolic links: the entry the link points to. */
  readonly linkTo?: string;
}

const TREE: Readonly<Record<string, Entry>> = {
  '/': { dev: 7n, ino: 2n },
  '/home': { dev: 7n, ino: 3n },
  '/home/tester': { dev: 7n, ino: 4n },
  '/home/tester/Proj': { dev: 7n, ino: 5n },
  // A link whose name is exactly the ASCII-case-toggled spelling of "Proj".
  '/home/tester/pROJ': { dev: 7n, ino: 6n, linkTo: '/home/tester/Proj' },
};

const fsMock = vi.hoisted(() => ({ stat: vi.fn(), lstat: vi.fn() }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>();
  return { ...actual, stat: fsMock.stat, lstat: fsMock.lstat };
});

function entryAt(path: string): Entry {
  const entry = TREE[path];
  if (entry === undefined) throw errnoError('ENOENT');
  return entry;
}

beforeEach(() => {
  fsMock.stat.mockReset();
  fsMock.lstat.mockReset();
  // stat follows a final link; lstat reports the directory entry itself.
  fsMock.stat.mockImplementation(async (path: string) => {
    const entry = entryAt(path);
    const target = entry.linkTo === undefined ? entry : entryAt(entry.linkTo);
    return { dev: target.dev, ino: target.ino };
  });
  fsMock.lstat.mockImplementation(async (path: string) => {
    const entry = entryAt(path);
    return { dev: entry.dev, ino: entry.ino };
  });
});

describe('case-sensitivity probe with the default file-system access', () => {
  it('treats a link named like the toggled spelling as another entry', async () => {
    const paths = createPathService({
      platform: { id: 'linux', arch: 'x64', release: 'simulated' },
      homeDir: '/home/tester',
      realpath: identityRealpath(),
    });
    const caseSensitive = await paths.isCaseSensitive('/home/tester/Proj');
    expect(caseSensitive).toBe(true);
    expect(paths.toKey('/home/tester/proj', caseSensitive)).not.toBe(
      paths.toKey('/home/tester/Proj', caseSensitive),
    );
    // The verdict cached for the volume is the case-sensitive one.
    expect(await paths.isCaseSensitive('/home/tester')).toBe(true);
  });

  it('looks entries up without following links and with exact 64-bit ids (adapter wiring)', async () => {
    const adapter = createPlatformAdapter({
      platform: 'linux',
      homeDir: '/home/tester',
      env: {},
      realpath: identityRealpath(),
    });
    expect(await adapter.paths.isCaseSensitive('/home/tester/Proj')).toBe(true);
    expect(fsMock.stat).not.toHaveBeenCalled();
    expect(fsMock.lstat).toHaveBeenCalledWith('/home/tester/pROJ', { bigint: true });
    expect(fsMock.lstat.mock.calls.map((call: unknown[]) => call[1])).toEqual(
      fsMock.lstat.mock.calls.map(() => ({ bigint: true })),
    );
  });
});
