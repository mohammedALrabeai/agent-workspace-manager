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
import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  createBuiltInStepHandlers,
  JournalTransactionManager,
  Quarantine,
} from '../../../../src/modules/recovery';
import { createSessionImportStepHandlers } from '../../../../src/modules/sessions';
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
    h.fs.onCall('sha256File', () => appendFile(copied, 'corrupted in transit\n'), {
      when: (args) => args[0] === copied,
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
    expect(items.filter((name) => name.endsWith('-tool-results/'))).toHaveLength(1);
    expect(quarantined).toHaveLength(5);
    const [journal] = await h.transactions.list();
    expect(journal?.status).toBe('rolled-back');
    expect(journal?.steps.filter((step) => step.status === 'undone').length).toBeGreaterThan(0);
    expect((await h.registry.read()).importRecords).toEqual([]);
  });

  it('rolls the transcript back when copying a sidecar folder fails', async () => {
    const { copied, plan } = await prepared();
    const before = await snapshot(h.b.configDir);
    h.fs.failOn('copyDir', errnoError('EIO'), {
      when: (args) => typeof args[1] === 'string' && args[1].endsWith('tool-results'),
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
