/**
 * PathService on this machine with real temporary directories (created under os.tmpdir() and removed
 * after each test). The home folder is redirected to the temp dir, so nothing under the real home
 * folder is ever touched.
 */
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPlatformAdapter, type PathService } from '../../../src/adapters/platforms';
import { AwmError } from '../../../src/core/errors';

const isWindows = process.platform === 'win32';
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

/** As created; on macOS it lives under the /var -> /private/var symlink. */
let base: string;
/** Native real path of `base` with an upper-case drive letter on Windows. */
let realBase: string;
let paths: PathService;

function upperDrive(value: string): string {
  return value.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}

/** Directory link that needs no privileges anywhere (the type is a junction on Windows only). */
async function linkDirectory(target: string, link: string): Promise<void> {
  await symlink(target, link, 'junction');
}

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'awm-platforms-it-'));
  realBase = upperDrive(await realpath(base));
  paths = createPlatformAdapter({ homeDir: base }).paths;
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('canonicalize on this machine', () => {
  it('resolves the temp folder itself (macOS: /var -> /private/var)', async () => {
    expect(await paths.canonicalize(base)).toBe(realBase);
    expect(await paths.canonicalize(`${base}${path.sep}`)).toBe(realBase);
  });

  it('resolves a symlinked parent to the real location', async () => {
    await mkdir(path.join(base, 'real', 'child'), { recursive: true });
    await linkDirectory(path.join(base, 'real'), path.join(base, 'link'));
    const viaLink = await paths.canonicalize(path.join(base, 'link', 'child'));
    expect(viaLink).toBe(path.join(realBase, 'real', 'child'));
    expect(await paths.canonicalize(path.join(base, 'real', 'child'))).toBe(viaLink);
  });

  it('appends a missing tail to the real path of the deepest existing ancestor', async () => {
    await mkdir(path.join(base, 'real'));
    await linkDirectory(path.join(base, 'real'), path.join(base, 'link'));
    expect(await paths.canonicalize(path.join(base, 'link', 'missing', 'deeper'))).toBe(
      path.join(realBase, 'real', 'missing', 'deeper'),
    );
  });

  it('keeps the same key after the folder is deleted', async () => {
    const folder = path.join(base, 'Workspace');
    await mkdir(folder);
    const caseSensitive = await paths.isCaseSensitive(folder);
    const before = paths.toKey(await paths.canonicalize(folder), caseSensitive);
    await rm(folder, { recursive: true });
    expect(paths.toKey(await paths.canonicalize(folder), caseSensitive)).toBe(before);
  });

  it('returns NFC for a name created in NFD (Arabic and accented letters)', async () => {
    const nfd = 'café-أحمد';
    const nfc = nfd.normalize('NFC');
    expect(nfc).not.toBe(nfd);
    await mkdir(path.join(base, nfd));
    expect(await paths.canonicalize(path.join(base, nfd))).toBe(path.join(realBase, nfc));
    expect(await paths.canonicalize(path.join(base, nfc))).toBe(path.join(realBase, nfc));
  });

  it.skipIf(isWindows)('surfaces a symlink loop as AWM-FS-006 (POSIX symlinks)', async () => {
    await symlink('loop-b', path.join(base, 'loop-a'));
    await symlink('loop-a', path.join(base, 'loop-b'));
    const failure = await paths
      .canonicalize(path.join(base, 'loop-a', 'x'))
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AwmError);
    expect(failure).toMatchObject({
      code: 'AWM-FS-006',
      details: { errno: 'ELOOP', operation: 'realpath' },
    });
  });

  it.skipIf(isWindows || isRoot)(
    'surfaces a permission problem as AWM-PERM-001 instead of skipping it (POSIX modes)',
    async () => {
      const locked = path.join(base, 'locked');
      await mkdir(path.join(locked, 'child'), { recursive: true });
      await chmod(locked, 0o000);
      try {
        const failure = await paths
          .canonicalize(path.join(locked, 'child'))
          .catch((e: unknown) => e);
        expect(failure).toMatchObject({
          code: 'AWM-PERM-001',
          details: { errno: 'EACCES', operation: 'realpath' },
        });
      } finally {
        await chmod(locked, 0o700);
      }
    },
  );
});

describe('isCaseSensitive on this machine', () => {
  it('matches how this file system treats names that differ only in case, without writing', async () => {
    await writeFile(path.join(base, 'Case-Probe.txt'), 'probe');
    const toggledVisible = await access(path.join(base, 'cASE-pROBE.TXT')).then(
      () => true,
      () => false,
    );
    const before = await readdir(base);
    const caseSensitive = await paths.isCaseSensitive(base);
    expect(caseSensitive).toBe(!toggledVisible);
    expect(await readdir(base)).toEqual(before);
    console.info(`[platforms] ${process.platform} temp volume case-sensitive: ${caseSensitive}`);
  });

  it('caches the verdict for the volume', async () => {
    await mkdir(path.join(base, 'Alpha'));
    await mkdir(path.join(base, 'Beta'));
    const stat = vi.fn((target: string) => lstat(target, { bigint: true }));
    const probing = createPlatformAdapter({ homeDir: base, stat }).paths;
    const first = await probing.isCaseSensitive(path.join(base, 'Alpha'));
    const probeCalls = stat.mock.calls.length;
    expect(stat.mock.calls.map(([target]) => target)).toEqual([
      path.join(realBase, 'Alpha'),
      realBase,
      path.join(realBase, 'aLPHA'),
      // A case-sensitive verdict is confirmed by looking the original entry up again.
      ...(first ? [path.join(realBase, 'Alpha')] : []),
    ]);
    expect(await probing.isCaseSensitive(path.join(base, 'Beta'))).toBe(first);
    expect(stat.mock.calls.slice(probeCalls)).toEqual([[path.join(realBase, 'Beta')]]);
  });

  it('treats a link named like the toggled spelling as another entry', async (ctx) => {
    await mkdir(path.join(base, 'Proj'));
    // Junction on Windows (no privileges needed); the type is ignored elsewhere.
    const created = await symlink(
      path.join(base, 'Proj'),
      path.join(base, 'pROJ'),
      'junction',
    ).then(
      () => true,
      (error: unknown) => {
        // A case-insensitive volume already has that name: both spellings cannot coexist there.
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return false;
        throw error;
      },
    );
    ctx.skip(!created, 'case-insensitive volume: "Proj" and "pROJ" name the same entry');
    // A case-sensitive volume must stay case-sensitive even though "pROJ" leads to the same folder.
    expect(await paths.isCaseSensitive(path.join(base, 'Proj'))).toBe(true);
  });

  it('gives two spellings of one folder the same key exactly when the volume ignores case', async () => {
    await mkdir(path.join(base, 'Project'));
    const caseSensitive = await paths.isCaseSensitive(path.join(base, 'Project'));
    const original = paths.toKey(
      await paths.canonicalize(path.join(base, 'Project')),
      caseSensitive,
    );
    const shouted = paths.toKey(
      await paths.canonicalize(path.join(base, 'PROJECT')),
      caseSensitive,
    );
    expect(original === shouted).toBe(!caseSensitive);
  });
});

describe('pure helpers on canonical host paths', () => {
  it('nests, abbreviates and expands real paths', async () => {
    await mkdir(path.join(base, 'real', 'child'), { recursive: true });
    await linkDirectory(path.join(base, 'real'), path.join(base, 'link'));
    const child = await paths.canonicalize(path.join(base, 'link', 'child'));
    expect(paths.isInside(child, realBase)).toBe(true);
    expect(paths.isInside(child, path.join(realBase, 'link'))).toBe(false);
    expect(paths.isInside(`${realBase}-sibling`, realBase)).toBe(false);
    expect(paths.toDisplayPath(path.join(base, 'docs', 'plan.md'))).toBe(
      ['~', 'docs', 'plan.md'].join(path.sep),
    );
    expect(paths.expandUserPath(`~${path.sep}docs`)).toBe(path.join(upperDrive(base), 'docs'));
  });
});
