/**
 * PathService rules for macOS, Windows and Linux, simulated on any host: every realpath/stat call goes
 * to an in-memory fake, so these tests never touch the real file system.
 */
import * as os from 'node:os';
import { describe, expect, it, vi } from 'vitest';

import {
  createPathService,
  isFullyQualifiedPath,
  toPlatformId,
  type FileIdentity,
  type PathService,
  type PathServiceOptions,
  type PlatformId,
} from '../../../src/adapters/platforms';
import { createLogger, MemoryLogSink } from '../../../src/core/logger';
import {
  ARABIC_NFC,
  ARABIC_NFD,
  CAFE_NFC,
  CAFE_NFD,
  HOMES,
  errnoError,
  fakeRealpath,
  fakeStat,
  identityRealpath,
  rejectionOf,
  thrownBy,
  volume,
} from './fakes';

type Overrides = Partial<Omit<PathServiceOptions, 'platform'>>;

const PLATFORMS = ['darwin', 'linux', 'win32'] as const;

function service(id: PlatformId, overrides: Overrides = {}): PathService {
  return createPathService({
    platform: { id, arch: 'x64', release: 'simulated' },
    homeDir: HOMES[id],
    realpath: identityRealpath(),
    stat: fakeStat([]),
    ...overrides,
  });
}

function sepOf(id: PlatformId): string {
  return id === 'win32' ? '\\' : '/';
}

const DARWIN_TREE = ['/', '/Users', '/Users/Tester', '/Users/Tester/Proj', '/Users/Tester/Other'];

describe('Unicode fixtures', () => {
  it('really differ between NFC and NFD', () => {
    expect(ARABIC_NFD).not.toBe(ARABIC_NFC);
    expect(CAFE_NFD).not.toBe(CAFE_NFC);
  });
});

describe('isFullyQualifiedPath', () => {
  it.each([
    ['linux', '/a', true],
    ['linux', 'a', false],
    ['linux', '', false],
    ['linux', '/a\0', false],
    ['darwin', 'C:\\a', false],
    ['win32', 'C:\\a', true],
    ['win32', 'c:/a', true],
    ['win32', 'C:a', false],
    ['win32', '\\a', false],
    ['win32', '/a', false],
    ['win32', '\\\\server\\share', true],
    ['win32', '\\\\server', false],
    ['win32', '\\\\?\\C:\\a', true],
    ['win32', '\\\\?\\UNC\\server\\share\\a', true],
  ] as const)('%s: %j -> %s', (id, value, expected) => {
    expect(isFullyQualifiedPath(id, value)).toBe(expected);
  });
});

describe('toKey', () => {
  it('folds case only for case-insensitive volumes', () => {
    const paths = service('darwin');
    expect(paths.toKey('/Users/Tester/Projects/App', false)).toBe('/users/tester/projects/app');
    expect(paths.toKey('/Users/Tester/Projects/App', true)).toBe('/Users/Tester/Projects/App');
  });

  it('removes trailing separators but keeps volume roots', () => {
    const linux = service('linux');
    expect(linux.toKey('/home/tester/proj/', true)).toBe('/home/tester/proj');
    expect(linux.toKey('/home/tester/proj//', true)).toBe('/home/tester/proj');
    expect(linux.toKey('/', true)).toBe('/');
    const win = service('win32');
    expect(win.toKey('C:\\Proj\\', true)).toBe('C:\\Proj');
    expect(win.toKey('C:\\', true)).toBe('C:\\');
    expect(win.toKey('c:\\', false)).toBe('c:\\');
    expect(win.toKey('\\\\Server\\Share\\', true)).toBe('\\\\Server\\Share\\');
    expect(win.toKey('\\\\Server\\Share\\Dir\\', false)).toBe('\\\\server\\share\\dir');
  });

  it('unifies separators to backslashes on Windows only', () => {
    expect(service('win32').toKey('C:/Users/Tester\\Projects//App', true)).toBe(
      'C:\\Users\\Tester\\Projects\\App',
    );
    // On POSIX a backslash is an ordinary file-name character.
    expect(service('linux').toKey('/tmp/a\\b', true)).toBe('/tmp/a\\b');
  });

  it('upper-cases the drive letter and strips long-path prefixes on Windows', () => {
    const win = service('win32');
    expect(win.toKey('c:\\Users\\Tester', true)).toBe('C:\\Users\\Tester');
    expect(win.toKey('\\\\?\\C:\\Very\\Long\\Path', true)).toBe('C:\\Very\\Long\\Path');
    expect(win.toKey('\\\\?\\UNC\\Server\\Share\\Dir', true)).toBe('\\\\Server\\Share\\Dir');
    expect(win.toKey('//?/c:/x/', false)).toBe('c:\\x');
  });

  it('maps every spelling of one Windows folder to a single key', () => {
    const win = service('win32');
    const spellings = [
      'C:\\Users\\Tester\\App',
      'c:/users/tester/app/',
      '\\\\?\\C:\\USERS\\Tester\\App',
      'C:\\Users\\Tester\\.\\App',
      'C:\\Users\\Tester\\tmp\\..\\App',
    ];
    expect(new Set(spellings.map((spelling) => win.toKey(spelling, false)))).toEqual(
      new Set(['c:\\users\\tester\\app']),
    );
  });

  it.each(PLATFORMS)('gives NFD and NFC spellings the same NFC key (%s)', (id) => {
    const paths = service(id);
    const sep = sepOf(id);
    for (const caseSensitive of [true, false]) {
      const nfd = paths.toKey(`${HOMES[id]}${sep}${ARABIC_NFD}${sep}${CAFE_NFD}`, caseSensitive);
      const nfc = paths.toKey(`${HOMES[id]}${sep}${ARABIC_NFC}${sep}${CAFE_NFC}`, caseSensitive);
      expect(nfd).toBe(nfc);
      expect(nfd).toBe(nfd.normalize('NFC'));
      expect(nfd.endsWith(`${ARABIC_NFC}${sep}${CAFE_NFC}`)).toBe(true);
    }
  });

  it('keeps spaces inside names', () => {
    expect(service('darwin').toKey('/Users/Tester/My Projects/App 2/', false)).toBe(
      '/users/tester/my projects/app 2',
    );
  });
});

describe('isInside', () => {
  it('compares whole segments, never string prefixes', () => {
    const paths = service('linux');
    expect(paths.isInside('/a/b/c', '/a/b')).toBe(true);
    expect(paths.isInside('/a/bc', '/a/b')).toBe(false);
    expect(paths.isInside('/a/b', '/a/bc')).toBe(false);
    expect(paths.isInside('/a', '/a/b')).toBe(false);
    // POSIX: "b\c" is one name, not "c" inside "b".
    expect(paths.isInside('/a/b\\c', '/a/b')).toBe(false);
  });

  it('treats equal paths as inside, ignoring trailing and duplicate separators', () => {
    const paths = service('linux');
    expect(paths.isInside('/a/b', '/a/b')).toBe(true);
    expect(paths.isInside('/a/b/', '/a/b')).toBe(true);
    expect(paths.isInside('/a/b', '/a/b//')).toBe(true);
    expect(paths.isInside('/a//b/c', '/a/b')).toBe(true);
  });

  it('resolves "." and ".." before comparing', () => {
    const paths = service('linux');
    expect(paths.isInside('/a/b/../c', '/a/b')).toBe(false);
    expect(paths.isInside('/a/b/../../etc/passwd', '/a/b')).toBe(false);
    expect(paths.isInside('/a/b/c/..', '/a/b')).toBe(true);
    expect(paths.isInside('/a/b/./c', '/a/b')).toBe(true);
  });

  it('treats every absolute path as inside its root', () => {
    expect(service('linux').isInside('/anything/at/all', '/')).toBe(true);
    expect(service('linux').isInside('/', '/')).toBe(true);
    expect(service('win32').isInside('C:\\Windows', 'C:\\')).toBe(true);
    expect(service('win32').isInside('C:\\', 'c:/')).toBe(true);
  });

  it('is case-insensitive on Windows and macOS and case-sensitive on Linux', () => {
    expect(service('darwin').isInside('/Users/TESTER/App', '/users/tester')).toBe(true);
    expect(service('win32').isInside('c:\\USERS\\tester\\App', 'C:\\Users\\Tester')).toBe(true);
    expect(service('linux').isInside('/Home/Tester/app', '/home/tester')).toBe(false);
    expect(service('linux').isInside('/home/tester/app', '/home/tester')).toBe(true);
  });

  it.each(PLATFORMS)('matches NFD and NFC spellings of Arabic and accented names (%s)', (id) => {
    const paths = service(id);
    const sep = sepOf(id);
    const home = HOMES[id];
    expect(
      paths.isInside(`${home}${sep}${ARABIC_NFD}${sep}src`, `${home}${sep}${ARABIC_NFC}`),
    ).toBe(true);
    expect(paths.isInside(`${home}${sep}${CAFE_NFC}`, `${home}${sep}${CAFE_NFD}`)).toBe(true);
    expect(paths.isInside(`${home}${sep}${CAFE_NFC}x`, `${home}${sep}${CAFE_NFD}`)).toBe(false);
  });

  it('handles spaces in names', () => {
    const paths = service('darwin');
    expect(paths.isInside('/Users/Tester/My Projects/app', '/Users/Tester/My Projects')).toBe(true);
    expect(paths.isInside('/Users/Tester/My Projects 2/app', '/Users/Tester/My Projects')).toBe(
      false,
    );
  });

  it('never nests different drives and resolves Windows prefix tricks', () => {
    const win = service('win32');
    expect(win.isInside('D:\\Data', 'C:\\')).toBe(false);
    expect(win.isInside('d:\\Data\\x', 'D:\\')).toBe(true);
    expect(win.isInside('C:/a/bc', 'C:\\a\\b')).toBe(false);
    expect(win.isInside('C:\\a\\b\\..\\..\\Windows', 'C:\\a')).toBe(false);
    expect(win.isInside('C:\\a\\b\\', 'C:\\a\\b')).toBe(true);
  });

  it('uses the UNC share as the root of network paths', () => {
    const win = service('win32');
    expect(win.isInside('\\\\server\\share\\dir', '\\\\server\\share')).toBe(true);
    expect(win.isInside('\\\\SERVER\\Share\\dir', '\\\\server\\share\\')).toBe(true);
    expect(win.isInside('//server/share/dir/sub', '\\\\server\\share\\dir')).toBe(true);
    expect(win.isInside('\\\\server\\share2\\dir', '\\\\server\\share')).toBe(false);
    expect(win.isInside('\\\\server\\other\\dir', '\\\\server\\share')).toBe(false);
    expect(win.isInside('\\\\server\\share\\dir', 'C:\\')).toBe(false);
    // ".." cannot climb above a share root.
    expect(win.isInside('\\\\server\\share\\..\\other', '\\\\server\\share')).toBe(true);
  });

  it('strips long-path prefixes before comparing', () => {
    const win = service('win32');
    expect(win.isInside('\\\\?\\C:\\a\\b', 'C:\\a')).toBe(true);
    expect(win.isInside('C:\\a\\b', '\\\\?\\c:\\A')).toBe(true);
    expect(win.isInside('\\\\?\\UNC\\server\\share\\x', '\\\\server\\share')).toBe(true);
  });

  it('fails closed for relative, drive-relative, empty or NUL-containing input', () => {
    const linux = service('linux');
    expect(linux.isInside('a/b', 'a')).toBe(false);
    expect(linux.isInside('/a/b', 'a')).toBe(false);
    expect(linux.isInside('', '/')).toBe(false);
    expect(linux.isInside('/a/b\0', '/a')).toBe(false);
    expect(linux.isInside('/a/b', '/a\0')).toBe(false);
    const win = service('win32');
    expect(win.isInside('C:a\\b', 'C:\\')).toBe(false);
    expect(win.isInside('\\a\\b', '\\a')).toBe(false);
    expect(win.isInside('\\\\server', '\\\\server')).toBe(false);
  });
});

describe('expandUserPath', () => {
  it('expands "~" and "~/..." on POSIX', () => {
    const paths = service('darwin');
    expect(paths.expandUserPath('~')).toBe('/Users/Tester');
    expect(paths.expandUserPath('~/')).toBe('/Users/Tester');
    expect(paths.expandUserPath('~/Projects/App')).toBe('/Users/Tester/Projects/App');
    expect(paths.expandUserPath('~/Projects/../Other/./x/')).toBe('/Users/Tester/Other/x');
    expect(paths.expandUserPath(`~/${ARABIC_NFD}`)).toBe(`/Users/Tester/${ARABIC_NFC}`);
  });

  it('returns absolute input normalized and unexpanded', () => {
    expect(service('linux').expandUserPath('/opt//data/')).toBe('/opt/data');
    expect(service('linux').expandUserPath('/srv/~/x')).toBe('/srv/~/x');
  });

  it('expands both "~/" and "~\\" on Windows', () => {
    const win = service('win32');
    expect(win.expandUserPath('~')).toBe('C:\\Users\\Tester');
    expect(win.expandUserPath('~\\Projects\\App')).toBe('C:\\Users\\Tester\\Projects\\App');
    expect(win.expandUserPath('~/Projects/App')).toBe('C:\\Users\\Tester\\Projects\\App');
    expect(win.expandUserPath('d:/data/')).toBe('D:\\data');
    expect(win.expandUserPath('\\\\server\\share\\x')).toBe('\\\\server\\share\\x');
    expect(win.expandUserPath('\\\\?\\C:\\x')).toBe('C:\\x');
  });

  it.each([
    ['linux', '~bob/x', 'unsupported-tilde'],
    ['linux', '~bob', 'unsupported-tilde'],
    ['darwin', '~\\Projects', 'unsupported-tilde'],
    ['win32', '~admin\\x', 'unsupported-tilde'],
    ['linux', 'relative/x', 'not-absolute'],
    ['linux', './x', 'not-absolute'],
    ['win32', 'C:relative', 'not-absolute'],
    ['win32', '\\rooted\\x', 'not-absolute'],
    ['linux', '', 'empty'],
    ['linux', '/tmp/a\0b', 'nul-byte'],
    ['win32', '~\\\0', 'nul-byte'],
  ] as const)('%s rejects %j with AWM-VAL-001 (%s)', (id, input, reason) => {
    const error = thrownBy(() => service(id).expandUserPath(input));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ reason });
  });

  it('refuses to expand against a relative home folder', () => {
    const paths = service('linux', { homeDir: 'relative/home' });
    expect(thrownBy(() => paths.expandUserPath('~/x'))).toMatchObject({
      code: 'AWM-VAL-001',
      details: { reason: 'home-not-absolute' },
    });
  });
});

describe('toDisplayPath', () => {
  it('abbreviates the home folder with "~" (macOS, case-insensitive)', () => {
    const paths = service('darwin');
    expect(paths.toDisplayPath('/Users/Tester')).toBe('~');
    expect(paths.toDisplayPath('/Users/Tester/')).toBe('~');
    expect(paths.toDisplayPath('/Users/Tester/Projects/App')).toBe('~/Projects/App');
    expect(paths.toDisplayPath('/users/tester/projects')).toBe('~/projects');
    expect(paths.toDisplayPath(`/Users/Tester/${ARABIC_NFD}`)).toBe(`~/${ARABIC_NFC}`);
  });

  it('leaves other paths untouched', () => {
    const paths = service('darwin');
    expect(paths.toDisplayPath('/Users/Tester2/x')).toBe('/Users/Tester2/x');
    expect(paths.toDisplayPath('/opt/x')).toBe('/opt/x');
    expect(paths.toDisplayPath('relative/x')).toBe('relative/x');
  });

  it('is case-sensitive on Linux', () => {
    const paths = service('linux');
    expect(paths.toDisplayPath('/home/tester/x')).toBe('~/x');
    expect(paths.toDisplayPath('/home/Tester/x')).toBe('/home/Tester/x');
  });

  it('uses backslashes on Windows', () => {
    const win = service('win32');
    expect(win.toDisplayPath('c:\\users\\tester\\Projects')).toBe('~\\Projects');
    expect(win.toDisplayPath('C:/Users/Tester/Projects/App')).toBe('~\\Projects\\App');
    expect(win.toDisplayPath('\\\\?\\C:\\Users\\Tester\\x')).toBe('~\\x');
    expect(win.toDisplayPath('D:\\Users\\Tester')).toBe('D:\\Users\\Tester');
  });

  it('does not abbreviate when the home folder is a volume root or unusable', () => {
    expect(service('linux', { homeDir: '/' }).toDisplayPath('/etc/hosts')).toBe('/etc/hosts');
    expect(service('linux', { homeDir: 'relative' }).toDisplayPath('/home/x')).toBe('/home/x');
  });
});

describe('homeDir', () => {
  it('normalizes the injected home folder', () => {
    expect(service('darwin', { homeDir: '/Users/Tester/' }).homeDir()).toBe('/Users/Tester');
    expect(service('win32', { homeDir: 'c:/Users/Tester/' }).homeDir()).toBe('C:\\Users\\Tester');
    expect(service('linux', { homeDir: `/home/${CAFE_NFD}` }).homeDir()).toBe(`/home/${CAFE_NFC}`);
  });

  it('defaults to os.homedir()', () => {
    const paths = service(toPlatformId(process.platform), { homeDir: undefined });
    expect(paths.homeDir()).toBe(os.homedir());
  });

  it('rejects a relative home folder', () => {
    expect(thrownBy(() => service('linux', { homeDir: 'home/tester' }).homeDir())).toMatchObject({
      code: 'AWM-VAL-001',
      details: { reason: 'home-not-absolute' },
    });
  });
});

describe('canonicalize', () => {
  it('returns the native real path of an existing path, with its on-disk case', async () => {
    const realpath = fakeRealpath(
      { '/Users/Tester/Projects/App': '/Users/Tester/Projects/App' },
      { caseInsensitive: true },
    );
    const paths = service('darwin', { realpath });
    expect(await paths.canonicalize('/users/tester/projects/app/')).toBe(
      '/Users/Tester/Projects/App',
    );
    expect(realpath).toHaveBeenCalledWith('/users/tester/projects/app');
  });

  it('resolves the deepest existing ancestor and appends the missing tail', async () => {
    const realpath = fakeRealpath({ '/Users/Tester/Link': '/Volumes/Data/Real' });
    const paths = service('darwin', { realpath });
    expect(await paths.canonicalize('/Users/Tester/Link/new/deeper')).toBe(
      '/Volumes/Data/Real/new/deeper',
    );
    expect(realpath.mock.calls.map(([path]) => path)).toEqual([
      '/Users/Tester/Link/new/deeper',
      '/Users/Tester/Link/new',
      '/Users/Tester/Link',
    ]);
  });

  it('normalizes "." and ".." lexically before resolving', async () => {
    const realpath = fakeRealpath({ '/home/tester/app': '/home/tester/app' });
    expect(await service('linux', { realpath }).canonicalize('/home/tester/x/../app/.')).toBe(
      '/home/tester/app',
    );
  });

  it('falls back to the normalized path when nothing exists', async () => {
    const paths = service('linux', { realpath: fakeRealpath({}) });
    expect(await paths.canonicalize('/nowhere//at/all/')).toBe('/nowhere/at/all');
  });

  it('returns NFC even when the file system reports NFD names', async () => {
    const realpath = fakeRealpath({
      [`/Users/Tester/${CAFE_NFD}`]: `/Users/Tester/${CAFE_NFD}`,
    });
    const paths = service('darwin', { realpath });
    expect(await paths.canonicalize(`/Users/Tester/${CAFE_NFD}/${ARABIC_NFD}`)).toBe(
      `/Users/Tester/${CAFE_NFC}/${ARABIC_NFC}`,
    );
    // The spelling as given is resolved first: Linux keeps NFC and NFD names apart.
    expect(realpath.mock.calls[0]?.[0]).toBe(`/Users/Tester/${CAFE_NFD}/${ARABIC_NFD}`);
  });

  it('applies Windows rules: drive letter, long-path prefix and trailing separators', async () => {
    const realpath = fakeRealpath(
      {
        'C:\\Users\\Tester\\Projects': '\\\\?\\C:\\Users\\Tester\\Projects',
        'C:\\Users\\Tester\\Link': 'd:\\Real\\Target\\',
      },
      { caseInsensitive: true },
    );
    const win = service('win32', { realpath });
    expect(await win.canonicalize('c:/users/tester/projects/')).toBe('C:\\Users\\Tester\\Projects');
    expect(await win.canonicalize('C:\\Users\\Tester\\Link\\new')).toBe('D:\\Real\\Target\\new');
    expect(await win.canonicalize('\\\\?\\C:\\Users\\Tester\\Projects\\New Folder')).toBe(
      'C:\\Users\\Tester\\Projects\\New Folder',
    );
    expect(realpath).toHaveBeenCalledWith('C:\\Users\\Tester\\Projects\\New Folder');
  });

  it('resolves mapped drives to UNC paths and keeps volume roots', async () => {
    const win = service('win32', { realpath: fakeRealpath({ 'Z:\\': '\\\\fileserver\\team\\' }) });
    expect(await win.canonicalize('z:\\docs\\plan')).toBe('\\\\fileserver\\team\\docs\\plan');
    expect(await win.canonicalize('C:\\')).toBe('C:\\');
    expect(await win.canonicalize('\\\\server\\share\\')).toBe('\\\\server\\share\\');
    expect(await win.canonicalize('\\\\?\\UNC\\server\\share\\dir\\')).toBe(
      '\\\\server\\share\\dir',
    );
  });

  it('treats ENOTDIR like a missing path', async () => {
    const realpath = fakeRealpath({
      '/home/tester/file.txt/child': errnoError('ENOTDIR'),
      '/home/tester/file.txt': '/home/tester/file.txt',
    });
    expect(await service('linux', { realpath }).canonicalize('/home/tester/file.txt/child')).toBe(
      '/home/tester/file.txt/child',
    );
  });

  it.each([
    ['EACCES', 'AWM-PERM-001'],
    ['EPERM', 'AWM-PERM-001'],
    ['ELOOP', 'AWM-FS-006'],
    ['EIO', 'AWM-FS-002'],
  ])('surfaces realpath %s as %s instead of skipping the path', async (errno, code) => {
    const cause = errnoError(errno);
    const paths = service('linux', { realpath: fakeRealpath({ '/srv/locked': cause }) });
    const error = await rejectionOf(paths.canonicalize('/srv/locked/project'));
    expect(error.code).toBe(code);
    expect(error.details).toEqual({ errno, operation: 'realpath' });
    expect(error.cause).toBe(cause);
  });

  it.each([
    ['an Error without errno', new Error('odd')],
    ['an Error with a numeric code', Object.assign(new Error('numeric'), { code: 5 })],
    ['a string', 'odd failure'],
    ['null', null],
  ])('maps a realpath rejection with %s to AWM-FS-002', async (_label, reason) => {
    const realpath = vi.fn<(path: string) => Promise<string>>().mockRejectedValue(reason);
    const error = await rejectionOf(service('linux', { realpath }).canonicalize('/srv/odd'));
    expect(error.code).toBe('AWM-FS-002');
    expect(error.details).toEqual({ operation: 'realpath' });
    expect(error.cause).toBe(reason);
  });

  it.each([
    ['linux', '', 'empty'],
    ['linux', 'relative/dir', 'not-absolute'],
    ['linux', '/tmp/\0', 'nul-byte'],
    ['win32', 'C:relative', 'not-absolute'],
    ['win32', '\\rooted', 'not-absolute'],
  ] as const)('%s rejects %j without touching the file system', async (id, input, reason) => {
    const realpath = identityRealpath();
    const error = await rejectionOf(service(id, { realpath }).canonicalize(input));
    expect(error).toMatchObject({ code: 'AWM-VAL-001', details: { reason } });
    expect(realpath).not.toHaveBeenCalled();
  });
});

describe('isCaseSensitive', () => {
  it('detects a case-insensitive volume (macOS default) by looking up the toggled spelling', async () => {
    const stat = fakeStat(volume(1, true, DARWIN_TREE));
    expect(await service('darwin', { stat }).isCaseSensitive('/Users/Tester/Proj')).toBe(false);
    expect(stat.mock.calls.map(([path]) => path)).toEqual([
      '/Users/Tester/Proj',
      '/Users/Tester',
      '/Users/Tester/pROJ',
    ]);
  });

  it('detects a case-sensitive volume (Linux) when the toggled spelling is missing', async () => {
    const stat = fakeStat(volume(7, false, ['/', '/home', '/home/tester', '/home/tester/Proj']));
    expect(await service('linux', { stat }).isCaseSensitive('/home/tester/Proj')).toBe(true);
    expect(stat.mock.calls.map(([path]) => path)).toEqual([
      '/home/tester/Proj',
      '/home/tester',
      '/home/tester/pROJ',
      // Looked up again: the answer only counts if the entry did not vanish in the meantime.
      '/home/tester/Proj',
    ]);
  });

  it('detects a case-sensitive volume when both spellings are different entries', async () => {
    const tree = ['/', '/home', '/home/tester', '/home/tester/Proj', '/home/tester/pROJ'];
    const stat = fakeStat(volume(7, false, tree));
    expect(await service('linux', { stat }).isCaseSensitive('/home/tester/Proj')).toBe(true);
  });

  it('detects a case-insensitive NTFS volume on Windows', async () => {
    const tree = ['C:\\', 'C:\\Users', 'C:\\Users\\Tester', 'C:\\Users\\Tester\\Proj'];
    const stat = fakeStat(volume(0x5eed, true, tree));
    expect(await service('win32', { stat }).isCaseSensitive('c:\\users\\tester\\proj')).toBe(false);
    expect(stat).toHaveBeenLastCalledWith('C:\\users\\tester\\PROJ');
  });

  it('compares 64-bit file ids exactly', async () => {
    const big = 2n ** 60n;
    // As doubles both ids would be equal; as bigints they are different entries.
    const ids: Readonly<Record<string, FileIdentity>> = {
      'C:\\Data': { dev: 1n, ino: big },
      'C:\\Data\\App': { dev: 1n, ino: big + 1n },
      'C:\\Data\\aPP': { dev: 1n, ino: big + 2n },
    };
    expect(Number(big + 1n)).toBe(Number(big + 2n));
    const stat = vi.fn(async (path: string): Promise<FileIdentity> => {
      const identity = ids[path];
      if (identity === undefined) throw errnoError('ENOENT');
      return identity;
    });
    expect(await service('win32', { stat }).isCaseSensitive('C:\\Data\\App')).toBe(true);
  });

  it('caches the verdict per volume', async () => {
    const stat = fakeStat(volume(1, true, DARWIN_TREE));
    const paths = service('darwin', { stat });
    await paths.isCaseSensitive('/Users/Tester/Proj');
    stat.mockClear();
    expect(await paths.isCaseSensitive('/Users/Tester/Other')).toBe(false);
    expect(stat.mock.calls).toEqual([['/Users/Tester/Other']]);
  });

  it('probes every volume separately', async () => {
    const stat = fakeStat([
      ...volume(1, true, [...DARWIN_TREE, '/Volumes']),
      // Mount point of a case-sensitive volume: its name is looked up by the root volume.
      { path: '/Volumes/Work', dev: 2, ino: 2, folded: true },
      { path: '/Volumes/Work/Code', dev: 2, ino: 50 },
    ]);
    const paths = service('darwin', { stat });
    expect(await paths.isCaseSensitive('/Users/Tester/Proj')).toBe(false);
    expect(await paths.isCaseSensitive('/Volumes/Work/Code')).toBe(true);
    expect(await paths.isCaseSensitive('/Volumes/Work')).toBe(true);
  });

  it('does not trust a mount point name, which its parent volume resolves', async () => {
    const stat = fakeStat([
      ...volume(1, true, ['/', '/Volumes']),
      { path: '/Volumes/Work', dev: 2, ino: 2, folded: true },
      { path: '/Volumes/Work/Code', dev: 2, ino: 50 },
    ]);
    const paths = service('darwin', { stat });
    // "/Volumes/wORK" would be answered by volume 1: inconclusive, so the macOS default applies.
    expect(await paths.isCaseSensitive('/Volumes/Work')).toBe(false);
    expect(stat).not.toHaveBeenCalledWith('/Volumes/wORK');
    // The fallback was not cached for volume 2.
    expect(await paths.isCaseSensitive('/Volumes/Work/Code')).toBe(true);
  });

  it('probes the deepest existing ancestor of a missing path', async () => {
    const stat = fakeStat(volume(1, true, DARWIN_TREE));
    const paths = service('darwin', { stat });
    expect(await paths.isCaseSensitive('/Users/Tester/Proj/missing/deeper')).toBe(false);
    expect(stat.mock.calls.map(([path]) => path)).toEqual([
      '/Users/Tester/Proj/missing/deeper',
      '/Users/Tester/Proj/missing',
      '/Users/Tester/Proj',
      '/Users/Tester',
      '/Users/Tester/pROJ',
    ]);
  });

  it('skips names without ASCII letters (Arabic, digits) and toggles an ancestor', async () => {
    const project = `/home/tester/${ARABIC_NFC}`;
    const stat = fakeStat(
      volume(7, false, ['/', '/home', '/home/tester', project, `${project}/2024`]),
    );
    expect(await service('linux', { stat }).isCaseSensitive(`${project}/2024`)).toBe(true);
    expect(stat.mock.calls.map(([path]) => path)).toEqual([
      `${project}/2024`,
      project,
      '/home/tester',
      '/home',
      '/home/TESTER',
      '/home/tester',
    ]);
  });

  it('resolves links first so the target volume is probed', async () => {
    const realpath = fakeRealpath({ '/Users/Tester/Link': '/Volumes/Work/Real' });
    const stat = fakeStat([
      ...volume(1, true, ['/', '/Users', '/Users/Tester', '/Volumes']),
      // The link entry itself lives on volume 1 (lstat does not follow it).
      { path: '/Users/Tester/Link', dev: 1, ino: 61, folded: true },
      { path: '/Volumes/Work', dev: 2, ino: 2, folded: true },
      { path: '/Volumes/Work/Real', dev: 2, ino: 60 },
    ]);
    const paths = service('darwin', { realpath, stat });
    expect(await paths.isCaseSensitive('/Users/Tester/Link')).toBe(true);
    expect(stat.mock.calls.map(([path]) => path)).toEqual([
      '/Volumes/Work/Real',
      '/Volumes/Work',
      '/Volumes/Work/rEAL',
      '/Volumes/Work/Real',
    ]);
  });

  it('probes the unresolved path when canonicalization fails', async () => {
    const sink = new MemoryLogSink();
    const paths = service('linux', {
      realpath: fakeRealpath({ '/srv/Proj': errnoError('EACCES') }),
      stat: fakeStat(volume(3, false, ['/', '/srv', '/srv/Proj'])),
      logger: createLogger(sink),
    });
    expect(await paths.isCaseSensitive('/srv/Proj')).toBe(true);
    expect(sink.lines.map(({ line }) => line)).toContain(
      '[awm] Case sensitivity probe uses the unresolved path {code=AWM-PERM-001}',
    );
  });

  it.each([
    ['darwin', '/missing/dir', false],
    ['win32', 'C:\\Missing\\Dir', false],
    ['linux', '/missing/dir', true],
  ] as const)('%s falls back to its default when nothing exists', async (id, path, expected) => {
    expect(await service(id).isCaseSensitive(path)).toBe(expected);
  });

  it('falls back for a volume root, which has no name to toggle', async () => {
    // Case-sensitive fake volumes: a conclusive probe would have answered true.
    expect(
      await service('darwin', { stat: fakeStat(volume(1, false, ['/'])) }).isCaseSensitive('/'),
    ).toBe(false);
    expect(
      await service('win32', { stat: fakeStat(volume(2, false, ['C:\\'])) }).isCaseSensitive(
        'C:\\',
      ),
    ).toBe(false);
  });

  it('falls back when the toggled lookup fails for another reason, without caching', async () => {
    const stat = fakeStat(volume(1, false, DARWIN_TREE), {
      '/Users/Tester/pROJ': errnoError('EACCES'),
    });
    const paths = service('darwin', { stat });
    expect(await paths.isCaseSensitive('/Users/Tester/Proj')).toBe(false);
    expect(await paths.isCaseSensitive('/Users/Tester/Other')).toBe(true);
  });

  it('falls back when the file system reports no inode numbers', async () => {
    const entries = volume(9, true, ['/mnt', '/mnt/share', '/mnt/share/Proj']).map((entry) => ({
      ...entry,
      ino: 0,
    }));
    // A conclusive probe of this case-insensitive share would answer false.
    expect(
      await service('linux', { stat: fakeStat(entries) }).isCaseSensitive('/mnt/share/Proj'),
    ).toBe(true);
  });

  it('falls back when the parent directory cannot be inspected', async () => {
    const stat = fakeStat(volume(1, true, ['/', '/srv', '/srv/Proj']), {
      '/srv': errnoError('EACCES'),
    });
    expect(await service('linux', { stat }).isCaseSensitive('/srv/Proj')).toBe(true);
  });

  it('does not report case sensitivity when the entry is deleted during the probe', async () => {
    // macOS default volume (case-insensitive). Another process removes "Tmp" right after the probe
    // looked up its parent, so the toggled spelling is missing for an unrelated reason.
    const lookup = fakeStat(volume(1, true, [...DARWIN_TREE, '/Users/Tester/Tmp']));
    let removed = false;
    const stat = vi.fn(async (path: string): Promise<FileIdentity> => {
      if (removed && path.toLowerCase() === '/users/tester/tmp') throw errnoError('ENOENT');
      const identity = await lookup(path);
      if (path === '/Users/Tester') removed = true;
      return identity;
    });
    const paths = service('darwin', { stat });
    expect(await paths.isCaseSensitive('/Users/Tester/Tmp')).toBe(false);
    expect(stat.mock.calls.map(([path]) => path)).toEqual([
      '/Users/Tester/Tmp',
      '/Users/Tester',
      '/Users/Tester/tMP',
      '/Users/Tester/Tmp',
    ]);
    // The inconclusive probe was not cached for the volume: the next call probes again.
    stat.mockClear();
    expect(await paths.isCaseSensitive('/Users/Tester/Proj')).toBe(false);
    expect(stat).toHaveBeenCalledWith('/Users/Tester/pROJ');
  });

  it('does not report case sensitivity when the entry is replaced during the probe', async () => {
    // Case-insensitive volume: "Tmp" is deleted and created again (new inode) between the lookups, so
    // its toggled spelling finds an entry with another identity.
    const lookup = fakeStat(volume(1, true, DARWIN_TREE));
    let replaced = false;
    const stat = vi.fn(async (path: string): Promise<FileIdentity> => {
      if (path.toLowerCase() === '/users/tester/tmp') return { dev: 1, ino: replaced ? 501 : 500 };
      const identity = await lookup(path);
      if (path === '/Users/Tester') replaced = true;
      return identity;
    });
    const paths = service('darwin', { stat });
    expect(await paths.isCaseSensitive('/Users/Tester/Tmp')).toBe(false);
    stat.mockClear();
    expect(await paths.isCaseSensitive('/Users/Tester/Proj')).toBe(false);
    expect(stat).toHaveBeenCalledWith('/Users/Tester/pROJ');
  });

  it.each([
    ['', 'empty'],
    ['relative', 'not-absolute'],
    ['/a\0', 'nul-byte'],
  ] as const)('rejects %j with AWM-VAL-001 (%s)', async (input, reason) => {
    const stat = fakeStat([]);
    const error = await rejectionOf(service('linux', { stat }).isCaseSensitive(input));
    expect(error).toMatchObject({ code: 'AWM-VAL-001', details: { reason } });
    expect(stat).not.toHaveBeenCalled();
  });

  it('logs verdicts and fallbacks without any path', async () => {
    const sink = new MemoryLogSink();
    const paths = service('darwin', {
      stat: fakeStat(volume(1, true, DARWIN_TREE)),
      logger: createLogger(sink),
    });
    await paths.isCaseSensitive('/');
    await paths.isCaseSensitive('/Users/Tester/Proj');
    const lines = sink.lines.map(({ line }) => line);
    expect(lines).toEqual([
      '[awm] Case sensitivity probe was inconclusive; using the platform default {reason=inconclusive, platform=darwin, caseSensitive=false}',
      '[awm] Probed file system case sensitivity {caseSensitive=false}',
    ]);
    expect(sink.lines.every(({ level }) => level === 'debug')).toBe(true);
  });
});
