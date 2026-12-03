import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

import { createSecretRules, scanText } from '../../../scripts/lib/secret-rules.mjs';
import {
  entryNameProblem,
  isAllowedEntry,
  verifyVsix,
  VSIX_ALLOWED_FILES,
  VSIX_REQUIRED_FILES,
  type VsixProblem,
} from '../../../scripts/lib/vsix-verifier.mjs';
import { crc32, readZipEntries, ZipError } from '../../../scripts/lib/zip-reader.mjs';
import { createTempDir, type TempDir } from '../../support/fakes';

const VERIFY_SCRIPT = fileURLToPath(new URL('../../../scripts/verify-vsix.mjs', import.meta.url));

// Synthetic values, assembled at run time so that no line of this file has the shape it tests for.
const FAKE_API_KEY = `sk-ant-api03-${'A'.repeat(24)}`; // secret-scan:allow (synthetic key shape for the verifier test)
const FAKE_USER = 'zaphod';
const FAKE_HOME = ['', 'Users', FAKE_USER].join('/'); // secret-scan:allow (synthetic home folder)
const FAKE_PERSONAL_PATH = `${FAKE_HOME}/project/`; // secret-scan:allow (synthetic personal path)
const BIDI_OVERRIDE = String.fromCodePoint(0x202e);
const BELL = String.fromCodePoint(0x07);
/** No current-user rules: the results must not depend on who runs the tests. */
const NEUTRAL = { identity: { username: '', homeDir: '' } };

type Method = 'stored' | 'deflated';

interface ZipFile {
  readonly name: string;
  readonly data: string | Buffer;
  readonly method?: Method;
  /** Header fields written instead of the real ones (to build damaged archives). */
  readonly tamper?: {
    readonly crc?: number;
    readonly size?: number;
    readonly method?: number;
    readonly flags?: number;
    readonly localName?: string;
  };
}

const UTF8_NAMES = 0x0800;

/** Writes a single-disk ZIP: local header + data per file, central directory, end record. */
function buildZip(files: readonly ZipFile[], comment = ''): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const content = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const deflated = file.method === 'deflated';
    const data = deflated ? deflateRawSync(content) : content;
    const name = Buffer.from(file.name, 'utf8');
    const localName = Buffer.from(file.tamper?.localName ?? file.name, 'utf8');
    const method = file.tamper?.method ?? (deflated ? 8 : 0);
    const flags = file.tamper?.flags ?? UTF8_NAMES;
    const crc = file.tamper?.crc ?? crc32(content);
    const size = file.tamper?.size ?? content.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(localName.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);

    locals.push(local, localName, data);
    centrals.push(central, name);
    offset += local.length + localName.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const commentBytes = Buffer.from(comment, 'utf8');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(commentBytes.length, 20);
  return Buffer.concat([...locals, directory, end, commentBytes]);
}

/** The smallest package the verifier accepts; `extra` adds or replaces entries (by name). */
function vsixFiles(extra: readonly ZipFile[] = []): ZipFile[] {
  const base: ZipFile[] = [
    { name: 'extension.vsixmanifest', data: '<PackageManifest/>\n', method: 'deflated' },
    { name: '[Content_Types].xml', data: '<Types/>\n' },
    { name: 'extension/package.json', data: '{ "name": "agent-workspace-manager" }\n' },
    {
      name: 'extension/dist/extension.js',
      data: '"use strict";\nexports.activate = () => undefined;\n',
      method: 'deflated',
    },
  ];
  const replaced = new Set(extra.map((file) => file.name));
  return [...base.filter((file) => !replaced.has(file.name)), ...extra];
}

function problemsOf(files: readonly ZipFile[], options = NEUTRAL): readonly VsixProblem[] {
  return verifyVsix(buildZip(files), options).problems;
}

describe('zip reader', () => {
  it('computes CRC-32 like ZIP does', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });

  it('lists stored and deflated entries and returns their content', () => {
    const repeated = 'deflate me '.repeat(200);
    const archive = buildZip([
      { name: 'stored.txt', data: 'plain content' },
      { name: 'folder/deflated.txt', data: repeated, method: 'deflated' },
      { name: 'folder/عربي.txt', data: 'unicode name' },
      { name: 'empty/', data: '' },
    ]);
    const entries = readZipEntries(archive);

    expect(entries.map((entry) => entry.name)).toEqual([
      'stored.txt',
      'folder/deflated.txt',
      'folder/عربي.txt',
      'empty/',
    ]);
    expect(entries.map((entry) => entry.method)).toEqual([0, 8, 0, 0]);
    expect(entries.map((entry) => entry.isDirectory)).toEqual([false, false, false, true]);
    expect(entries[0]?.read().toString('utf8')).toBe('plain content');
    expect(entries[1]?.size).toBe(Buffer.byteLength(repeated));
    expect(entries[1]?.compressedSize).toBeLessThan(Buffer.byteLength(repeated));
    expect(entries[1]?.read().toString('utf8')).toBe(repeated);
    expect(entries[2]?.read().toString('utf8')).toBe('unicode name');
  });

  it('finds the directory behind an archive comment and reads an empty archive', () => {
    const archive = buildZip([{ name: 'a.txt', data: 'a' }], 'packaged by a test');
    expect(readZipEntries(archive).map((entry) => entry.name)).toEqual(['a.txt']);
    expect(readZipEntries(buildZip([]))).toEqual([]);
  });

  it('rejects data that is not a ZIP archive', () => {
    expect(() => readZipEntries(Buffer.from('not a zip'))).toThrow(ZipError);
    expect(() => readZipEntries(Buffer.alloc(64, 0x20))).toThrow(/end of the central directory/);
    const truncated = buildZip([{ name: 'a.txt', data: 'content' }]).subarray(0, -5);
    expect(() => readZipEntries(truncated)).toThrow(ZipError);
  });

  it('refuses ZIP64 and multi-disk archives instead of guessing', () => {
    const zip64 = buildZip([{ name: 'a.txt', data: 'a' }]);
    zip64.writeUInt32LE(0xffffffff, zip64.length - 22 + 16);
    expect(() => readZipEntries(zip64)).toThrow(/ZIP64/);

    const multiDisk = buildZip([{ name: 'a.txt', data: 'a' }]);
    multiDisk.writeUInt16LE(1, multiDisk.length - 22 + 4);
    expect(() => readZipEntries(multiDisk)).toThrow(/multi-disk/);
  });

  it.each([
    ['a wrong checksum', { crc: 0x12345678 }, /checksum/],
    ['a wrong size', { size: 3 }, /size does not match/],
    ['an unknown compression method', { method: 12 }, /unsupported compression method 12/],
    ['encryption', { flags: UTF8_NAMES | 0x0001 }, /encrypted/],
    ['a local header naming another file', { localName: 'b.txt' }, /names another file/],
  ])('reports %s when the entry is read', (_what, tamper, message) => {
    const entries = readZipEntries(buildZip([{ name: 'a.txt', data: 'content', tamper }]));
    expect(entries).toHaveLength(1);
    expect(() => entries[0]?.read()).toThrow(message);
  });

  it('reports deflated data that cannot be inflated', () => {
    const entries = readZipEntries(
      buildZip([
        { name: 'a.txt', data: Buffer.from([0xff, 0xff, 0xff, 0xff]), tamper: { method: 8 } },
      ]),
    );
    expect(() => entries[0]?.read()).toThrow(/cannot be inflated/);
  });
});

describe('VSIX allow-list', () => {
  it('accepts every listed file and the content of the resource folders', () => {
    for (const name of VSIX_ALLOWED_FILES) expect(isAllowedEntry(name), name).toBe(true);
    for (const name of [
      'extension/resources/icons/icon.png',
      'extension/resources/icons/dark/account.svg',
      'extension/resources/walkthrough/add-account.md',
      'extension/',
      'extension/resources/',
      'extension/resources/icons/',
      'extension/resources/icons/dark/',
      'extension/l10n/',
    ]) {
      expect(isAllowedEntry(name), name).toBe(true);
    }
  });

  it('accepts both l10n bundles and nothing else from the l10n folder', () => {
    expect(isAllowedEntry('extension/l10n/bundle.l10n.json')).toBe(true);
    expect(isAllowedEntry('extension/l10n/bundle.l10n.ar.json')).toBe(true);
    expect(isAllowedEntry('extension/l10n/bundle.l10n.fr.json')).toBe(false);
  });

  it.each([
    'extension/src/extension.ts',
    'extension/dist/extension.js.map',
    'extension/dist/other.js',
    'extension/node_modules/left-pad/index.js',
    'extension/tests/fixtures/fake-claude/claude',
    'extension/.env',
    'extension/.claude.json',
    'extension/resources/other/logo.png',
    'extension/resources/icons',
    'extension/package.nls.fr.json',
    'extension/readme.MD',
    'package.json',
    'extension/docs/',
    'other/',
  ])('rejects %s', (name) => {
    expect(isAllowedEntry(name)).toBe(false);
  });

  it.each([
    ['a ".." segment', 'extension/resources/icons/../../package.json', /"\.\."/],
    ['a "." segment', 'extension/./package.json', /"\."/],
    ['an empty segment', 'extension//package.json', /empty/],
    ['a leading slash', '/extension/package.json', /absolute/],
    ['a drive letter', 'C:/extension/package.json', /absolute/],
    ['a backslash', 'extension\\package.json', /backslash/],
    ['a bidi override', `extension/resources/icons/a${BIDI_OVERRIDE}gnp.js`, /bidirectional/],
    ['a control character', `extension/resources/icons/a${BELL}.png`, /control/],
    ['no name', '', /empty name/],
  ])('treats a name with %s as unsafe', (_what, name, reason) => {
    expect(entryNameProblem(name)).toMatch(reason);
    expect(isAllowedEntry(name)).toBe(false);
  });

  it('has no problem with ordinary names', () => {
    expect(entryNameProblem('extension/package.json')).toBeUndefined();
    expect(entryNameProblem('[Content_Types].xml')).toBeUndefined();
    expect(entryNameProblem('extension/resources/icons/')).toBeUndefined();
  });
});

describe('verifyVsix', () => {
  it('accepts a minimal package and reports its entries and total size', () => {
    const files = vsixFiles([
      { name: 'extension/readme.md', data: '# Agent Workspace Manager\n', method: 'deflated' },
      { name: 'extension/LICENSE.txt', data: 'MIT\n' },
      { name: 'extension/l10n/bundle.l10n.ar.json', data: '{}\n' },
      { name: 'extension/resources/icons/icon.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
    ]);
    const report = verifyVsix(buildZip(files), NEUTRAL);

    expect(report.problems).toEqual([]);
    expect(report.entries.map((entry) => entry.name)).toEqual(files.map((file) => file.name));
    expect(report.totalSize).toBe(
      files.reduce((sum, file) => sum + Buffer.byteLength(file.data), 0),
    );
  });

  it('fails for an entry outside the allow-list', () => {
    const problems = problemsOf(
      vsixFiles([
        { name: 'extension/src/extension.ts', data: 'export {};\n' },
        { name: 'extension/dist/extension.js.map', data: '{}\n' },
      ]),
    );
    expect(problems).toEqual([
      {
        kind: 'not-allowed',
        entry: 'extension/src/extension.ts',
        message: 'not on the allow-list',
      },
      {
        kind: 'not-allowed',
        entry: 'extension/dist/extension.js.map',
        message: 'not on the allow-list',
      },
    ]);
  });

  it('fails for a path that escapes an allowed folder', () => {
    const problems = problemsOf(
      vsixFiles([{ name: 'extension/resources/icons/../../../evil.js', data: 'evil();\n' }]),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      kind: 'unsafe-name',
      entry: 'extension/resources/icons/../../../evil.js',
    });
  });

  it('fails when a required entry is missing', () => {
    const files = vsixFiles().filter((file) => file.name !== 'extension/dist/extension.js');
    expect(problemsOf(files)).toEqual([
      {
        kind: 'missing',
        entry: 'extension/dist/extension.js',
        message: 'required entry is missing',
      },
    ]);
    expect(problemsOf([]).map((found) => found.entry)).toEqual([...VSIX_REQUIRED_FILES]);
  });

  it('fails for two entries with the same name', () => {
    const files = [...vsixFiles(), { name: 'extension/PACKAGE.json', data: '{}\n' }];
    const kinds = problemsOf(files).map((found) => `${found.kind}:${found.entry ?? ''}`);
    expect(kinds).toContain('duplicate:extension/PACKAGE.json');
  });

  it('fails for a planted secret in a deflated text entry and names the rule and the line', () => {
    const bundle = `"use strict";\nconst a = 1;\nconst key = "${FAKE_API_KEY}";\n`;
    const problems = problemsOf(
      vsixFiles([{ name: 'extension/dist/extension.js', data: bundle, method: 'deflated' }]),
    );
    expect(problems.map((found) => found.rule)).toEqual([
      'anthropic-api-key',
      'generic-anthropic-key',
    ]);
    expect(problems[0]).toMatchObject({
      kind: 'secret',
      entry: 'extension/dist/extension.js',
      line: 3,
      message: 'matches rule anthropic-api-key',
    });
  });

  it('does not honour the allow marker of the repository scan inside a package', () => {
    const line = `const key = "${FAKE_API_KEY}"; // secret-scan:allow (must not work in a package)`; // secret-scan:allow (test data)
    expect(scanText(line, createSecretRules(NEUTRAL.identity))).toEqual([]);
    const problems = problemsOf(
      vsixFiles([{ name: 'extension/dist/extension.js', data: `${line}\n` }]),
    );
    expect(problems.map((found) => found.rule)).toContain('anthropic-api-key');
  });

  it('fails for personal paths, bidirectional controls and control characters', () => {
    const readme = [
      '# Readme',
      `Open ${FAKE_PERSONAL_PATH}notes.txt`,
      `Reversed ${BIDI_OVERRIDE}text`,
      `Bell ${BELL}`,
      '',
    ].join('\n');
    const problems = problemsOf(vsixFiles([{ name: 'extension/readme.md', data: readme }]));
    expect(problems.map((found) => [found.line, found.rule])).toEqual([
      [2, 'macos-personal-path'],
      [3, 'bidi-control-character'],
      [4, 'control-character'],
    ]);
  });

  it("fails for the packaging user's name and home folder", () => {
    const manifest = `{ "name": "x", "builtAt": "${FAKE_HOME}/build" }\n`;
    const problems = verifyVsix(
      buildZip(vsixFiles([{ name: 'extension/package.json', data: manifest }])),
      { identity: { username: FAKE_USER, homeDir: FAKE_HOME } },
    ).problems;
    expect(problems.map((found) => found.rule)).toEqual([
      'macos-personal-path',
      'current-user-path',
      'current-home-dir',
    ]);
  });

  it('does not scan binary entries as text, but still checks that they can be read', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x07, 0x1b]);
    expect(
      problemsOf(vsixFiles([{ name: 'extension/resources/icons/icon.png', data: png }])),
    ).toEqual([]);
    const damaged = problemsOf(
      vsixFiles([{ name: 'extension/resources/icons/icon.png', data: png, tamper: { crc: 0x1 } }]),
    );
    expect(damaged).toHaveLength(1);
    expect(damaged[0]).toMatchObject({
      kind: 'archive',
      entry: 'extension/resources/icons/icon.png',
    });
  });

  it('reports a file that is not an archive as a problem instead of throwing', () => {
    const report = verifyVsix(Buffer.from('this is not a vsix'), NEUTRAL);
    expect(report.entries).toEqual([]);
    expect(report.totalSize).toBe(0);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]?.kind).toBe('archive');
  });
});

describe('scripts/verify-vsix.mjs', () => {
  let temp: TempDir | undefined;

  afterEach(async () => {
    await temp?.cleanup();
    temp = undefined;
  });

  interface CliResult {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
  }

  function runVerifier(args: readonly string[], cwd: string): Promise<CliResult> {
    return new Promise((resolve) => {
      execFile(process.execPath, [VERIFY_SCRIPT, ...args], { cwd }, (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1;
        resolve({ code, stdout, stderr });
      });
    });
  }

  it('prints the entries and exits with 0 for a clean package', async () => {
    temp = await createTempDir('awm-vsix-');
    const file = join(temp.path, 'clean.vsix');
    await writeFile(file, buildZip(vsixFiles()));

    const result = await runVerifier([file], temp.path);

    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('entries: 4, uncompressed: ');
    expect(result.stdout).toContain('extension/dist/extension.js');
    expect(result.stdout).toContain('verify-vsix: OK');
  });

  it('exits with 1 and names the entry for a package with a forbidden file and a secret', async () => {
    temp = await createTempDir('awm-vsix-');
    const file = join(temp.path, 'bad.vsix');
    await writeFile(
      file,
      buildZip(
        vsixFiles([
          { name: 'extension/.env', data: 'TOKEN=1\n' },
          { name: 'extension/dist/extension.js', data: `const key = "${FAKE_API_KEY}";\n` },
        ]),
      ),
    );

    const result = await runVerifier([file], temp.path);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('verify-vsix: FAILED');
    expect(result.stderr).toContain('[not-allowed] extension/.env');
    expect(result.stderr).toContain('[secret] extension/dist/extension.js:1');
    expect(result.stdout).not.toContain('verify-vsix: OK');
  });

  it('exits with 1 when the file does not exist or no file can be determined', async () => {
    temp = await createTempDir('awm-vsix-');

    const missing = await runVerifier([join(temp.path, 'missing.vsix')], temp.path);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('file not found');

    const noArgument = await runVerifier([], temp.path);
    expect(noArgument.code).toBe(1);
    expect(noArgument.stderr).toContain('usage:');
  });
});
