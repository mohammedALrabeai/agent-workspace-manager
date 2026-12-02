/**
 * Security: removeOwned must never delete anything outside the extension's owned roots - not through
 * "../" traversal, not through links inside a root, not when a root itself was replaced by a link, and
 * not through string-prefix look-alikes ("/owned" vs "/owned-evil"). Every test checks that the
 * victim data outside the root is byte-for-byte intact afterwards.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import {
  expectAwmError,
  isWindowsHost,
  linkDirectory,
  readFile,
  useTempDir,
  writeFile,
} from '../../unit/infrastructure/fs/fs-test-support';

const nfs = new NodeFileSystem();
const tmp = useTempDir('awm-sec-owned-');
const sep = path.sep;

let root: string;
let outside: string;
let owned: { roots: string[] };

/** Every file under `dir` with its content (links listed, never followed). */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string, rel: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const key = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) out[key] = `<link>`;
      else if (entry.isDirectory()) walk(full, key);
      else out[key] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir, '');
  return out;
}

beforeEach(() => {
  root = path.join(tmp(), 'owned');
  outside = path.join(tmp(), 'outside');
  owned = { roots: [root] };
  writeFile(path.join(root, 'backup-1', 'manifest.json'), '{}');
  writeFile(path.join(outside, 'secret.txt'), 'user data');
  writeFile(path.join(outside, 'projects', 'session.jsonl'), '{"type":"user"}');
});

describe('path traversal', () => {
  it.each([
    [`owned${sep}..${sep}outside${sep}secret.txt`],
    [`owned${sep}backup-1${sep}..${sep}..${sep}outside`],
    [`owned${sep}.${sep}..${sep}outside${sep}projects`],
    [`owned${sep}..`],
    [`owned${sep}backup-1${sep}..`],
    [`owned${sep}.`],
  ])('refuses %s with AWM-FS-004', async (relative) => {
    const before = snapshot(tmp());
    await expectAwmError(nfs.removeOwned(`${tmp()}${sep}${relative}`, owned), 'AWM-FS-004');
    expect(snapshot(tmp())).toEqual(before);
  });

  it('accepts traversal that stays inside the root', async () => {
    writeFile(path.join(root, 'backup-2', 'x.txt'), 'x');
    await nfs.removeOwned(`${root}${sep}backup-1${sep}..${sep}backup-2`, owned);
    expect(fs.readdirSync(root)).toEqual(['backup-1']);
  });
});

describe('the root itself and paths outside', () => {
  it.each([
    ['the root', () => root],
    ['the root with a trailing separator', () => `${root}${sep}`],
    ['the parent of the root', () => tmp()],
    ['a sibling directory', () => outside],
    ['a file next to the root', () => path.join(outside, 'secret.txt')],
    ['the file-system root', () => path.parse(tmp()).root],
  ])('refuses %s', async (_label, target) => {
    const before = snapshot(tmp());
    await expectAwmError(nfs.removeOwned(target(), owned), 'AWM-FS-004');
    expect(snapshot(tmp())).toEqual(before);
  });
});

describe('string-prefix look-alikes', () => {
  it.each(['owned-evil', 'owned2', 'owned.bak', 'ownedfile.txt'])(
    'treats %s as outside the root',
    async (name) => {
      writeFile(path.join(tmp(), name, 'victim.txt'), 'victim');
      const before = snapshot(tmp());
      await expectAwmError(
        nfs.removeOwned(path.join(tmp(), name, 'victim.txt'), owned),
        'AWM-FS-004',
      );
      await expectAwmError(nfs.removeOwned(path.join(tmp(), name), owned), 'AWM-FS-004');
      expect(snapshot(tmp())).toEqual(before);
    },
  );
});

describe('symlink escapes', () => {
  beforeEach(() => {
    linkDirectory(outside, path.join(root, 'escape'));
  });

  it('removes a link that points outside as a link, never its target', async () => {
    const before = snapshot(outside);
    await nfs.removeOwned(path.join(root, 'escape'), owned);
    expect(fs.existsSync(path.join(root, 'escape'))).toBe(false);
    expect(snapshot(outside)).toEqual(before);
  });

  it.each([
    ['a file through the link', ['escape', 'secret.txt']],
    ['a directory through the link', ['escape', 'projects']],
    ['a nested file through the link', ['escape', 'projects', 'session.jsonl']],
  ])('refuses %s', async (_label, segments) => {
    const before = snapshot(outside);
    await expectAwmError(nfs.removeOwned(path.join(root, ...segments), owned), 'AWM-FS-004');
    expect(snapshot(outside)).toEqual(before);
  });

  it('does not follow nested links when removing a tree', async () => {
    linkDirectory(outside, path.join(root, 'backup-1', 'deep-escape'));
    const before = snapshot(outside);
    await nfs.removeOwned(path.join(root, 'backup-1'), owned);
    expect(fs.readdirSync(root)).toEqual(['escape']);
    expect(snapshot(outside)).toEqual(before);
  });

  it('does nothing through a dangling link whose target could appear later', async () => {
    linkDirectory(path.join(tmp(), 'not-yet'), path.join(root, 'dangling'));
    await nfs.removeOwned(path.join(root, 'dangling', 'x.txt'), owned);
    expect(fs.existsSync(path.join(tmp(), 'not-yet'))).toBe(false);
    expect(fs.lstatSync(path.join(root, 'dangling')).isSymbolicLink()).toBe(true);
  });

  it('refuses an owned root that has been replaced by a link', async () => {
    const hijacked = path.join(tmp(), 'hijacked-root');
    linkDirectory(outside, hijacked);
    const before = snapshot(outside);
    for (const roots of [[hijacked], [root, hijacked]]) {
      const error = await expectAwmError(
        nfs.removeOwned(path.join(hijacked, 'secret.txt'), { roots }),
        'AWM-FS-005',
      );
      expect(error.details.reason).toBe('owned-root-is-link');
    }
    expect(snapshot(outside)).toEqual(before);
  });

  it('still works when an ancestor of the root is a link (canonical comparison on both sides)', async () => {
    linkDirectory(tmp(), path.join(outside, 'alias-of-tmp'));
    const aliasRoot = path.join(outside, 'alias-of-tmp', 'owned');
    await nfs.removeOwned(path.join(aliasRoot, 'backup-1'), { roots: [aliasRoot] });
    expect(fs.readdirSync(root)).toEqual(['escape']);
    await expectAwmError(
      nfs.removeOwned(path.join(outside, 'alias-of-tmp', 'outside', 'secret.txt'), {
        roots: [aliasRoot],
      }),
      'AWM-FS-004',
    );
    expect(readFile(path.join(outside, 'secret.txt'))).toBe('user data');
  });
});

describe('hard links', () => {
  it.skipIf(isWindowsHost)(
    'removing a hard link inside the root keeps the outside file',
    async () => {
      fs.linkSync(path.join(outside, 'secret.txt'), path.join(root, 'hardlink.txt'));
      await nfs.removeOwned(path.join(root, 'hardlink.txt'), owned);
      expect(fs.existsSync(path.join(root, 'hardlink.txt'))).toBe(false);
      expect(readFile(path.join(outside, 'secret.txt'))).toBe('user data');
    },
  );
});
