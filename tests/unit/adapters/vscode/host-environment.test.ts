import { describe, expect, it } from 'vitest';
import { ProcessHostEnvironment } from '../../../../src/adapters/vscode/host-environment';

describe('ProcessHostEnvironment', () => {
  it('keeps a frozen snapshot of the string values taken at construction', () => {
    const source: Record<string, string | undefined> = {
      PATH: '/usr/bin',
      HOME: '/home/dev',
      GONE: undefined,
    };
    const host = new ProcessHostEnvironment(source, 'linux');
    source.PATH = '/changed';
    source.ADDED = 'later';

    const snapshot = host.snapshot();
    expect(snapshot).toEqual({ PATH: '/usr/bin', HOME: '/home/dev' });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.getPrototypeOf(snapshot)).toBeNull();
    expect(host.get('PATH')).toBe('/usr/bin');
    expect(host.get('ADDED')).toBeUndefined();
    expect(host.get('GONE')).toBeUndefined();
    expect(() => {
      (snapshot as Record<string, string>).PATH = '/mutated';
    }).toThrow(TypeError);
  });

  it('looks names up exactly on POSIX and case-insensitively on Windows', () => {
    const posix = new ProcessHostEnvironment({ Path: '/a' }, 'darwin');
    expect(posix.get('Path')).toBe('/a');
    expect(posix.get('PATH')).toBeUndefined();

    const windows = new ProcessHostEnvironment({ Path: 'C:\\Windows' }, 'win32');
    expect(windows.get('PATH')).toBe('C:\\Windows');
    expect(windows.get('path')).toBe('C:\\Windows');
    expect(windows.get('OTHER')).toBeUndefined();
  });

  it('treats a variable named __proto__ as data', () => {
    const source = JSON.parse('{"__proto__":"x"}') as Record<string, string>;
    const host = new ProcessHostEnvironment(source, 'linux');
    expect(host.get('__proto__')).toBe('x');
    expect(host.get('constructor')).toBeUndefined();
  });

  it('snapshots the extension host process environment by default', () => {
    const host = new ProcessHostEnvironment();
    expect(host.get('PATH')).toBe(process.env.PATH);
    expect(Object.keys(host.snapshot()).length).toBeGreaterThan(0);
  });
});
