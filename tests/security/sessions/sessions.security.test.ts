/**
 * Security of the sessions module (ADR-0011, HISTORY_SHARING_SPECIFICATION.md §3-§7, threat model):
 *  - links/junctions below projects/ are never followed (listing, planning, copying);
 *  - credential-like files never travel with a copy and never land in its backup;
 *  - untrusted workspaces cannot import anything;
 *  - the source account's files are never modified (hash and mtime before/after);
 *  - a fork always carries --fork-session and the absolute source transcript as one argument;
 *  - restricted (limited-retention) sessions are never imported, revoked grants are honoured;
 *  - forged summaries cannot point the services at files outside the account's own folder;
 *  - prompts, titles and paths never reach the log.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { encodeProjectDirName } from '../../../src/adapters/claude/storage';
import { AwmError } from '../../../src/core/errors';
import type { SessionSummary } from '../../../src/domain/session';
import type { SessionListResult } from '../../../src/modules/sessions';
import { INSPECTION_CHUNK_BYTES } from '../../../src/modules/sessions/source-inspection';
import {
  TranscriptBuilder,
  createSessionSidecarDirs,
  testUuid,
  typicalSession,
} from '../../fixtures/transcripts/builder';
import { expectAwmError } from '../../fixtures/transcripts/support';
import { HOST_CLAUDE_EXECUTABLE } from '../../support/fakes';
import {
  SessionHarness,
  type WrittenSession,
} from '../../unit/modules/sessions/support/session-harness';

const isWindows = process.platform === 'win32';
const linkType = isWindows ? 'junction' : 'dir';
const LEAK = 'LEAKED-FROM-ANOTHER-ACCOUNT';
const SECRET = 'SYNTHETIC-SECRET-MUST-NOT-BE-COPIED';
const PROMPT_MARKER = 'PROMPT-MARKER-NEVER-LOGGED';

let h: SessionHarness;
let app: string;

beforeEach(async () => {
  h = await SessionHarness.create();
  app = await h.folder('app');
  h.open(app);
  await h.share(app, h.a, h.b);
});

afterEach(async () => {
  await h.cleanup();
});

/** Relative path -> "sha256 mtimeMs" of every entry below `root` (links recorded, never followed). */
async function fingerprint(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = path.join(dir, entry.name);
      const relative = `${prefix}${entry.name}`;
      if (entry.isSymbolicLink()) result[relative] = 'link';
      else if (entry.isDirectory()) {
        result[`${relative}/`] = 'dir';
        await walk(full, `${relative}/`);
      } else {
        const digest = createHash('sha256')
          .update(await readFile(full))
          .digest('hex');
        result[relative] = `${digest} ${(await stat(full)).mtimeMs}`;
      }
    }
  };
  await walk(root, '');
  return result;
}

function listing(): Promise<SessionListResult> {
  h.catalog.invalidate();
  return h.catalog.list({ workspaceFolders: [app], accountIds: [h.a.id, h.b.id] });
}

function display(file: string): string {
  return h.platform.paths.toDisplayPath(file);
}

function readsOf(file: string): number {
  return h.fs.callsTo('readRange').filter((args) => args[0] === file).length;
}

async function sessionOfB(): Promise<WrittenSession> {
  return h.write(h.b, typicalSession(testUuid(9), { cwd: app }).customTitle(LEAK));
}

describe('links below projects/ are never followed', () => {
  it('reports a project folder that links into another account and lists nothing from it', async () => {
    const target = await sessionOfB();
    await mkdir(h.projectsDir(h.a), { recursive: true });
    const linked = path.join(h.projectsDir(h.a), encodeProjectDirName(app));
    await symlink(target.projectDir, linked, linkType);
    const result = await h.catalog.list({ workspaceFolders: [app], accountIds: [h.a.id] });
    expect(result.sessions).toEqual([]);
    expect(result.anomalies).toEqual([display(linked)]);
    expect(JSON.stringify(result)).not.toContain(LEAK);
    expect(readsOf(target.file)).toBe(0);
  });

  it.skipIf(isWindows)('reports a transcript that links to another account’s file', async () => {
    const target = await sessionOfB();
    const own = await h.write(h.a, h.typical(1, app));
    const linked = path.join(own.projectDir, `${testUuid(9)}.jsonl`);
    await symlink(target.file, linked);
    const result = await h.catalog.list({ workspaceFolders: [app], accountIds: [h.a.id] });
    expect(result.sessions.map((s) => s.sessionId)).toEqual([own.sessionId]);
    expect(result.anomalies).toEqual([display(linked)]);
    expect(JSON.stringify(result)).not.toContain(LEAK);
    expect(readsOf(linked)).toBe(0);
  });

  it('reports a projects folder that is itself a link', async () => {
    const target = await sessionOfB();
    await symlink(h.projectsDir(h.b), h.projectsDir(h.a), linkType);
    const result = await h.catalog.list({ workspaceFolders: [app], accountIds: [h.a.id] });
    expect(result.sessions).toEqual([]);
    expect(result.anomalies).toEqual([display(h.projectsDir(h.a))]);
    expect(readsOf(target.file)).toBe(0);
  });

  it('refuses to plan an import of a transcript that was replaced by a link', async () => {
    const own = await h.write(h.a, h.typical(1, app));
    const summary = await h.summaryOf(own);
    const target = await sessionOfB();
    await h.remove(own.projectDir);
    await symlink(target.projectDir, own.projectDir, linkType);
    await expectAwmError(h.importService.plan(summary, h.b.id, 'copy'), 'AWM-FS-005');
    await expectAwmError(h.resume.planResume(summary, h.a.id), 'AWM-FS-005');
    expect(readsOf(target.file)).toBe(0);
  });

  it('copies neither linked sidecar folders nor links inside them', async () => {
    const own = await h.write(h.a, h.typical(1, app));
    const outside = path.join(h.root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'leak.txt'), LEAK);
    const sessionDir = path.join(own.projectDir, own.sessionId);
    await mkdir(sessionDir);
    await symlink(outside, path.join(sessionDir, 'subagents'), linkType);
    const [toolResults = ''] = await createSessionSidecarDirs(own.projectDir, own.sessionId, [
      'tool-results',
    ]);
    await symlink(outside, path.join(toolResults, 'linked-folder'), linkType);
    const plan = await h.importService.plan(await h.summaryOf(own), h.b.id, 'copy');
    expect(plan.copies.map((copy) => path.basename(copy.source))).toEqual([
      `${own.sessionId}.jsonl`,
      'tool-results',
    ]);
    await h.importService.execute(plan);
    const copiedSession = path.join(h.projectsDir(h.b), encodeProjectDirName(app), own.sessionId);
    expect(await fingerprint(copiedSession)).toEqual({
      'tool-results/': 'dir',
      'tool-results/synthetic-output.txt': expect.any(String),
    });
  });

  it('refuses a target projects folder that is a link and writes nothing through it', async () => {
    const own = await h.write(h.a, h.typical(1, app));
    const elsewhere = path.join(h.root, 'elsewhere');
    await mkdir(elsewhere);
    await symlink(elsewhere, h.projectsDir(h.b), linkType);
    await expectAwmError(
      h.importService.plan(await h.summaryOf(own, h.a), h.b.id, 'copy'),
      'AWM-FS-005',
    );
    expect(await readdir(elsewhere)).toEqual([]);
  });
});

describe('credential material never travels', () => {
  it('leaves credential-like files out of the copy and of the backup', async () => {
    const own = await h.write(h.a, h.typical(1, app));
    const [subagents = '', toolResults = ''] = await createSessionSidecarDirs(
      own.projectDir,
      own.sessionId,
    );
    for (const name of ['.credentials.json', 'oauth-state.json', 'api-token.txt']) {
      await writeFile(path.join(toolResults, name), SECRET);
    }
    await mkdir(path.join(subagents, 'secrets'));
    await writeFile(path.join(subagents, 'secrets', 'notes.txt'), SECRET);
    await writeFile(path.join(h.a.configDir, '.credentials.json'), SECRET);
    const existing = await h.write(h.b, h.typical(2, app));
    await writeFile(path.join(existing.projectDir, '.credentials.json'), SECRET);
    await writeFile(path.join(h.b.configDir, '.credentials.json'), SECRET);
    const credentialsBefore = await fingerprint(h.b.configDir);

    const result = await h.importService.execute(
      await h.importService.plan(await h.summaryOf(own, h.a), h.b.id, 'copy'),
    );
    const copiedSession = path.join(existing.projectDir, own.sessionId);
    const copied = await fingerprint(copiedSession);
    expect(Object.keys(copied).sort()).toEqual([
      'subagents/',
      'subagents/agent-synthetic.jsonl',
      'tool-results/',
      'tool-results/synthetic-output.txt',
    ]);
    const backup = await h.backup.get(result.backupId ?? '');
    expect(backup.files.map((file) => path.basename(file.originalPath))).toEqual([
      `${testUuid(2)}.jsonl`,
    ]);
    const backupTree = await fingerprint(path.join(h.dataRoot, 'backups'));
    for (const [name, value] of Object.entries(backupTree)) {
      expect(name).not.toContain('credentials');
      expect(value).not.toContain(SECRET);
    }
    const after = await fingerprint(h.b.configDir);
    for (const name of [
      '.credentials.json',
      `projects/${existing.projectDirName}/.credentials.json`,
    ]) {
      expect(after[name]).toBe(credentialsBefore[name]);
    }
  });
});

describe('untrusted workspaces', () => {
  it('cannot import: the plan is blocked and execute refuses before anything is written', async () => {
    const own = await h.write(h.a, h.typical(1, app));
    const summary = await h.summaryOf(own);
    const fork = await h.importService.plan(summary, h.b.id, 'fork');
    const copy = await h.importService.plan(summary, h.b.id, 'copy');
    h.trusted = false;
    expect((await h.importService.plan(summary, h.b.id, 'copy')).blockers).toContain(
      'untrusted-workspace',
    );
    const before = await fingerprint(h.b.configDir);
    await expectAwmError(h.importService.execute(fork), 'AWM-PERM-002');
    await expectAwmError(h.importService.execute(copy), 'AWM-PERM-002');
    expect(h.terminal.launched).toEqual([]);
    expect(await fingerprint(h.b.configDir)).toEqual(before);
    await expect(stat(path.join(h.dataRoot, 'backups'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.join(h.dataRoot, 'journals'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await h.registry.read()).importRecords).toEqual([]);
  });
});

describe('the source account is never modified', () => {
  it('keeps every source file byte-identical with its mtime through list, plan, fork, copy and rollback', async () => {
    const own = await h.write(h.a, h.typical(1, app));
    await createSessionSidecarDirs(own.projectDir, own.sessionId);
    const before = await fingerprint(h.a.configDir);

    await listing();
    const summary = await h.summaryOf(own);
    await h.resume.planResume(summary, h.a.id);
    await h.importService.execute(await h.importService.plan(summary, h.b.id, 'fork'));
    const copyPlan = await h.importService.plan(summary, h.b.id, 'copy');
    const copied = path.join(
      h.projectsDir(h.b),
      encodeProjectDirName(app),
      `${own.sessionId}.jsonl`,
    );
    // The copy is corrupted in transit: it is verified (and discarded) under its temporary name.
    h.fs.onCall('sha256File', (args) => writeFile(String(args[0]), 'corrupted'), {
      when: (args) => typeof args[0] === 'string' && args[0].endsWith('.awm-tmp'),
    });
    await expectAwmError(h.importService.execute(copyPlan), 'AWM-FS-009');
    await expect(stat(copied)).rejects.toMatchObject({ code: 'ENOENT' });
    await h.importService.execute(copyPlan);
    expect(await fingerprint(h.a.configDir)).toEqual(before);
  });
});

describe('fork command', () => {
  it('always runs --resume <absolute source transcript> --fork-session as the target account', async () => {
    const spaced = await h.folder('مجلد العميل', 'my app (v2)');
    h.open(spaced);
    await h.share(spaced, h.a, h.b);
    const own = await h.write(h.a, h.typical(1, spaced));
    const plan = await h.importService.plan(await h.summaryOf(own), h.b.id, 'fork');
    const spec = plan.forkSpec;
    if (spec === undefined) throw new Error('no fork spec');
    expect(spec.args).toEqual(['--resume', own.file, '--fork-session']);
    expect(path.isAbsolute(spec.args[1] ?? '')).toBe(true);
    expect(spec.env.CLAUDE_CONFIG_DIR).toBe(h.b.configDir);
    expect(spec.env.CLAUDE_CONFIG_DIR).not.toBe(h.a.configDir);
    expect(spec.executable).toBe(HOST_CLAUDE_EXECUTABLE);
    await h.importService.execute(plan);
    expect(h.terminal.launched[0]?.spec.args).toContain('--fork-session');
    const sameAccount = await h.importService.plan(await h.summaryOf(own), h.a.id, 'fork');
    expect(sameAccount.forkSpec).toBeUndefined();
  });
});

describe('restricted sessions and grants', () => {
  it('never imports sessions with a limited-retention marker, even if a later owner record lacks it', async () => {
    const builder = new TranscriptBuilder({ sessionId: testUuid(1), cwd: app })
      .sessionOwner({
        accountUuid: testUuid(1, '0a100000'),
        organizationUuid: testUuid(1, '0a900000'),
        restricted: ['ldr'],
      })
      .user('q')
      .assistant('a')
      .sessionOwner({
        accountUuid: testUuid(1, '0a100000'),
        organizationUuid: testUuid(1, '0a900000'),
      });
    const own = await h.write(h.a, builder);
    const summary = await h.summaryOf(own);
    for (const method of ['fork', 'copy'] as const) {
      const plan = await h.importService.plan(summary, h.b.id, method);
      expect(plan.blockers).toEqual(['restricted-session']);
      await expectAwmError(h.importService.execute(plan), 'AWM-SES-006');
    }
    expect(h.terminal.launched).toEqual([]);
    expect(await readdir(h.b.configDir)).toEqual([]);
  });

  it('finds a limited-retention marker anywhere in a long transcript, not only in its first and last 64 KiB (R5)', async () => {
    const owner = {
      accountUuid: testUuid(1, '0a100000'),
      organizationUuid: testUuid(1, '0a900000'),
    };
    const builder = new TranscriptBuilder({ sessionId: testUuid(1), cwd: app })
      .sessionOwner(owner)
      .user('q')
      .assistant('a')
      .padTo(100 * 1024)
      // Continued under a limited-retention sign-in: the record sits in the middle of the file.
      .sessionOwner({ ...owner, restricted: ['ldr'] })
      .user('q2')
      .assistant('a2');
    builder
      .padTo(260 * 1024)
      .user('q3')
      .assistant('a3');
    const own = await h.write(h.a, builder);
    expect((await stat(own.file)).size).toBeGreaterThan(256 * 1024);
    const summary = await h.summaryOf(own);
    // The listing (head and tail windows only) does not see the marker - the import must.
    expect((await h.reader.read(own.file, { previews: false })).owner?.restricted).toEqual([]);
    for (const method of ['fork', 'copy'] as const) {
      const plan = await h.importService.plan(summary, h.b.id, method);
      expect(plan.blockers).toEqual(['restricted-session']);
      await expectAwmError(h.importService.execute(plan), 'AWM-SES-006');
    }
    expect(h.terminal.launched).toEqual([]);
    expect(await readdir(h.b.configDir)).toEqual([]);
  });

  it('fails closed: a transcript that cannot be read completely is treated as restricted', async () => {
    const builder = new TranscriptBuilder({ sessionId: testUuid(1), cwd: app })
      .user('q')
      .assistant('a');
    builder.padTo(3 * 1024 * 1024);
    const own = await h.write(h.a, builder);
    const summary = await h.summaryOf(own);
    // The listing reads its two windows; the whole-file pass fails in the middle of the file.
    h.fs.failOn('readRange', new AwmError('AWM-FS-002', { details: { errno: 'EIO' } }), {
      when: (args) =>
        args[0] === own.file && args[2] === INSPECTION_CHUNK_BYTES && Number(args[1]) > 0,
      times: Number.POSITIVE_INFINITY,
    });
    for (const method of ['fork', 'copy'] as const) {
      const plan = await h.importService.plan(summary, h.b.id, method);
      expect(plan.blockers).toEqual(['restricted-session']);
      expect(plan.sourceIdentity).toBeUndefined();
      await expectAwmError(h.importService.execute(plan), 'AWM-SES-006');
    }
    expect(await readdir(h.b.configDir)).toEqual([]);
  });

  it('fails closed on an ownership record it cannot parse, however long the line is', async () => {
    const giant = `{"type":"session-owner","restricted":["ldr"],"padding":"${'x'.repeat(400 * 1024)}"}`;
    const broken = '{"type":"session-owner","restricted":["ldr"]';
    for (const [n, line] of [giant, broken].entries()) {
      const builder = new TranscriptBuilder({ sessionId: testUuid(10 + n), cwd: app })
        .user('q')
        .assistant('a')
        .padTo(100 * 1024)
        .raw(line)
        .user('q2')
        .assistant('a2');
      builder
        .padTo(700 * 1024)
        .user('q3')
        .assistant('a3');
      const own = await h.write(h.a, builder);
      const plan = await h.importService.plan(await h.summaryOf(own), h.b.id, 'copy');
      expect(plan.blockers).toContain('restricted-session');
    }
    // The same words inside a message are text (their quotes are escaped), not a record.
    const quoted = new TranscriptBuilder({ sessionId: testUuid(20), cwd: app })
      .user('what does {"type":"session-owner","restricted":["ldr"]} mean?')
      .assistant(`it is a record. ${'y'.repeat(400 * 1024)} {"type":"session-owner"}`);
    const own = await h.write(h.a, quoted);
    const plan = await h.importService.plan(await h.summaryOf(own), h.b.id, 'copy');
    expect(plan.blockers).toEqual([]);
  });

  it('honours a grant revoked after the user confirmed the import', async () => {
    const own = await h.write(h.a, h.typical(1, app));
    const plan = await h.importService.plan(await h.summaryOf(own), h.b.id, 'fork');
    h.history.revokeAll();
    await expectAwmError(h.importService.execute(plan), 'AWM-SES-006');
    expect(h.terminal.launched).toEqual([]);
  });
});

describe('forged summaries', () => {
  it('cannot make the services read or copy files outside the account folder', async () => {
    const own = await h.write(h.a, h.typical(1, app));
    const summary = await h.summaryOf(own);
    const victim = await sessionOfB();
    const forged: SessionSummary[] = [
      { ...summary, location: { ...summary.location, filePath: victim.file } },
      {
        ...summary,
        sessionId: victim.sessionId,
        location: { ...summary.location, configDir: h.b.configDir, filePath: victim.file },
      },
      {
        ...summary,
        location: {
          ...summary.location,
          projectDirName: '..',
          filePath: path.join(h.a.configDir, `${summary.sessionId}.jsonl`),
        },
      },
    ];
    for (const value of forged) {
      await expectAwmError(h.importService.plan(value, h.b.id, 'copy'), 'AWM-VAL-001');
    }
    await expectAwmError(h.resume.planResume(forged[1] as SessionSummary, h.a.id), 'AWM-VAL-001');
    expect(readsOf(victim.file)).toBe(0);
  });
});

describe('logging', () => {
  it('never logs prompts, titles or paths', async () => {
    const own = await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(1), cwd: app })
        .user(`Please fix ${PROMPT_MARKER}`)
        .assistant('ok')
        .customTitle(`Title ${PROMPT_MARKER}`)
        .lastPrompt(`Last ${PROMPT_MARKER}`),
    );
    const broken = await h.write(h.a, h.typical(2, app));
    h.fs.failOn('readRange', new Error(`failure mentioning ${broken.file}`), {
      when: (args) => args[0] === broken.file,
    });
    await listing();
    const summary = await h.summaryOf(own);
    await h.importService.execute(await h.importService.plan(summary, h.b.id, 'copy'));
    await h.importService.execute(await h.importService.plan(summary, h.b.id, 'fork'));
    h.history.revokeAll();
    await expectAwmError(
      h.importService.execute(await h.importService.plan(summary, h.b.id, 'fork')),
      'AWM-SES-006',
    );
    const text = h.logText();
    expect(text).not.toContain(PROMPT_MARKER);
    expect(text).not.toContain(h.root);
    expect(text).not.toContain(app);
  });
});
