/**
 * Sessions end to end on the real file system (NodeFileSystem, ClaudeLayoutService, BoundedTranscriptReader,
 * RegistryAccountService, FileBackupService, Quarantine, JournalTransactionManager) inside a temp directory:
 * cross-account listing under a grant, fork and copy imports, Arabic folder-name collisions, rollback of a
 * failed copy and recovery of an interrupted copy from its journal after a "restart". No Claude binary runs
 * (FakeClaudeRuntime / FakeTerminalPort) and nothing outside the temp directory is touched.
 */
import { createHash } from 'node:crypto';
import { appendFile, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { encodeProjectDirName } from '../../../../src/adapters/claude/storage';
import { AwmError } from '../../../../src/core/errors';
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  createBuiltInStepHandlers,
  JournalTransactionManager,
  Quarantine,
} from '../../../../src/modules/recovery';
import {
  createSessionImportStepHandlers,
  DefaultSessionImportService,
} from '../../../../src/modules/sessions';
import { sequentialIds } from '../../../support/fakes';
import {
  createFileHistoryDir,
  createSessionSidecarDirs,
} from '../../../fixtures/transcripts/builder';
import { expectAwmError } from '../../../fixtures/transcripts/support';
import { errnoError } from '../../../unit/modules/recovery/recovery-test-support';
import {
  SessionHarness,
  type TestAccount,
} from '../../../unit/modules/sessions/support/session-harness';

let h: SessionHarness;

beforeEach(async () => {
  h = await SessionHarness.create();
});

afterEach(async () => {
  await h.cleanup();
});

/** Relative path -> SHA-256 of every file below `root` (folders listed with a trailing "/"). */
async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      const full = path.join(dir, name);
      const relative = `${prefix}${name}`;
      if ((await stat(full)).isDirectory()) {
        result[`${relative}/`] = 'dir';
        await walk(full, `${relative}/`);
      } else {
        result[relative] = createHash('sha256')
          .update(await readFile(full))
          .digest('hex');
      }
    }
  };
  await walk(root, '');
  return result;
}

async function listFor(
  account: TestAccount,
  folders: readonly string[],
  others: TestAccount[] = [],
) {
  h.catalog.invalidate();
  return h.catalog.list({
    workspaceFolders: folders,
    accountIds: [account.id, ...others.map((other) => other.id)],
    windowAccountId: account.id,
  });
}

describe('sharing a conversation between two accounts', () => {
  it('lists, forks and copies a session of account A into account B under a grant', async () => {
    const project = await h.folder('عميل', 'مشروع الويب');
    h.open(project);
    const source = await h.write(h.a, h.typical(1, project).customTitle('عنوان المحادثة'));
    await createSessionSidecarDirs(source.projectDir, source.sessionId);
    await createFileHistoryDir(h.a.configDir, source.sessionId);
    const sourceBefore = await snapshot(h.a.configDir);

    // Isolated: B's window sees only B's (empty) history.
    expect((await listFor(h.b, [project])).sessions).toEqual([]);
    // Per-project grant: A's session becomes visible (read-only) in B's window.
    await h.share(project, h.a, h.b);
    const shared = await listFor(h.b, [project], [h.a]);
    expect(shared.countsByAccount).toEqual({ [h.b.id]: 0, [h.a.id]: 1 });
    const [summary] = shared.sessions;
    if (summary === undefined) throw new Error('not listed');
    expect(summary.title).toBe('عنوان المحادثة');

    // Fork (preferred): a terminal of B resumes A's transcript by absolute path as a NEW session.
    const forkPlan = await h.importService.plan(summary, h.b.id, 'fork');
    expect(forkPlan.blockers).toEqual([]);
    expect(forkPlan.warnings).toEqual(['organization-mismatch', 'checkpoints-not-copied']);
    await h.importService.execute(forkPlan);
    const [terminal] = h.terminal.launched;
    expect(terminal?.spec.args).toEqual(['--resume', source.file, '--fork-session']);
    expect(terminal?.spec.cwd).toBe(project);
    expect(terminal?.spec.env.CLAUDE_CONFIG_DIR).toBe(h.b.configDir);

    // Copy (fallback): same id, sidecars included, journaled, mtime set to now.
    const copyPlan = await h.importService.plan(summary, h.b.id, 'copy');
    const copy = await h.importService.execute(copyPlan);
    const copied = path.join(
      h.projectsDir(h.b),
      encodeProjectDirName(project),
      `${source.sessionId}.jsonl`,
    );
    expect(await readFile(copied, 'utf8')).toBe(await readFile(source.file, 'utf8'));
    expect((await stat(copied)).mtime.toISOString()).toBe(h.clock.now().toISOString());
    expect((await readdir(path.join(path.dirname(copied), source.sessionId))).sort()).toEqual([
      'subagents',
      'tool-results',
    ]);
    const [journal] = await h.transactions.list();
    expect(journal).toMatchObject({ id: copy.transactionId, status: 'committed' });
    expect((await h.backup.get(copy.backupId ?? '')).operation).toBe('session.import');

    // B now owns a copy: listed for B, flagged as a duplicate of A's, resumable in place by id.
    const after = await listFor(h.b, [project], [h.a]);
    const mine = after.sessions.find((s) => s.location.accountId === h.b.id);
    expect(mine?.duplicateOf).toEqual([source.file]);
    if (mine === undefined) throw new Error('copy not listed');
    const resume = await h.resume.planResume(mine, h.b.id);
    expect(resume.kind === 'same-account' && resume.spec.args).toEqual([
      '--resume',
      source.sessionId,
    ]);
    expect((await h.importService.plan(summary, h.b.id, 'copy')).blockers).toEqual([
      'duplicate-session-id',
    ]);

    const records = (await h.registry.read()).importRecords;
    expect(records.map((record) => record.method)).toEqual(['fork', 'copy']);
    expect(records[1]?.transactionId).toBe(copy.transactionId);
    expect(await snapshot(h.a.configDir)).toEqual(sourceBefore);
  });

  it('keeps Arabic sibling folders apart even though they share one storage folder', async () => {
    const project = await h.folder('مشاريع', 'مشروع');
    const client = await h.folder('مشاريع', 'عميلة');
    expect(encodeProjectDirName(project)).toBe(encodeProjectDirName(client));
    const ofProject = await h.write(h.a, h.typical(1, project));
    await h.write(h.a, h.typical(2, client));
    h.open(project);
    await h.share(project, h.a, h.b);
    const summary = await h.summaryOf(ofProject, h.a);
    await h.importService.execute(await h.importService.plan(summary, h.b.id, 'copy'));

    const forClient = await listFor(h.b, [client]);
    expect(forClient.sessions).toEqual([]);
    expect(forClient.collisions).toEqual([encodeProjectDirName(client)]);
    const forProject = await listFor(h.b, [project]);
    expect(forProject.sessions.map((s) => s.sessionId)).toEqual([ofProject.sessionId]);
    expect(forProject.collisions).toEqual([]);
  });
});

describe('failed and interrupted copies', () => {
  async function prepared(): Promise<{
    readonly project: string;
    readonly copied: string;
    readonly plan: Awaited<ReturnType<typeof h.importService.plan>>;
  }> {
    const project = await h.folder('app');
    h.open(project);
    await h.share(project, h.a, h.b);
    const source = await h.write(h.a, h.typical(1, project));
    await createSessionSidecarDirs(source.projectDir, source.sessionId);
    await h.write(h.b, h.typical(2, project));
    await writeFile(path.join(h.b.configDir, 'settings.json'), '{}');
    const summary = await h.summaryOf(source, h.a);
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    const copied = path.join(
      h.projectsDir(h.b),
      encodeProjectDirName(project),
      `${source.sessionId}.jsonl`,
    );
    return { project, copied, plan };
  }

  it('leaves the target exactly as it was when the copy does not verify', async () => {
    const { copied, plan } = await prepared();
    const before = await snapshot(h.b.configDir);
    // The last copy (the tool-results folder) is corrupted in transit, in its temporary folder.
    h.fs.onCall('sha256File', (args) => appendFile(String(args[0]), 'corrupted in transit\n'), {
      when: (args) => typeof args[0] === 'string' && args[0].includes('.tool-results.'),
    });
    await expectAwmError(h.importService.execute(plan), 'AWM-FS-009');
    expect(await snapshot(h.b.configDir)).toEqual(before);
    const quarantined = Object.keys(
      await snapshot(path.join(h.dataRoot, 'quarantine', 'rollback')),
    ).filter((name) => !name.startsWith('.meta'));
    const items = quarantined.filter((name) => !name.slice(0, -1).includes('/'));
    expect(items).toHaveLength(3);
    expect(items.filter((name) => name.endsWith(`${path.basename(copied)}`))).toHaveLength(1);
    expect(items.filter((name) => name.endsWith('-subagents/'))).toHaveLength(1);
    // The folder that did not verify never got its final name: its temporary folder was moved aside.
    expect(items.filter((name) => /-\.tool-results\..+\.awm-tmp\/$/.test(name))).toHaveLength(1);
    expect(quarantined).toHaveLength(5);
    const [journal] = await h.transactions.list();
    expect(journal?.status).toBe('rolled-back');
    expect(journal?.steps.filter((step) => step.status === 'undone').length).toBeGreaterThan(0);
    expect((await h.registry.read()).importRecords).toEqual([]);
  });

  it('never publishes a transcript that does not match the confirmed content', async () => {
    const { copied, plan } = await prepared();
    const before = await snapshot(h.b.configDir);
    h.fs.onCall('sha256File', (args) => appendFile(String(args[0]), 'corrupted in transit\n'), {
      when: (args) => typeof args[0] === 'string' && args[0].endsWith('.awm-tmp'),
    });
    await expectAwmError(h.importService.execute(plan), 'AWM-FS-009');
    expect(await snapshot(h.b.configDir)).toEqual(before);
    await expect(stat(copied)).rejects.toMatchObject({ code: 'ENOENT' });
    const [journal] = await h.transactions.list();
    expect(journal?.status).toBe('rolled-back');
    expect(journal?.steps.map((step) => step.status)).toEqual([
      'failed',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
    ]);
  });

  it('rolls the transcript back when copying a sidecar folder fails', async () => {
    const { copied, plan } = await prepared();
    const before = await snapshot(h.b.configDir);
    h.fs.failOn('copyDir', errnoError('EIO'), {
      when: (args) => typeof args[1] === 'string' && args[1].includes('.tool-results.'),
    });
    await expectAwmError(h.importService.execute(plan), 'AWM-FS-003');
    expect(await snapshot(h.b.configDir)).toEqual(before);
    await expect(stat(copied)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('recovers an interrupted copy from its journal after a restart', async () => {
    const { copied, plan } = await prepared();
    const before = await snapshot(h.b.configDir);
    let reached: () => void = () => undefined;
    const atSetTimes = new Promise<void>((resolve) => {
      reached = resolve;
    });
    // The extension host "dies" while the copied transcript's times are being set.
    h.fs.onCall(
      'setTimes',
      () => {
        reached();
        return new Promise<void>(() => undefined);
      },
      { when: (args) => args[0] === copied },
    );
    void h.importService.execute(plan);
    await atSetTimes;
    expect((await stat(copied)).isFile()).toBe(true);

    const restartedPid = 990_001;
    const fs = new NodeFileSystem();
    const quarantine = new Quarantine({
      fs,
      clock: h.clock,
      ids: sequentialIds(5001),
      dataRoot: h.dataRoot,
      logger: h.logger,
    });
    const restarted = new JournalTransactionManager({
      fs,
      clock: h.clock,
      ids: sequentialIds(6001),
      dataRoot: h.dataRoot,
      logger: h.logger,
      pid: restartedPid,
      isPidAlive: (pid) => pid === restartedPid,
      handlers: [
        ...createBuiltInStepHandlers({ fs, quarantine, logger: h.logger }),
        ...createSessionImportStepHandlers({ fs, registry: h.registry, logger: h.logger }),
      ],
    });
    const [incomplete] = await restarted.findIncomplete();
    expect(incomplete?.operation).toBe('session.import');
    const rolledBack = await restarted.rollback(incomplete?.id ?? '');
    expect(rolledBack.status).toBe('rolled-back');
    expect(await snapshot(h.b.configDir)).toEqual(before);
    expect((await h.registry.read()).importRecords).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// Crash windows of the copy import (F1), identity-checked rollback (F6), consent bound to content (F3)
// and targets the quarantine cannot reach (F4)
// ------------------------------------------------------------------------------------------------

describe('a copy import that is interrupted or overtaken', () => {
  interface Prepared {
    readonly project: string;
    readonly targetProject: string;
    readonly copied: string;
    readonly source: Awaited<ReturnType<typeof h.write>>;
    readonly summary: Awaited<ReturnType<typeof h.summaryOf>>;
    readonly plan: Awaited<ReturnType<typeof h.importService.plan>>;
  }

  async function prepared(): Promise<Prepared> {
    const project = await h.folder('app');
    h.open(project);
    await h.share(project, h.a, h.b);
    const source = await h.write(h.a, h.typical(1, project));
    await h.write(h.b, h.typical(2, project));
    const summary = await h.summaryOf(source, h.a);
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    const targetProject = path.join(h.projectsDir(h.b), encodeProjectDirName(project));
    return {
      project,
      targetProject,
      copied: path.join(targetProject, `${source.sessionId}.jsonl`),
      source,
      summary,
      plan,
    };
  }

  /** The extension host after a restart: a new process with its own manager on the same data root. */
  function restarted(): JournalTransactionManager {
    const restartedPid = 990_001;
    const fs = new NodeFileSystem();
    const quarantine = new Quarantine({
      fs,
      clock: h.clock,
      ids: sequentialIds(5001),
      dataRoot: h.dataRoot,
      logger: h.logger,
    });
    return new JournalTransactionManager({
      fs,
      clock: h.clock,
      ids: sequentialIds(6001),
      dataRoot: h.dataRoot,
      logger: h.logger,
      pid: restartedPid,
      isPidAlive: (pid) => pid === restartedPid,
      handlers: [
        ...createBuiltInStepHandlers({ fs, quarantine, logger: h.logger }),
        ...createSessionImportStepHandlers({ fs, registry: h.registry, logger: h.logger }),
      ],
    });
  }

  /** Starts the import and resolves when the extension host "dies" at the first matching fs call. */
  function dieAt(
    plan: Prepared['plan'],
    method: Parameters<typeof h.fs.onCall>[0],
    when: (args: readonly unknown[]) => boolean,
    before?: (args: readonly unknown[]) => Promise<void>,
  ): Promise<void> {
    return new Promise<void>((reached) => {
      h.fs.onCall(
        method,
        async (args) => {
          await before?.(args);
          reached();
          return new Promise<void>(() => undefined);
        },
        { when },
      );
      void h.importService.execute(plan);
    });
  }

  function copyStepIs(status: string): (args: readonly unknown[]) => boolean {
    return (args) => {
      if (
        typeof args[1] !== 'string' ||
        !String(args[0]).includes(`${path.sep}journals${path.sep}`)
      ) {
        return false;
      }
      const journal = JSON.parse(args[1]) as { steps: Array<{ action: string; status: string }> };
      return journal.steps.some((step) => step.action === 'fs.copy-file' && step.status === status);
    };
  }

  async function quarantinedItems(): Promise<string[]> {
    return Object.keys(await snapshot(path.join(h.dataRoot, 'quarantine', 'rollback'))).filter(
      (name) => !name.startsWith('.meta'),
    );
  }

  it('killed while the transcript is being copied: no partial conversation appears in the target and recovery leaves it as it was (R1)', async () => {
    const { copied, targetProject, plan, summary } = await prepared();
    const before = await snapshot(h.b.configDir);
    let partial = '';
    await dieAt(
      plan,
      'copyFile',
      (args) => path.dirname(String(args[1])) === targetProject,
      async (args) => {
        partial = String(args[1]);
        // Half a line, as a killed copy leaves it.
        await writeFile(partial, '{"type":"user","message":{"role":"user","content":"trunc');
      },
    );
    // What Claude Code of the target account can see at this moment: no new conversation.
    expect(path.basename(partial)).toMatch(/^\..+\.awm-tmp$/);
    await expect(stat(copied)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(targetProject)).filter((name) => name.endsWith('.jsonl'))).toHaveLength(
      1,
    );
    expect((await listFor(h.b, [await h.folder('app')])).sessions).toHaveLength(1);

    const manager = restarted();
    const [incomplete] = await manager.findIncomplete();
    expect(incomplete?.steps.find((step) => step.action === 'fs.copy-file')?.status).toBe(
      'started',
    );
    const rolledBack = await manager.rollback(incomplete?.id ?? '');

    expect(rolledBack.status).toBe('rolled-back');
    expect(await snapshot(h.b.configDir)).toEqual(before);
    expect(await quarantinedItems()).toHaveLength(1);
    // The import can simply be repeated.
    const again = await h.importService.plan(summary, h.b.id, 'copy');
    expect(again.blockers).toEqual([]);
  });

  it('killed after the journal named the copy step but before it did anything: recovery finds nothing to undo', async () => {
    const { copied, plan } = await prepared();
    const before = await snapshot(h.b.configDir);
    // The step's first action is to check that the final name is free.
    await dieAt(plan, 'lstat', (args) => args[0] === copied && journalNamesCopy());
    const manager = restarted();
    const [incomplete] = await manager.findIncomplete();
    const rolledBack = await manager.rollback(incomplete?.id ?? '');
    expect(rolledBack.status).toBe('rolled-back');
    expect(await snapshot(h.b.configDir)).toEqual(before);
    expect(await quarantinedItems()).toEqual([]);
  });

  /** True once the journal on disk names the copy step as started. */
  function journalNamesCopy(): boolean {
    return h.fs.callsTo('writeTextAtomic').some((args) => copyStepIs('started')(args));
  }

  it('killed after the copy was published but before the journal recorded it: recovery recognizes the copy and moves it to the quarantine (R1b)', async () => {
    const { copied, source, plan, summary } = await prepared();
    const before = await snapshot(h.b.configDir);
    await dieAt(plan, 'writeTextAtomic', copyStepIs('done'));
    expect(await readFile(copied)).toEqual(await readFile(source.file));

    const manager = restarted();
    const [incomplete] = await manager.findIncomplete();
    const rolledBack = await manager.rollback(incomplete?.id ?? '');

    expect(rolledBack.status).toBe('rolled-back');
    expect(await snapshot(h.b.configDir)).toEqual(before);
    expect(await quarantinedItems()).toHaveLength(1);
    expect((await h.importService.plan(summary, h.b.id, 'copy')).blockers).toEqual([]);
  });

  it('does not take away a copied conversation that the target account continued before the rollback (R2)', async () => {
    const { copied, plan } = await prepared();
    let reached: () => void = () => undefined;
    const atSetTimes = new Promise<void>((resolve) => {
      reached = resolve;
    });
    h.fs.onCall(
      'setTimes',
      () => {
        reached();
        return new Promise<void>(() => undefined);
      },
      { when: (args) => args[0] === copied },
    );
    void h.importService.execute(plan);
    await atSetTimes;
    // Claude Code of the TARGET account resumes the (already visible) conversation and appends to it.
    const newWork = `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'NEW WORK' } })}\n`;
    await appendFile(copied, newWork);

    const manager = restarted();
    const [incomplete] = await manager.findIncomplete();
    await expectAwmError(manager.rollback(incomplete?.id ?? ''), 'AWM-TX-002');

    expect((await readFile(copied, 'utf8')).endsWith(newWork)).toBe(true);
    expect(await quarantinedItems()).toEqual([]);
    const [journal] = await manager.list(1);
    expect(journal?.status).toBe('failed');
    // It stays listed for the user (and its backup stays protected) until it is resolved.
    expect((await manager.findIncomplete()).map((j) => j.id)).toEqual([journal?.id]);
  });

  it('refuses with AWM-SES-008 when the conversation changed between the confirmation and the import (R3)', async () => {
    const { copied, source, plan } = await prepared();
    const before = await snapshot(h.b.configDir);
    const original = await readFile(source.file, 'utf8');
    await appendFile(source.file, original); // more (valid) records after the user confirmed
    await h.touch(source.file, h.minutesAgo(30)); // not "recently modified": no new warning

    const error = await expectAwmError(h.importService.execute(plan), 'AWM-SES-008');

    expect(error.details).toEqual({ field: 'transcript', reason: 'changed-after-confirmation' });
    await expect(stat(copied)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await snapshot(h.b.configDir)).toEqual(before);
    expect(await h.transactions.list()).toEqual([]);
  });

  it('reports AWM-SES-008 and publishes nothing when the conversation changes while it is copied', async () => {
    const { copied, source, plan } = await prepared();
    const before = await snapshot(h.b.configDir);
    // Claude Code appends to the source right before its bytes are copied.
    h.fs.onCall('copyFile', () => appendFile(source.file, '{"type":"assistant"}\n'), {
      when: (args) => args[0] === source.file,
    });

    const error = await expectAwmError(h.importService.execute(plan), 'AWM-SES-008');

    expect(error.details).toEqual({ field: 'transcript', reason: 'changed-after-confirmation' });
    await expect(stat(copied)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await snapshot(h.b.configDir)).toEqual(before);
    const [journal] = await h.transactions.list();
    expect(journal?.status).toBe('rolled-back');
    expect((await h.registry.read()).importRecords).toEqual([]);
  });

  it("ends 'failed', not 'rolled-back', when a failed copy cannot be moved to the quarantine (R4)", async () => {
    const { copied, targetProject, plan } = await prepared();
    let partial = '';
    h.fs.failOn('copyFile', errnoError('ENOSPC'), {
      when: (args) => path.dirname(String(args[1])) === targetProject,
      before: async (args) => {
        partial = String(args[1]);
        await writeFile(partial, '{"type":"user","mess');
      },
    });
    // The quarantine is on another volume: renames into it fail.
    h.fs.failOn(
      'rename',
      new AwmError('AWM-FS-003', { details: { errno: 'EXDEV', reason: 'cross-device' } }),
      { when: (args) => String(args[0]).endsWith('.awm-tmp'), times: Number.POSITIVE_INFINITY },
    );

    const error = await expectAwmError(h.importService.execute(plan), 'AWM-TX-002');

    expect(error.details).toMatchObject({ failedUndos: 1, stepErrorCode: 'AWM-FS-003' });
    const [journal] = await h.transactions.list();
    expect(journal?.status).toBe('failed');
    expect(journal?.steps.find((step) => step.action === 'fs.copy-file')?.status).toBe('started');
    // What is left is a temporary file, never a conversation under its final name.
    await expect(stat(copied)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(path.basename(partial)).toMatch(/^\..+\.awm-tmp$/);
    expect((await stat(partial)).isFile()).toBe(true);
    expect((await h.transactions.findIncomplete()).map((j) => j.id)).toEqual([journal?.id]);

    // Once the quarantine is reachable again, a second rollback finishes the job.
    h.fs.clearFaults();
    const retried = await h.transactions.rollback(journal?.id ?? '');
    expect(retried.status).toBe('rolled-back');
    await expect(stat(partial)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('a target account on another volume than the data folder (F4)', () => {
  it('blocks the copy at planning time and still allows continuing the conversation in the account', async () => {
    const project = await h.folder('app');
    h.open(project);
    await h.share(project, h.a, h.b);
    const source = await h.write(h.a, h.typical(1, project));
    const summary = await h.summaryOf(source, h.a);
    // The same services, but the target account's folder reports another device than the data root.
    const otherVolume = Object.create(h.fs) as typeof h.fs;
    otherVolume.stat = async (target: string) => {
      const info = await h.fs.stat(target);
      return info !== undefined && target.startsWith(h.b.configDir)
        ? { ...info, dev: info.dev + 1 }
        : info;
    };
    const imports = new DefaultSessionImportService({
      accounts: h.accountService,
      history: h.history,
      layout: h.layout,
      reader: h.reader,
      fs: otherVolume,
      paths: h.platform.paths,
      runtime: h.runtime,
      launchSpecs: h.launchSpecs,
      terminal: h.terminal,
      backup: h.backup,
      transactions: h.transactions,
      registry: h.registry,
      trust: h.trust,
      clock: h.clock,
      ids: h.ids,
      logger: h.logger,
      workspaceFolders: () => h.workspaceFolders,
      quarantineRoot: h.quarantine.rootPath,
    });

    const copy = await imports.plan(summary, h.b.id, 'copy');
    expect(copy.blockers).toEqual(['target-on-other-volume']);
    const error = await expectAwmError(imports.execute(copy), 'AWM-FS-003');
    expect(error.details.reason).toBe('target-on-other-volume');
    expect(await readdir(h.b.configDir)).toEqual([]);
    expect(await h.transactions.list()).toEqual([]);

    const fork = await imports.plan(summary, h.b.id, 'fork');
    expect(fork.blockers).toEqual([]);
    // Same volume (the default in this harness): no blocker.
    expect((await h.importService.plan(summary, h.b.id, 'copy')).blockers).toEqual([]);
  });
});
