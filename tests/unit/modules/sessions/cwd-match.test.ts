/**
 * Recorded-cwd matching under the PathService rules of each platform (simulated with injected realpath):
 * NFC, case folding on macOS and Windows only, segment-aware containment, resolution with fallback.
 */
import { describe, expect, it } from 'vitest';

import { createPathService, type RealpathFn } from '../../../../src/adapters/platforms';
import type { PathService, PlatformId } from '../../../../src/adapters/platforms/types';
import {
  CwdMatcher,
  isSamePath,
  isWithinFolder,
  resolvePath,
} from '../../../../src/modules/sessions';
import { errnoError } from '../recovery/recovery-test-support';

const HOMES: Readonly<Record<PlatformId, string>> = {
  darwin: '/Users/tester',
  linux: '/home/tester',
  win32: 'C:\\Users\\tester',
};

function pathsFor(id: PlatformId, realpath: RealpathFn = async (p) => p): PathService {
  return createPathService({
    platform: { id, arch: 'x64', release: 'test' },
    homeDir: HOMES[id],
    realpath,
    stat: async () => ({ dev: 1, ino: 1 }),
  });
}

const ARABIC_NFC = '/w/\u0623\u062d\u0645\u062f';
const ARABIC_NFD = ARABIC_NFC.normalize('NFD');

describe('resolvePath', () => {
  it('resolves links through realpath and returns NFC', async () => {
    const paths = pathsFor('linux', async (p) =>
      p === '/link/app' ? `/real/app${ARABIC_NFD.slice(2)}` : p,
    );
    expect(await resolvePath(paths, '/link/app')).toBe(`/real/app${ARABIC_NFC.slice(2)}`);
  });

  it('completes missing paths from their existing ancestors', async () => {
    const paths = pathsFor('linux', async (p) => {
      if (p.startsWith('/gone')) throw errnoError('ENOENT');
      return p;
    });
    expect(await resolvePath(paths, '/gone/away')).toBe('/gone/away');
  });

  it('falls back to the NFC spelling when the path cannot be resolved', async () => {
    const paths = pathsFor('linux', async () => {
      throw errnoError('EACCES');
    });
    expect(await resolvePath(paths, ARABIC_NFD)).toBe(ARABIC_NFC);
    expect(await resolvePath(pathsFor('linux'), 'relative/path')).toBe('relative/path');
  });
});

describe('isSamePath / isWithinFolder', () => {
  it('folds case on macOS and Windows only', () => {
    expect(isSamePath(pathsFor('darwin'), '/Work/App', '/work/app')).toBe(true);
    expect(isSamePath(pathsFor('win32'), 'C:\\Work\\App', 'c:/work/app/')).toBe(true);
    expect(isSamePath(pathsFor('linux'), '/Work/App', '/work/app')).toBe(false);
  });

  it('compares Unicode in NFC on every platform', () => {
    for (const id of ['darwin', 'linux', 'win32'] as const) {
      const paths = pathsFor(id);
      const a = id === 'win32' ? `C:${ARABIC_NFC.replace(/\//g, '\\')}` : ARABIC_NFC;
      const b = id === 'win32' ? `C:${ARABIC_NFD.replace(/\//g, '\\')}` : ARABIC_NFD;
      expect(isSamePath(paths, a, b)).toBe(true);
    }
  });

  it('accepts the folder itself and paths inside it, segment by segment', () => {
    const paths = pathsFor('linux');
    expect(isWithinFolder(paths, '/w/app', '/w/app')).toBe(true);
    expect(isWithinFolder(paths, '/w/app/src/x', '/w/app')).toBe(true);
    expect(isWithinFolder(paths, '/w/appendix', '/w/app')).toBe(false);
    expect(isWithinFolder(paths, '/w', '/w/app')).toBe(false);
    expect(isSamePath(paths, '/w/app/src', '/w/app')).toBe(false);
  });
});

describe('CwdMatcher', () => {
  const folders = ['/w/app', '/w/app/packages', '/w/tools'];

  it('prefers the folder the cwd equals, otherwise the innermost folder containing it', async () => {
    const matcher = new CwdMatcher(pathsFor('linux'), folders);
    expect(await matcher.folderOf('/w/app')).toBe('/w/app');
    expect(await matcher.folderOf('/w/app/packages')).toBe('/w/app/packages');
    expect(await matcher.folderOf('/w/app/packages/core/src')).toBe('/w/app/packages');
    expect(await matcher.folderOf('/w/app/docs')).toBe('/w/app');
    expect(await matcher.folderOf('/w/other')).toBeUndefined();
  });

  it('finds the innermost folder whatever the order of the workspace folders', async () => {
    const matcher = new CwdMatcher(pathsFor('linux'), ['/w/app/packages', '/w/app']);
    expect(await matcher.folderOf('/w/app/packages/core')).toBe('/w/app/packages');
  });

  it('matches through the resolved form of the recorded cwd', async () => {
    const resolve = async (p: string): Promise<string> => (p === '/old/link' ? '/w/tools' : p);
    const matcher = new CwdMatcher(pathsFor('linux'), folders, resolve);
    expect(await matcher.folderOf('/old/link')).toBe('/w/tools');
    expect(await matcher.sameFolderAs('/old/link')).toBe('/w/tools');
  });

  it('still matches the recorded spelling when resolving leads elsewhere', async () => {
    const resolve = async (): Promise<string> => '/somewhere/else';
    const matcher = new CwdMatcher(pathsFor('darwin'), ['/W/App'], resolve);
    expect(await matcher.folderOf('/w/app')).toBe('/W/App');
    expect(await matcher.folderOf('/w/app/sub')).toBe('/W/App');
    expect(await matcher.sameFolderAs('/w/app/sub')).toBeUndefined();
  });

  it('resolves with the PathService by default', async () => {
    const paths = pathsFor('linux', async (p) => (p === '/link' ? '/w/app' : p));
    const matcher = new CwdMatcher(paths, folders);
    expect(await matcher.sameFolderAs('/link')).toBe('/w/app');
    expect(await new CwdMatcher(paths, []).folderOf('/w/app')).toBeUndefined();
  });
});
