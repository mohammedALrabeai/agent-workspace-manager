import { describe, expect, it } from 'vitest';
import { AwmError } from '../../../../src/core/errors';
import * as executables from '../../../../src/infrastructure/process/executables';
import {
  findOnPath,
  getEnvVariable,
  hasAlternateDataStream,
  isBatchFile,
  isFullyQualifiedPath,
  splitSearchPath,
  validateExecutable,
  windowsExecutableExtensions,
  type ExecutableFileSystem,
} from '../../../../src/infrastructure/process/executables';

type Entry = { readonly kind: 'file' | 'directory'; readonly canonical?: string };

function errnoError(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

/**
 * In-memory file system. Windows lookups are case-insensitive and return the stored (on-disk) spelling,
 * like realpath does on NTFS. Every probed path is recorded.
 */
class MemoryFileSystem implements ExecutableFileSystem {
  readonly probed: string[] = [];
  readonly accessChecks: string[] = [];
  private readonly entries = new Map<string, { readonly path: string; readonly entry: Entry }>();

  constructor(
    private readonly caseInsensitive: boolean,
    entries: Readonly<Record<string, Entry>> = {},
    private readonly failures: { realpath?: Error; stat?: Error; access?: Error } = {},
  ) {
    for (const [entryPath, entry] of Object.entries(entries))
      this.entries.set(this.key(entryPath), { path: entryPath, entry });
  }

  private key(entryPath: string): string {
    return this.caseInsensitive ? entryPath.toUpperCase() : entryPath;
  }

  private lookup(entryPath: string): { readonly path: string; readonly entry: Entry } {
    const found = this.entries.get(this.key(entryPath));
    if (found === undefined) throw errnoError('ENOENT');
    return found;
  }

  realpath(entryPath: string): Promise<string> {
    this.probed.push(entryPath);
    if (this.failures.realpath) return Promise.reject(this.failures.realpath);
    try {
      const found = this.lookup(entryPath);
      return Promise.resolve(found.entry.canonical ?? found.path);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('unexpected'));
    }
  }

  stat(entryPath: string): Promise<{ isFile(): boolean }> {
    if (this.failures.stat) return Promise.reject(this.failures.stat);
    const kind = this.entries.get(this.key(entryPath))?.entry.kind ?? 'file';
    return Promise.resolve({ isFile: () => kind === 'file' });
  }

  access(entryPath: string): Promise<void> {
    this.accessChecks.push(entryPath);
    return this.failures.access ? Promise.reject(this.failures.access) : Promise.resolve();
  }
}

async function rejectionOf(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject with an AwmError');
}

const file: Entry = { kind: 'file' };
const directory: Entry = { kind: 'directory' };

describe('isBatchFile', () => {
  it.each([
    'C:\\npm\\claude.cmd',
    'C:\\npm\\CLAUDE.CMD',
    'C:\\tools\\setup.bat',
    'C:\\tools\\run.Bat',
    'C:\\npm\\claude.cmd.',
    'C:\\npm\\claude.cmd. . ',
    '/opt/tools/wrapper.cmd',
  ])('detects %j', (candidate) => {
    expect(isBatchFile(candidate)).toBe(true);
  });

  it.each([
    'C:\\npm\\claude.exe',
    'C:\\npm\\claude',
    'C:\\npm\\claude.cmdx',
    'C:\\npm\\claude.cmd.exe',
    'C:\\cmd\\tool.exe',
  ])('does not flag %j', (candidate) => {
    expect(isBatchFile(candidate)).toBe(false);
  });
});

describe('isFullyQualifiedPath', () => {
  it.each([
    'C:\\Windows',
    'c:/tools',
    '\\\\server\\share\\x',
    '\\\\?\\C:\\long\\path',
    '//server/share',
  ])('accepts %j on Windows', (candidate) => {
    expect(isFullyQualifiedPath(candidate, 'win32')).toBe(true);
  });

  it.each(['', '.', 'tools', 'tools\\bin', '\\tools', '/tools', 'C:tools', '\\\\'])(
    'rejects %j on Windows (relative to the current directory or drive)',
    (candidate) => {
      expect(isFullyQualifiedPath(candidate, 'win32')).toBe(false);
    },
  );

  it.each(['/', '/usr/local/bin'])('accepts %j on POSIX', (candidate) => {
    expect(isFullyQualifiedPath(candidate, 'linux')).toBe(true);
  });

  it.each(['', '.', '..', 'bin', './bin', '~/bin', 'C:\\Windows'])(
    'rejects %j on POSIX',
    (candidate) => {
      expect(isFullyQualifiedPath(candidate, 'darwin')).toBe(false);
    },
  );
});

describe('hasAlternateDataStream', () => {
  it.each([
    'C:\\npm\\claude.cmd:hidden',
    'C:\\npm\\claude.exe::$DATA',
    '\\\\?\\C:\\npm\\claude.exe:stream',
    'C:\\dir:stream\\claude.exe',
  ])('detects %j', (candidate) => {
    expect(hasAlternateDataStream(candidate)).toBe(true);
  });

  it.each([
    'C:\\npm\\claude.cmd',
    'c:/npm/claude.cmd',
    '\\\\?\\C:\\npm\\claude.cmd',
    '\\\\server\\share\\claude.cmd',
    '/opt/claude',
  ])('accepts %j', (candidate) => {
    expect(hasAlternateDataStream(candidate)).toBe(false);
  });
});

describe('errno handling', () => {
  it('uses the shared errnoOf of src/core/errors instead of exporting its own copy', () => {
    expect(Object.keys(executables)).not.toContain('errnoOf');
  });

  it('treats a failure whose code is not a string as an internal error, not as "not found"', async () => {
    const odd = Object.assign(new Error('odd'), { code: 13 });
    const fs = new MemoryFileSystem(false, {}, { realpath: odd });
    const error = await rejectionOf(validateExecutable('/opt/tool', 'linux', fs));
    expect(error.code).toBe('AWM-INT-001');
    expect(error.cause).toBe(odd);
  });
});

describe('getEnvVariable', () => {
  it('matches names case-insensitively on Windows and skips undefined values', () => {
    expect(getEnvVariable({ Path: 'C:\\a' }, 'PATH', 'win32')).toBe('C:\\a');
    expect(getEnvVariable({ PATH: undefined, Path: 'C:\\b' }, 'path', 'win32')).toBe('C:\\b');
    expect(getEnvVariable({ Other: 'x' }, 'PATH', 'win32')).toBeUndefined();
  });

  it('matches names exactly on POSIX', () => {
    expect(getEnvVariable({ PATH: '/usr/bin' }, 'PATH', 'linux')).toBe('/usr/bin');
    expect(getEnvVariable({ Path: '/usr/bin' }, 'PATH', 'linux')).toBeUndefined();
  });

  it('never returns inherited object properties', () => {
    expect(getEnvVariable({}, 'constructor', 'linux')).toBeUndefined();
    expect(getEnvVariable({}, 'toString', 'win32')).toBeUndefined();
  });
});

describe('splitSearchPath', () => {
  it('keeps absolute POSIX entries in order and drops empty and relative ones', () => {
    expect(splitSearchPath('/usr/bin::.:bin:/opt/bin:./x:~/y:..:', 'linux')).toEqual([
      '/usr/bin',
      '/opt/bin',
    ]);
  });

  it('returns no directories when PATH is unset', () => {
    expect(splitSearchPath(undefined, 'linux')).toEqual([]);
    expect(splitSearchPath(undefined, 'win32')).toEqual([]);
  });

  it('drops empty, relative, rooted and drive-relative entries on Windows', () => {
    expect(splitSearchPath('C:\\a;;.;rel;\\rooted;C:drive;D:\\b', 'win32')).toEqual([
      'C:\\a',
      'D:\\b',
    ]);
  });

  it('honours double quotes around Windows entries, including a quoted semicolon', () => {
    expect(splitSearchPath('"C:\\Program Files\\x";"C:\\odd;dir";C:\\b', 'win32')).toEqual([
      'C:\\Program Files\\x',
      'C:\\odd;dir',
      'C:\\b',
    ]);
  });
});

describe('windowsExecutableExtensions', () => {
  it('defaults to the Windows PATHEXT when unset', () => {
    expect(windowsExecutableExtensions(undefined)).toEqual(['.COM', '.EXE', '.BAT', '.CMD']);
  });

  it('keeps the configured order and only extensions the runner can start', () => {
    expect(windowsExecutableExtensions('.CMD;.JS;.EXE; .bat ;;.PS1;.VBS')).toEqual([
      '.CMD',
      '.EXE',
      '.bat',
    ]);
  });

  it('falls back to the default when nothing usable is configured', () => {
    expect(windowsExecutableExtensions('.JS;.VBS;')).toEqual(['.COM', '.EXE', '.BAT', '.CMD']);
  });
});

describe('validateExecutable with Windows rules', () => {
  it('returns the canonical path reported by realpath', async () => {
    const fs = new MemoryFileSystem(true, {
      'C:\\npm\\claude.cmd': {
        kind: 'file',
        canonical: 'C:\\Users\\example\\AppData\\Roaming\\npm\\claude.cmd',
      },
    });
    await expect(validateExecutable('c:\\NPM\\CLAUDE.CMD', 'win32', fs)).resolves.toBe(
      'C:\\Users\\example\\AppData\\Roaming\\npm\\claude.cmd',
    );
  });

  it.each(['.exe', '.com', '.bat', '.cmd', '.EXE'])(
    'accepts the launchable extension %s',
    async (extension) => {
      const fs = new MemoryFileSystem(true, { [`C:\\tools\\tool${extension}`]: file });
      await expect(validateExecutable(`C:\\tools\\tool${extension}`, 'win32', fs)).resolves.toBe(
        `C:\\tools\\tool${extension}`,
      );
    },
  );

  it('does not consult POSIX execute permissions on Windows', async () => {
    const fs = new MemoryFileSystem(
      true,
      { 'C:\\tools\\tool.exe': file },
      { access: errnoError('EACCES') },
    );
    await expect(validateExecutable('C:\\tools\\tool.exe', 'win32', fs)).resolves.toBe(
      'C:\\tools\\tool.exe',
    );
    expect(fs.accessChecks).toEqual([]);
  });

  it.each(['claude.cmd', '\\npm\\claude.cmd', 'C:npm\\claude.cmd', '.\\claude.cmd'])(
    'rejects the non-fully-qualified path %j without touching the file system',
    async (candidate) => {
      const fs = new MemoryFileSystem(true);
      const error = await rejectionOf(validateExecutable(candidate, 'win32', fs));
      expect(error.code).toBe('AWM-VAL-001');
      expect(error.details).toEqual({ field: 'executable', reason: 'not-absolute' });
      expect(fs.probed).toEqual([]);
    },
  );

  it('rejects alternate data streams', async () => {
    const error = await rejectionOf(
      validateExecutable('C:\\npm\\claude.cmd:evil', 'win32', new MemoryFileSystem(true)),
    );
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'executable', reason: 'alternate-data-stream' });
  });

  it('rejects NUL characters', async () => {
    const error = await rejectionOf(
      validateExecutable('C:\\npm\\claude.exe\0.cmd', 'win32', new MemoryFileSystem(true)),
    );
    expect(error.details).toEqual({ field: 'executable', reason: 'nul-character' });
  });

  it('reports a missing file as AWM-CMP-001 not-found', async () => {
    const error = await rejectionOf(
      validateExecutable('C:\\npm\\claude.cmd', 'win32', new MemoryFileSystem(true)),
    );
    expect(error.code).toBe('AWM-CMP-001');
    expect(error.details).toEqual({ reason: 'not-found', errno: 'ENOENT' });
  });

  it('reports a directory as AWM-CMP-001 not-a-file', async () => {
    const fs = new MemoryFileSystem(true, { 'C:\\npm\\claude.exe': directory });
    const error = await rejectionOf(validateExecutable('C:\\npm\\claude.exe', 'win32', fs));
    expect(error.code).toBe('AWM-CMP-001');
    expect(error.details).toMatchObject({ reason: 'not-a-file' });
  });

  it.each(['C:\\npm\\claude', 'C:\\npm\\claude.ps1', 'C:\\npm\\cli.js'])(
    'reports %j as not executable on Windows',
    async (candidate) => {
      const fs = new MemoryFileSystem(true, { [candidate]: file });
      const error = await rejectionOf(validateExecutable(candidate, 'win32', fs));
      expect(error.code).toBe('AWM-CMP-001');
      expect(error.details).toMatchObject({ reason: 'not-executable' });
    },
  );

  it('checks the extension of the canonical target, not of the link', async () => {
    const fs = new MemoryFileSystem(true, {
      'C:\\npm\\claude.exe': { kind: 'file', canonical: 'C:\\pkg\\cli.js' },
    });
    const error = await rejectionOf(validateExecutable('C:\\npm\\claude.exe', 'win32', fs));
    expect(error.details).toMatchObject({ reason: 'not-executable' });
  });
});

describe('validateExecutable error mapping with POSIX rules', () => {
  it('requires the execute permission and checks it on the canonical path', async () => {
    const fs = new MemoryFileSystem(false, {
      '/usr/local/bin/claude': { kind: 'file', canonical: '/opt/claude/bin/claude' },
    });
    await expect(validateExecutable('/usr/local/bin/claude', 'linux', fs)).resolves.toBe(
      '/opt/claude/bin/claude',
    );
    expect(fs.accessChecks).toEqual(['/opt/claude/bin/claude']);
  });

  it('reports a failed execute check as not-executable with its errno', async () => {
    const fs = new MemoryFileSystem(false, { '/opt/tool': file }, { access: errnoError('EACCES') });
    const error = await rejectionOf(validateExecutable('/opt/tool', 'darwin', fs));
    expect(error.code).toBe('AWM-CMP-001');
    expect(error.details).toEqual({ reason: 'not-executable', errno: 'EACCES' });
  });

  it.each([
    ['ENOTDIR', 'not-found'],
    ['ENOENT', 'not-found'],
    ['EACCES', 'inaccessible'],
    ['ELOOP', 'inaccessible'],
    ['ENAMETOOLONG', 'inaccessible'],
  ])('maps realpath %s to %s and keeps the original error as the cause', async (code, reason) => {
    const original = errnoError(code);
    const fs = new MemoryFileSystem(false, {}, { realpath: original });
    const error = await rejectionOf(validateExecutable('/opt/tool', 'linux', fs));
    expect(error.code).toBe('AWM-CMP-001');
    expect(error.details).toEqual({ reason, errno: code });
    expect(error.cause).toBe(original);
  });

  it('maps a file that disappears between realpath and stat to not-found', async () => {
    const fs = new MemoryFileSystem(false, { '/opt/tool': file }, { stat: errnoError('ENOENT') });
    const error = await rejectionOf(validateExecutable('/opt/tool', 'linux', fs));
    expect(error.details).toEqual({ reason: 'not-found', errno: 'ENOENT' });
  });

  it('treats a failure without errno as an internal error instead of "not found"', async () => {
    const fs = new MemoryFileSystem(false, {}, { realpath: new Error('file system adapter bug') });
    const error = await rejectionOf(validateExecutable('/opt/tool', 'linux', fs));
    expect(error.code).toBe('AWM-INT-001');
  });

  it('treats an execute check failing without errno as an internal error, not as "not executable"', async () => {
    // Regression: findOnPath silently skipped such candidates, hiding the adapter failure.
    const failure = new Error('file system adapter bug');
    const fs = new MemoryFileSystem(false, { '/opt/bin/claude': file }, { access: failure });
    const error = await rejectionOf(validateExecutable('/opt/bin/claude', 'linux', fs));
    expect(error.code).toBe('AWM-INT-001');
    expect(error.cause).toBe(failure);
    const lookup = await rejectionOf(findOnPath(['claude'], { PATH: '/opt/bin' }, 'linux', fs));
    expect(lookup.code).toBe('AWM-INT-001');
  });

  it('rejects relative POSIX paths', async () => {
    const error = await rejectionOf(
      validateExecutable('bin/claude', 'linux', new MemoryFileSystem(false)),
    );
    expect(error.code).toBe('AWM-VAL-001');
  });
});

describe('findOnPath with Windows rules', () => {
  const pathext = '.COM;.EXE;.BAT;.CMD';

  it('tries PATHEXT extensions in order within a directory', async () => {
    const fs = new MemoryFileSystem(true, {
      'C:\\npm\\claude.cmd': file,
      'C:\\npm\\claude.exe': file,
    });
    await expect(
      findOnPath(['claude'], { Path: 'C:\\npm', PATHEXT: pathext }, 'win32', fs),
    ).resolves.toBe('C:\\npm\\claude.exe');
    await expect(
      findOnPath(['claude'], { Path: 'C:\\npm', PATHEXT: '.CMD;.EXE' }, 'win32', fs),
    ).resolves.toBe('C:\\npm\\claude.cmd');
  });

  it('lets PATH order win over extension order', async () => {
    const fs = new MemoryFileSystem(true, {
      'C:\\first\\claude.cmd': file,
      'C:\\second\\claude.exe': file,
    });
    const env = { PATH: 'C:\\first;C:\\second', PathExt: pathext };
    await expect(findOnPath(['claude'], env, 'win32', fs)).resolves.toBe('C:\\first\\claude.cmd');
  });

  it('never tries the bare name of an extension-less command on Windows', async () => {
    const fs = new MemoryFileSystem(true, { 'C:\\npm\\claude': file });
    await expect(
      findOnPath(['claude'], { Path: 'C:\\npm', PATHEXT: pathext }, 'win32', fs),
    ).resolves.toBeUndefined();
    expect(fs.probed).toEqual([
      'C:\\npm\\claude.COM',
      'C:\\npm\\claude.EXE',
      'C:\\npm\\claude.BAT',
      'C:\\npm\\claude.CMD',
    ]);
  });

  it('uses names that already have an extension as they are, in the given order', async () => {
    const fs = new MemoryFileSystem(true, {
      'C:\\npm\\claude.cmd': file,
      'C:\\npm\\claude.exe': file,
    });
    await expect(
      findOnPath(['claude.cmd', 'claude.exe'], { Path: 'C:\\npm' }, 'win32', fs),
    ).resolves.toBe('C:\\npm\\claude.cmd');
    expect(fs.probed).toEqual(['C:\\npm\\claude.cmd']);
  });

  it('only ever probes fully qualified directories', async () => {
    const fs = new MemoryFileSystem(true, { 'C:\\safe\\claude.exe': file });
    const env = { Path: ';.;relative;\\rooted;C:drive;"C:\\safe"', PATHEXT: '.EXE' };
    await expect(findOnPath(['claude'], env, 'win32', fs)).resolves.toBe('C:\\safe\\claude.exe');
    expect(fs.probed).toEqual(['C:\\safe\\claude.EXE']);
  });

  it('skips a PATH entry that names an alternate data stream instead of failing the whole lookup', async () => {
    // Regression: the stream check of validateExecutable threw AWM-VAL-001 for the candidate built from
    // the malformed entry, and that error aborted discovery although C:\npm\claude.exe exists.
    const fs = new MemoryFileSystem(true, { 'C:\\npm\\claude.exe': file });
    const env = { Path: 'C:\\bad:entry;C:\\npm', PATHEXT: '.EXE' };
    await expect(findOnPath(['claude'], env, 'win32', fs)).resolves.toBe('C:\\npm\\claude.exe');
    expect(fs.probed).toEqual(['C:\\npm\\claude.EXE']);
    expect(splitSearchPath('C:\\a:b;\\\\?\\C:\\c:d;\\\\?\\C:\\ok;C:\\x', 'win32')).toEqual([
      '\\\\?\\C:\\ok',
      'C:\\x',
    ]);
  });

  it('skips candidates that are not usable and continues searching', async () => {
    const fs = new MemoryFileSystem(true, {
      'C:\\a\\claude.exe': directory,
      'C:\\b\\claude.exe': file,
    });
    await expect(findOnPath(['claude.exe'], { Path: 'C:\\a;C:\\b' }, 'win32', fs)).resolves.toBe(
      'C:\\b\\claude.exe',
    );
  });

  it('returns undefined when PATH is unset', async () => {
    await expect(
      findOnPath(['claude'], {}, 'win32', new MemoryFileSystem(true)),
    ).resolves.toBeUndefined();
  });

  it('propagates unexpected failures instead of treating them as "not found"', async () => {
    const fs = new MemoryFileSystem(true, {}, { realpath: new Error('adapter bug') });
    const error = await rejectionOf(findOnPath(['claude.exe'], { Path: 'C:\\npm' }, 'win32', fs));
    expect(error.code).toBe('AWM-INT-001');
  });

  it.each(['', '.', '..', 'npm\\claude', 'npm/claude', 'C:claude', 'claude\0.exe'])(
    'rejects the name %j',
    async (name) => {
      const error = await rejectionOf(
        findOnPath([name], { Path: 'C:\\npm' }, 'win32', new MemoryFileSystem(true)),
      );
      expect(error.code).toBe('AWM-VAL-001');
      expect(error.details).toEqual({ field: 'name', reason: 'not-a-file-name' });
    },
  );
});

describe('findOnPath with POSIX rules', () => {
  it('does not apply PATHEXT and allows backslashes in names', async () => {
    const fs = new MemoryFileSystem(false, { '/opt/bin/odd\\name': file });
    await expect(
      findOnPath(['odd\\name'], { PATH: '/opt/bin', PATHEXT: '.EXE' }, 'linux', fs),
    ).resolves.toBe('/opt/bin/odd\\name');
  });

  it('rejects names containing a slash', async () => {
    const error = await rejectionOf(
      findOnPath(['bin/claude'], { PATH: '/opt' }, 'linux', new MemoryFileSystem(false)),
    );
    expect(error.code).toBe('AWM-VAL-001');
  });

  it('reads PATH case-sensitively', async () => {
    const fs = new MemoryFileSystem(false, { '/opt/bin/claude': file });
    await expect(
      findOnPath(['claude'], { Path: '/opt/bin' }, 'linux', fs),
    ).resolves.toBeUndefined();
    expect(fs.probed).toEqual([]);
  });
});
