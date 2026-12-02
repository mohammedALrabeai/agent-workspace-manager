/**
 * Security: links are never followed implicitly. removeLink never deletes the target's contents,
 * copyFile/copyDir never read through links (a link to a credential file must not leak into a backup)
 * and never write through links in the destination, and reads are bounded so a huge or growing file
 * cannot exhaust memory.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../../../src/infrastructure/fs/node-file-system';
import {
  expectAwmError,
  isWindowsHost,
  linkDirectory,
  readFile,
  useTempDir,
  writeFile,
} from '../../unit/infrastructure/fs/fs-test-support';

const posixIt = it.skipIf(isWindowsHost);
const nfs = new NodeFileSystem();
const tmp = useTempDir('awm-sec-links-');
const SECRET = 'oauth-refresh-material-that-must-never-be-copied';

/** Recursively collects file contents under `dir` (links are not followed). */
function allFileContents(dir: string): string[] {
  const contents: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) contents.push(...allFileContents(full));
    else if (entry.isFile()) contents.push(fs.readFileSync(full, 'utf8'));
  }
  return contents;
}

function makeStore(): string {
  const store = path.join(tmp(), 'store');
  writeFile(path.join(store, 'a.jsonl'), 'session a');
  writeFile(path.join(store, 'nested', 'b.jsonl'), 'session b');
  return store;
}

describe('removeLink never deletes target contents', () => {
  it.each(['linux', 'darwin', 'win32'] as const)(
    'keeps every file of the target (%s rules)',
    async (platform) => {
      const store = makeStore();
      linkDirectory(store, path.join(tmp(), 'project-link'));
      await new NodeFileSystem({ platform }).removeLink(path.join(tmp(), 'project-link'));
      expect(fs.existsSync(path.join(tmp(), 'project-link'))).toBe(false);
      expect(readFile(path.join(store, 'a.jsonl'))).toBe('session a');
      expect(readFile(path.join(store, 'nested', 'b.jsonl'))).toBe('session b');
    },
  );

  it('refuses real directories and files instead of deleting them', async () => {
    const store = makeStore();
    await expectAwmError(nfs.removeLink(store), 'AWM-VAL-001');
    await expectAwmError(nfs.removeLink(path.join(store, 'a.jsonl')), 'AWM-VAL-001');
    expect(readFile(path.join(store, 'nested', 'b.jsonl'))).toBe('session b');
  });

  it('removeOwned removes a link inside an owned root but never the shared store behind it', async () => {
    const store = makeStore();
    const accountProjects = path.join(tmp(), 'account', 'projects');
    fs.mkdirSync(accountProjects, { recursive: true });
    linkDirectory(store, path.join(accountProjects, 'encoded-project'));
    await nfs.removeOwned(path.join(accountProjects, 'encoded-project'), {
      roots: [path.join(tmp(), 'account')],
    });
    expect(fs.readdirSync(accountProjects)).toEqual([]);
    expect(readFile(path.join(store, 'a.jsonl'))).toBe('session a');
  });
});

describe('copying never follows links', () => {
  posixIt('copyFile refuses a link to a credential file', async () => {
    writeFile(path.join(tmp(), 'secrets', '.credentials.json'), SECRET);
    fs.symlinkSync(
      path.join(tmp(), 'secrets', '.credentials.json'),
      path.join(tmp(), 'innocent.json'),
    );
    await expectAwmError(
      nfs.copyFile(path.join(tmp(), 'innocent.json'), path.join(tmp(), 'copy.json')),
      'AWM-FS-005',
    );
    expect(fs.existsSync(path.join(tmp(), 'copy.json'))).toBe(false);
  });

  it('copyFile refuses a directory link source', async () => {
    const store = makeStore();
    linkDirectory(store, path.join(tmp(), 'dir-link'));
    await expectAwmError(
      nfs.copyFile(path.join(tmp(), 'dir-link'), path.join(tmp(), 'copy')),
      'AWM-FS-005',
    );
    expect(fs.existsSync(path.join(tmp(), 'copy'))).toBe(false);
  });

  posixIt('copyFile never overwrites through a link destination', async () => {
    writeFile(path.join(tmp(), 'victim', 'authorized_keys'), 'original');
    writeFile(path.join(tmp(), 'payload.txt'), 'attacker');
    fs.symlinkSync(path.join(tmp(), 'victim', 'authorized_keys'), path.join(tmp(), 'trap'));
    await expectAwmError(
      nfs.copyFile(path.join(tmp(), 'payload.txt'), path.join(tmp(), 'trap'), true),
      'AWM-FS-005',
    );
    await expectAwmError(
      nfs.copyFile(path.join(tmp(), 'payload.txt'), path.join(tmp(), 'trap')),
      'AWM-FS-010',
    );
    expect(readFile(path.join(tmp(), 'victim', 'authorized_keys'))).toBe('original');
  });

  it('copyDir copies no byte reachable only through a link', async () => {
    const source = path.join(tmp(), 'config');
    writeFile(path.join(tmp(), 'secrets', 'token.txt'), SECRET);
    writeFile(path.join(source, 'projects', 'p1', 'session.jsonl'), 'history');
    linkDirectory(path.join(tmp(), 'secrets'), path.join(source, 'projects', 'p1', 'escape'));
    linkDirectory(path.join(tmp(), 'secrets'), path.join(source, 'top-escape'));
    if (!isWindowsHost) {
      fs.symlinkSync(
        path.join(tmp(), 'secrets', 'token.txt'),
        path.join(source, 'projects', 'token-link.txt'),
      );
    }
    const destination = path.join(tmp(), 'backup');
    const report = await nfs.copyDir(source, destination);
    const expectedSkips = ['link:projects/p1/escape', 'link:top-escape'];
    if (!isWindowsHost) expectedSkips.splice(1, 0, 'link:projects/token-link.txt');
    expect(report.skipped).toEqual(expectedSkips);
    expect(report.filesCopied).toBe(1);
    expect(allFileContents(destination)).toEqual(['history']);
    expect(allFileContents(destination).join('')).not.toContain(SECRET);
  });

  it('copyDir refuses link roots on either side', async () => {
    const store = makeStore();
    fs.mkdirSync(path.join(tmp(), 'elsewhere'));
    linkDirectory(store, path.join(tmp(), 'source-link'));
    linkDirectory(path.join(tmp(), 'elsewhere'), path.join(tmp(), 'destination-link'));
    await expectAwmError(
      nfs.copyDir(path.join(tmp(), 'source-link'), path.join(tmp(), 'out')),
      'AWM-FS-005',
    );
    await expectAwmError(nfs.copyDir(store, path.join(tmp(), 'destination-link')), 'AWM-FS-005');
    expect(fs.readdirSync(path.join(tmp(), 'elsewhere'))).toEqual([]);
    expect(fs.existsSync(path.join(tmp(), 'out'))).toBe(false);
  });

  it('copyDir never writes through a link inside the destination', async () => {
    const source = makeStore();
    const destination = path.join(tmp(), 'backup');
    fs.mkdirSync(path.join(tmp(), 'victim'));
    fs.mkdirSync(destination);
    linkDirectory(path.join(tmp(), 'victim'), path.join(destination, 'nested'));
    const report = await nfs.copyDir(source, destination, { noOverwrite: false });
    expect(report.skipped).toEqual(['exists:nested']);
    expect(fs.readdirSync(path.join(tmp(), 'victim'))).toEqual([]);
  });
});

describe('writes never go through links', () => {
  posixIt(
    'writeTextAtomic replaces a link at the destination instead of writing into its target',
    async () => {
      writeFile(path.join(tmp(), 'victim.txt'), 'original');
      fs.symlinkSync(path.join(tmp(), 'victim.txt'), path.join(tmp(), 'state.json'));
      await nfs.writeTextAtomic(path.join(tmp(), 'state.json'), 'new state');
      expect(fs.lstatSync(path.join(tmp(), 'state.json')).isFile()).toBe(true);
      expect(readFile(path.join(tmp(), 'state.json'))).toBe('new state');
      expect(readFile(path.join(tmp(), 'victim.txt'))).toBe('original');
    },
  );

  it('createDirectoryLink never replaces an existing project directory', async () => {
    const store = makeStore();
    writeFile(path.join(tmp(), 'project', 'local.jsonl'), 'local history');
    await expectAwmError(nfs.createDirectoryLink(store, path.join(tmp(), 'project')), 'AWM-FS-010');
    expect(readFile(path.join(tmp(), 'project', 'local.jsonl'))).toBe('local history');
  });
});

describe('bounded reads', () => {
  it('readText refuses files above the cap instead of loading them', async () => {
    const file = path.join(tmp(), 'huge.jsonl');
    writeFile(file, Buffer.alloc(1024 * 1024, 0x7b));
    await expectAwmError(nfs.readText(file, { maxBytes: 1024 }), 'AWM-FS-008');
    fs.truncateSync(file, 5 * 1024 * 1024 + 1);
    await expectAwmError(nfs.readText(file), 'AWM-FS-008');
  });

  it('readRange never returns more than the requested length', async () => {
    const file = path.join(tmp(), 'session.jsonl');
    writeFile(file, Buffer.alloc(512 * 1024, 0x61));
    for (const [position, length] of [
      [0, 1],
      [100, 4096],
      [512 * 1024 - 10, 4096],
      [0, 512 * 1024 + 1000],
    ] as const) {
      const chunk = await nfs.readRange(file, position, length);
      expect(chunk.length).toBeLessThanOrEqual(length);
      expect(chunk.length).toBe(Math.min(length, Math.max(0, 512 * 1024 - position)));
    }
  });
});
