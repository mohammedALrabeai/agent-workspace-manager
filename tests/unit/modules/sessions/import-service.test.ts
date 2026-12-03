/**
 * DefaultSessionImportService on synthetic config trees (real NodeFileSystem, layout, reader, backups and
 * journaled transactions in a temp directory): every blocker and warning of the history-sharing
 * specification, fork and copy execution, provenance records, stale-plan detection and the error mapping.
 */
import { createHash } from 'node:crypto';
import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../../../src/adapters/claude/cli';
import { encodeProjectDirName } from '../../../../src/adapters/claude/storage';
import type { ClaudeLayout, TranscriptReader } from '../../../../src/adapters/claude/types';
import { AwmError, type ErrorCode } from '../../../../src/core/errors';
import { MAX_IMPORT_RECORDS } from '../../../../src/domain/history';
import type { SessionSummary } from '../../../../src/domain/session';
import { STEP_ACTIONS } from '../../../../src/modules/recovery';
import {
  DefaultSessionImportService,
  IMPORT_OPERATION,
  LARGE_TRANSCRIPT_BYTES,
  SESSION_STEP_ACTIONS,
  type ImportMethod,
  type SessionImportPlan,
  type SessionImportServiceDeps,
} from '../../../../src/modules/sessions';
import { HOST_CLAUDE_EXECUTABLE, installation } from '../../../support/fakes';
import {
  TranscriptBuilder,
  createFileHistoryDir,
  createSessionSidecarDirs,
  testUuid,
} from '../../../fixtures/transcripts/builder';
import { expectAwmError } from '../../../fixtures/transcripts/support';
import { errnoError, pathEndsWith } from '../recovery/recovery-test-support';
import {
  ORG_A,
  ORG_B,
  OWNER_A,
  SessionHarness,
  T0,
  type WrittenSession,
} from './support/session-harness';

const isWindows = process.platform === 'win32';
const posixIt = it.skipIf(isWindows);
const linkType = isWindows ? 'junction' : 'dir';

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

/** A conversation owned by an account of `org` (Client B's organization by default: no warnings). */
function conversation(
  n: number,
  cwd: string,
  owner: { readonly org?: string; readonly restricted?: unknown } = {},
): TranscriptBuilder {
  return new TranscriptBuilder({ sessionId: testUuid(n), cwd })
    .user('Synthetic prompt')
    .assistant('Synthetic reply')
    .aiTitle('Synthetic title')
    .sessionOwner({
      accountUuid: OWNER_A,
      organizationUuid: owner.org ?? ORG_B,
      ...(owner.restricted === undefined ? {} : { restricted: owner.restricted }),
    });
}

/** One user line without any cwd. */
function withoutCwd(n: number): { readonly sessionId: string; readonly text: string } {
  const sessionId = testUuid(n);
  const line = { type: 'user', sessionId, message: { role: 'user', content: 'q' } };
  return { sessionId, text: `${JSON.stringify(line)}\n` };
}

/** The catalog's summary of a session of account A (unhealthy sessions included). */
async function listed(written: WrittenSession): Promise<SessionSummary> {
  const { sessions } = await h.catalog.list({
    workspaceFolders: h.workspaceFolders,
    accountIds: [h.a.id],
    includeUnhealthy: true,
  });
  const summary = sessions.find((session) => session.location.filePath === written.file);
  if (summary === undefined) throw new Error('session is not listed');
  return summary;
}

async function sessionOfA(
  builder: TranscriptBuilder = conversation(1, app),
): Promise<{ written: WrittenSession; summary: SessionSummary }> {
  const written = await h.write(h.a, builder);
  return { written, summary: await listed(written) };
}

function targetProject(cwd = app): string {
  return path.join(h.projectsDir(h.b), encodeProjectDirName(cwd));
}

function targetFile(sessionId: string, cwd = app): string {
  return path.join(targetProject(cwd), `${sessionId}.jsonl`);
}

/** True for an fs call whose first argument is a temporary copy (`.<name>.<token>.awm-tmp`). */
function isTemporaryCopy(args: readonly unknown[]): boolean {
  return typeof args[0] === 'string' && args[0].endsWith('.awm-tmp');
}

async function sha256(file: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
}

function service(overrides: Partial<SessionImportServiceDeps>): DefaultSessionImportService {
  return new DefaultSessionImportService({
    accounts: h.accountService,
    history: h.history,
    layout: h.layout,
    reader: h.reader,
    fs: h.fs,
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
    ...overrides,
  });
}

/** The real layout with selected methods replaced. */
function layoutWith(
  overrides: Partial<SessionImportServiceDeps['layout']>,
): SessionImportServiceDeps['layout'] {
  const layout: ClaudeLayout = h.layout;
  return {
    configDirPath: (account) => layout.configDirPath(account),
    projectsDir: (dir) => layout.projectsDir(dir),
    encodeProjectDirName: (cwd) => layout.encodeProjectDirName(cwd),
    sessionArtifacts: (dir, name, id) => layout.sessionArtifacts(dir, name, id),
    readCleanupPeriodDays: (dir) => layout.readCleanupPeriodDays(dir),
    ...overrides,
  };
}

async function blockersOf(
  summary: SessionSummary,
  method: ImportMethod,
): Promise<readonly string[]> {
  return (await h.importService.plan(summary, h.b.id, method)).blockers;
}

async function warningsOf(
  summary: SessionSummary,
  method: ImportMethod = 'fork',
): Promise<readonly string[]> {
  return (await h.importService.plan(summary, h.b.id, method)).warnings;
}

describe('plan', () => {
  it('plans a fork that runs --resume <source transcript> --fork-session as the target', async () => {
    const { written, summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'fork');
    expect(plan).toMatchObject({
      method: 'fork',
      session: summary,
      sourceAccountId: h.a.id,
      targetAccountId: h.b.id,
      cwd: app,
      blockers: [],
      warnings: [],
      copies: [],
      bytes: (await stat(written.file)).size,
    });
    expect(plan.forkSpec).toMatchObject({
      name: 'Claude Code · Client B',
      executable: HOST_CLAUDE_EXECUTABLE,
      args: ['--resume', written.file, '--fork-session'],
      cwd: app,
    });
    expect(plan.forkSpec?.env.CLAUDE_CONFIG_DIR).toBe(h.b.configDir);
  });

  it('plans a copy of the transcript and of its subagents and tool-results folders only', async () => {
    const { written, summary } = await sessionOfA();
    const [subagents = '', toolResults = ''] = await createSessionSidecarDirs(
      written.projectDir,
      written.sessionId,
    );
    await createSessionSidecarDirs(written.projectDir, written.sessionId, ['mcp-tasks']);
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    const sessionDir = path.join(targetProject(), written.sessionId);
    expect(plan.copies).toEqual([
      { source: written.file, destination: targetFile(written.sessionId), kind: 'file' },
      { source: subagents, destination: path.join(sessionDir, 'subagents'), kind: 'dir' },
      { source: toolResults, destination: path.join(sessionDir, 'tool-results'), kind: 'dir' },
    ]);
    const sidecarBytes =
      (await stat(path.join(subagents, 'agent-synthetic.jsonl'))).size +
      (await stat(path.join(toolResults, 'synthetic-output.txt'))).size;
    expect(plan.bytes).toBe((await stat(written.file)).size + sidecarBytes);
    expect(plan.forkSpec).toBeUndefined();
    expect(plan.blockers).toEqual([]);
  });

  it('estimates sidecar sizes recursively without failing on unreadable folders', async () => {
    const { written, summary } = await sessionOfA();
    await createSessionSidecarDirs(written.projectDir, written.sessionId);
    const nested = path.join(written.projectDir, written.sessionId, 'subagents', 'nested');
    await mkdir(nested);
    await writeFile(path.join(nested, 'x'), '12345');
    h.fs.failOn('readdir', errnoError('EACCES'), { when: pathEndsWith('tool-results') });
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    const agent = path.join(
      written.projectDir,
      written.sessionId,
      'subagents',
      'agent-synthetic.jsonl',
    );
    expect(plan.bytes).toBe((await stat(written.file)).size + (await stat(agent)).size + 5);
  });

  describe('blockers', () => {
    it('blocks the same account without asking the history policy', async () => {
      const { summary } = await sessionOfA();
      h.history.calls.length = 0;
      expect((await h.importService.plan(summary, h.a.id, 'fork')).blockers).toEqual([
        'same-account',
      ]);
      expect((await h.importService.plan(summary, h.a.id, 'copy')).blockers).toEqual([
        'same-account',
        'duplicate-session-id',
      ]);
      expect(h.history.calls).toEqual([]);
    });

    it('blocks accounts without a sharing grant for the workspace', async () => {
      const { summary } = await sessionOfA();
      h.history.revokeAll();
      const plan = await h.importService.plan(summary, h.b.id, 'fork');
      expect(plan.blockers).toEqual(['policy-denies']);
      expect(plan.forkSpec).toBeUndefined();
      expect(h.history.calls.at(-1)).toEqual({
        key: await h.folderKey(app),
        source: h.a.id,
        target: h.b.id,
      });
    });

    it("accepts the grant of the window's workspace and asks once per distinct workspace", async () => {
      const { summary } = await sessionOfA();
      h.history.revokeAll();
      h.currentWorkspace = {
        key: 'workspace:/multi/root.code-workspace',
        path: '/multi/root.code-workspace',
      };
      h.history.allow(h.currentWorkspace.key, h.a.id, h.b.id);
      expect(await blockersOf(summary, 'fork')).toEqual([]);
      h.history.revokeAll();
      h.currentWorkspace = { key: await h.folderKey(app), path: app };
      h.history.calls.length = 0;
      expect(await blockersOf(summary, 'fork')).toEqual(['policy-denies']);
      expect(h.history.calls).toHaveLength(1);
    });

    it('blocks sessions of limited-retention organizations for both methods', async () => {
      const { summary } = await sessionOfA(conversation(1, app, { restricted: ['ldr'] }));
      expect(await blockersOf(summary, 'fork')).toEqual(['restricted-session']);
      expect(await blockersOf(summary, 'copy')).toEqual(['restricted-session']);
    });

    it('blocks unhealthy transcripts', async () => {
      const broken = new TranscriptBuilder({ sessionId: testUuid(1), cwd: app })
        .raw('{broken')
        .user('q')
        .assistant('a');
      const { summary } = await sessionOfA(broken);
      expect(summary.health).toBe('corrupted');
      expect(await blockersOf(summary, 'copy')).toEqual(['session-unhealthy']);
    });

    it('blocks sessions without a recorded cwd and reports the first workspace folder as cwd', async () => {
      const written = await h.write(h.a, withoutCwd(1), {
        projectDirName: encodeProjectDirName(app),
      });
      const plan = await h.importService.plan(await listed(written), h.b.id, 'copy');
      expect(plan.blockers).toEqual(['policy-denies', 'cwd-missing']);
      expect(plan.cwd).toBe(app);
      expect(plan.copies).toEqual([]);
      h.currentWorkspace = { key: await h.folderKey(app), path: app };
      expect(await blockersOf(await listed(written), 'copy')).toEqual(['cwd-missing']);
      h.open();
      expect(
        (await h.importService.plan(await summaryWithoutCatalog(written), h.b.id, 'copy')).cwd,
      ).toBe('');
    });

    it('blocks recorded cwds that are not an open workspace folder (same path only)', async () => {
      const sub = await h.folder('app', 'sub');
      const written = await h.write(h.a, conversation(1, sub), {
        projectDirName: encodeProjectDirName(app),
      });
      const summary = await listed(written);
      expect(await blockersOf(summary, 'fork')).toEqual(['policy-denies', 'cwd-mismatch']);
      await h.share(sub, h.a, h.b);
      expect(await blockersOf(summary, 'fork')).toEqual(['cwd-mismatch']);
      h.open();
      expect((await h.importService.plan(summary, h.b.id, 'fork')).cwd).toBe(sub);
    });

    it('blocks a copy when the target already holds the session id in any project folder', async () => {
      const { summary } = await sessionOfA();
      await h.write(h.b, conversation(1, await h.folder('elsewhere')));
      expect(await blockersOf(summary, 'copy')).toEqual(['duplicate-session-id']);
      expect(await blockersOf(summary, 'fork')).toEqual([]);
    });

    it('blocks a copy whose sidecar destination already exists', async () => {
      const { written, summary } = await sessionOfA();
      await createSessionSidecarDirs(written.projectDir, written.sessionId, ['subagents']);
      await mkdir(path.join(targetProject(), written.sessionId, 'subagents'), { recursive: true });
      expect(await blockersOf(summary, 'copy')).toEqual(['duplicate-session-id']);
    });

    it('does not follow links or files in the target projects folder when looking for duplicates', async () => {
      const { summary } = await sessionOfA();
      const outside = path.join(h.root, 'outside');
      await mkdir(outside);
      await writeFile(path.join(outside, `${testUuid(1)}.jsonl`), 'x\n');
      await mkdir(h.projectsDir(h.b), { recursive: true });
      await symlink(outside, path.join(h.projectsDir(h.b), 'linked'), linkType);
      await writeFile(path.join(h.projectsDir(h.b), 'a-file'), 'x');
      expect(await blockersOf(summary, 'copy')).toEqual([]);
    });

    it('blocks forks with a CLI that cannot resume by transcript path (copies need no CLI)', async () => {
      const { summary } = await sessionOfA();
      h.runtime.installationValue = installation('2.1.300', HOST_CLAUDE_EXECUTABLE);
      h.runtime.capabilitiesValue = capabilitiesFor({ major: 2, minor: 1, patch: 300 });
      expect(await blockersOf(summary, 'fork')).toEqual(['unsupported-cli']);
      h.runtime.installationValue = { candidates: [], selectionReason: 'none' };
      const plan = await h.importService.plan(summary, h.b.id, 'fork');
      expect(plan.blockers).toEqual(['unsupported-cli']);
      expect(plan.forkSpec).toBeUndefined();
      expect(await blockersOf(summary, 'copy')).toEqual([]);
    });

    it('blocks imports in untrusted workspaces', async () => {
      const { summary } = await sessionOfA();
      h.trusted = false;
      expect(await blockersOf(summary, 'copy')).toEqual(['untrusted-workspace']);
    });
  });

  describe('warnings', () => {
    it('warns when the organization differs from the target account', async () => {
      const { summary } = await sessionOfA(conversation(1, app, { org: ORG_A }));
      expect(await warningsOf(summary)).toEqual(['organization-mismatch']);
    });

    it('compares hybrid organizations too (ids case-insensitively)', async () => {
      const { summary } = await sessionOfA();
      const hybrid = (orgs: string[]): TranscriptReader => ({
        read: async (file, options) => ({
          ...(await h.reader.read(file, options)),
          hybridOrganizationUuids: orgs,
        }),
      });
      const same = service({ reader: hybrid([ORG_B.toUpperCase()]) });
      expect((await same.plan(summary, h.b.id, 'fork')).warnings).toEqual([]);
      const other = service({ reader: hybrid([ORG_B, ORG_A]) });
      expect((await other.plan(summary, h.b.id, 'fork')).warnings).toEqual([
        'organization-mismatch',
      ]);
    });

    it('stays silent about organizations when the target organization is unknown', async () => {
      const unknown = await SessionHarness.create({
        accounts: [{ label: 'Client A', orgId: ORG_A }, { label: 'Client B' }],
      });
      try {
        const folder = await unknown.folder('app');
        unknown.open(folder);
        await unknown.share(folder, unknown.a, unknown.b);
        const written = await unknown.write(unknown.a, conversation(1, folder, { org: ORG_A }));
        const summary = await unknown.summaryOf(written);
        const plan = await unknown.importService.plan(summary, unknown.b.id, 'fork');
        expect(plan.warnings).toEqual([]);
      } finally {
        await unknown.cleanup();
      }
    });

    it('warns when the transcript was modified in the last minute', async () => {
      const { written, summary } = await sessionOfA();
      await h.touch(written.file, new Date(h.clock.now().getTime() - 30_000));
      expect(await warningsOf(summary)).toEqual(['possibly-in-use']);
    });

    it('warns when the target keeps conversations for less time than the session is old', async () => {
      const { summary } = await sessionOfA();
      expect(await warningsOf(summary)).toEqual([]);
      await writeFile(path.join(h.b.configDir, 'settings.json'), '{"cleanupPeriodDays": 1}');
      expect(await warningsOf(summary)).toEqual(['target-retention-shorter']);
      await writeFile(path.join(h.b.configDir, 'settings.json'), '{}');
      h.clock.set('2027-02-01T00:00:00.000Z');
      expect(await warningsOf(summary)).toEqual(['target-retention-shorter']);
    });

    it('assumes the default retention when the setting is unreadable and skips undated sessions', async () => {
      const { summary } = await sessionOfA();
      h.clock.set('2027-02-01T00:00:00.000Z');
      const unreadable = service({
        layout: layoutWith({
          readCleanupPeriodDays: async () => {
            throw new AwmError('AWM-FS-002');
          },
        }),
      });
      expect((await unreadable.plan(summary, h.b.id, 'fork')).warnings).toEqual([
        'target-retention-shorter',
      ]);
      const undatedReader: TranscriptReader = {
        read: async (file, options) => {
          const { createdAt: _createdAt, ...meta } = await h.reader.read(file, options);
          return meta;
        },
      };
      const { createdAt: _created, ...rest } = summary;
      const undated = { ...rest, modifiedAt: 'not a date' };
      const plan = await service({ reader: undatedReader }).plan(undated, h.b.id, 'fork');
      expect(plan.warnings).toEqual([]);
    });

    it('warns about transcripts larger than 50 MB', async () => {
      const { written, summary } = await sessionOfA();
      await truncate(written.file, LARGE_TRANSCRIPT_BYTES + 1);
      await h.touch(written.file, h.minutesAgo(60));
      expect(await warningsOf(summary)).toEqual(['large-transcript']);
    });

    it('warns that checkpoints travel neither with a fork nor with a copy', async () => {
      const { written, summary } = await sessionOfA();
      await createFileHistoryDir(h.a.configDir, written.sessionId);
      expect(await warningsOf(summary, 'fork')).toEqual(['checkpoints-not-copied']);
      expect(await warningsOf(summary, 'copy')).toEqual(['checkpoints-not-copied']);
    });

    it('warns when the target account is signed out', async () => {
      const signedOut = await SessionHarness.create({
        accounts: [
          { label: 'Client A', orgId: ORG_A },
          { label: 'Client B', orgId: ORG_B, outcome: 'unauthenticated' },
        ],
      });
      try {
        const folder = await signedOut.folder('app');
        signedOut.open(folder);
        await signedOut.share(folder, signedOut.a, signedOut.b);
        const written = await signedOut.write(signedOut.a, conversation(1, folder));
        const summary = await signedOut.summaryOf(written);
        const plan = await signedOut.importService.plan(summary, signedOut.b.id, 'fork');
        expect(plan.warnings).toEqual(['target-signed-out']);
      } finally {
        await signedOut.cleanup();
      }
    });
  });

  describe('refusals', () => {
    it('refuses summaries that do not name a transcript of their own account folder', async () => {
      const { summary } = await sessionOfA();
      const otherFolder = {
        ...summary,
        location: { ...summary.location, configDir: h.b.configDir },
      };
      const otherFile = {
        ...summary,
        location: {
          ...summary.location,
          filePath: path.join(h.root, `${summary.sessionId}.jsonl`),
        },
      };
      await expectAwmError(h.importService.plan(otherFolder, h.b.id, 'copy'), 'AWM-VAL-001');
      await expectAwmError(h.importService.plan(otherFile, h.b.id, 'copy'), 'AWM-VAL-001');
    });

    it('refuses malformed input', async () => {
      const { summary } = await sessionOfA();
      await expectAwmError(h.importService.plan(summary, '', 'fork'), 'AWM-VAL-001');
      await expectAwmError(
        h.importService.plan(summary, h.b.id, 'move' as unknown as ImportMethod),
        'AWM-VAL-001',
      );
      await expectAwmError(
        h.importService.plan({ ...summary, sessionId: 'x' }, h.b.id, 'fork'),
        'AWM-VAL-001',
      );
    });

    it('refuses unknown accounts and transcripts that are gone', async () => {
      const { written, summary } = await sessionOfA();
      await expectAwmError(
        h.importService.plan(summary, testUuid(9, 'acc0000a'), 'fork'),
        'AWM-CFG-006',
      );
      await h.remove(written.file);
      await expectAwmError(h.importService.plan(summary, h.b.id, 'fork'), 'AWM-SES-001');
    });

    it('refuses copy destinations that are files or links', async () => {
      const { summary } = await sessionOfA();
      await mkdir(h.projectsDir(h.b), { recursive: true });
      await writeFile(targetProject(), 'a file where the project folder belongs');
      await expectAwmError(h.importService.plan(summary, h.b.id, 'copy'), 'AWM-FS-010');
      await h.remove(targetProject());
      const elsewhere = path.join(h.root, 'elsewhere');
      await mkdir(elsewhere);
      await symlink(elsewhere, targetProject(), linkType);
      await expectAwmError(h.importService.plan(summary, h.b.id, 'copy'), 'AWM-FS-005');
      expect(await readdir(elsewhere)).toEqual([]);
    });

    posixIt('refuses a transcript that is no longer a regular file', async () => {
      const { written, summary } = await sessionOfA();
      const unchecked = service({
        layout: layoutWith({
          sessionArtifacts: async () => ({ transcript: written.file, sidecarDirs: [] }),
        }),
      });
      await h.remove(written.file);
      await mkdir(written.file);
      await expectAwmError(unchecked.plan(summary, h.b.id, 'fork'), 'AWM-FS-002');
      await h.remove(written.file);
      await symlink(path.join(h.root, 'anything'), written.file);
      await expectAwmError(unchecked.plan(summary, h.b.id, 'fork'), 'AWM-FS-005');
      await h.remove(written.file);
      await expectAwmError(unchecked.plan(summary, h.b.id, 'fork'), 'AWM-SES-001');
    });
  });
});

/** A summary built by hand from a written session (used when no workspace is open). */
async function summaryWithoutCatalog(written: WrittenSession): Promise<SessionSummary> {
  return {
    sessionId: written.sessionId,
    location: {
      accountId: h.a.id,
      configDir: h.a.configDir,
      projectDirName: written.projectDirName,
      filePath: written.file,
      viaSharedStore: false,
    },
    modifiedAt: h.minutesAgo(60).toISOString(),
    sizeBytes: (await stat(written.file)).size,
    health: 'ok',
  };
}

describe('execute: fork', () => {
  it('records provenance, then launches the fork terminal as the target account', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'fork');
    const result = await h.importService.execute(plan);
    expect(h.terminal.launched).toHaveLength(1);
    expect(h.terminal.launched[0]?.spec).toEqual(plan.forkSpec);
    expect(h.terminal.launched[0]?.shown).toBe(true);
    expect((await h.registry.read()).importRecords).toEqual([
      {
        id: result.provenanceId,
        method: 'fork',
        sessionId: summary.sessionId,
        sourceAccountId: h.a.id,
        targetAccountId: h.b.id,
        workspaceKey: await h.folderKey(app),
        at: T0,
      },
    ]);
    expect(result).toEqual({ method: 'fork', provenanceId: result.provenanceId });
  });

  it('withdraws the record when the terminal cannot be started', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'fork');
    h.terminal.onLaunch = () => {
      throw new Error('terminal could not be created');
    };
    await expectAwmError(h.importService.execute(plan), 'AWM-PROC-001');
    expect((await h.registry.read()).importRecords).toEqual([]);
    h.terminal.onLaunch = () => {
      h.registry.failNextUpdate = new Error('registry unavailable');
      throw new Error('terminal could not be created');
    };
    await expectAwmError(h.importService.execute(plan), 'AWM-PROC-001');
    expect((await h.registry.read()).importRecords).toHaveLength(1);
    expect(h.logText()).toContain('Record of an import that did not start could not be withdrawn');
  });

  it('refuses a target whose own folder is missing (Claude Code would create it)', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'fork');
    await h.remove(h.b.configDir);
    await expectAwmError(h.importService.execute(plan), 'AWM-CFG-001');
    expect(h.terminal.launched).toEqual([]);
    expect((await h.registry.read()).importRecords).toEqual([]);
  });
});

describe('execute: copy', () => {
  it('copies the session in one journaled transaction and records its provenance', async () => {
    const { written, summary } = await sessionOfA();
    await createSessionSidecarDirs(written.projectDir, written.sessionId);
    await createSessionSidecarDirs(written.projectDir, written.sessionId, ['mcp-tasks']);
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    const result = await h.importService.execute(plan);

    const copied = targetFile(written.sessionId);
    expect(await sha256(copied)).toBe(await sha256(written.file));
    expect((await stat(copied)).mtime.toISOString()).toBe(T0);
    const sessionDir = path.join(targetProject(), written.sessionId);
    expect((await readdir(sessionDir)).sort()).toEqual(['subagents', 'tool-results']);
    expect(await readdir(path.join(sessionDir, 'subagents'))).toEqual(['agent-synthetic.jsonl']);

    const journals = await h.transactions.list();
    expect(journals).toHaveLength(1);
    const journal = journals[0];
    expect(journal?.status).toBe('committed');
    expect(journal?.operation).toBe(IMPORT_OPERATION);
    expect(journal?.steps.map((step) => step.action)).toEqual([
      STEP_ACTIONS.mkdir,
      STEP_ACTIONS.mkdir,
      STEP_ACTIONS.copyFile,
      STEP_ACTIONS.mkdir,
      STEP_ACTIONS.copyDir,
      STEP_ACTIONS.copyDir,
      SESSION_STEP_ACTIONS.setTimes,
      SESSION_STEP_ACTIONS.recordImport,
    ]);
    expect(journal?.steps.some((step) => step.description.includes(h.home))).toBe(false);
    // Every copy is journaled with the temporary name it is written to and the identity it must have.
    const copyFile = journal?.steps.find((step) => step.action === STEP_ACTIONS.copyFile);
    expect(copyFile?.params.sha256).toBe(await sha256(written.file));
    expect(path.dirname(copyFile?.params.temp ?? '')).toBe(targetProject());
    expect(path.basename(copyFile?.params.temp ?? '')).toMatch(
      /^\.[0-9a-f-]{36}\.jsonl\.[0-9a-f-]{36}\.awm-tmp$/,
    );
    for (const step of journal?.steps.filter((s) => s.action === STEP_ACTIONS.copyDir) ?? []) {
      expect(step.params.tree).toMatch(/^[0-9a-f]{64}$/);
      expect(path.basename(step.params.temp ?? '')).toMatch(/\.awm-tmp$/);
    }
    // Nothing temporary is left behind in the target account.
    expect((await readdir(targetProject())).sort()).toEqual(
      [written.sessionId, `${written.sessionId}.jsonl`].sort(),
    );

    expect(result).toEqual({
      method: 'copy',
      transactionId: journal?.id,
      backupId: journal?.backupId,
      provenanceId: result.provenanceId,
    });
    const backup = await h.backup.get(result.backupId ?? '');
    expect(backup).toMatchObject({ kind: 'automatic', operation: IMPORT_OPERATION, files: [] });
    expect((await h.registry.read()).importRecords).toEqual([
      {
        id: result.provenanceId,
        method: 'copy',
        sessionId: written.sessionId,
        sourceAccountId: h.a.id,
        targetAccountId: h.b.id,
        sourceSha256: await sha256(written.file),
        workspaceKey: await h.folderKey(app),
        at: T0,
        transactionId: journal?.id,
      },
    ]);
  });

  it('backs up an existing target project folder and creates only missing folders', async () => {
    const { written, summary } = await sessionOfA();
    const existing = await h.write(h.b, conversation(7, app));
    await createSessionSidecarDirs(written.projectDir, written.sessionId, ['tool-results']);
    await mkdir(path.join(existing.projectDir, written.sessionId));
    const result = await h.importService.execute(
      await h.importService.plan(summary, h.b.id, 'copy'),
    );
    const backup = await h.backup.get(result.backupId ?? '');
    expect(backup.files.map((file) => file.originalPath)).toEqual([existing.file]);
    const [journal] = await h.transactions.list();
    expect(journal?.steps.map((step) => step.action)).toEqual([
      STEP_ACTIONS.copyFile,
      STEP_ACTIONS.copyDir,
      SESSION_STEP_ACTIONS.setTimes,
      SESSION_STEP_ACTIONS.recordImport,
    ]);
  });

  it('rolls everything back when the copy does not match its source', async () => {
    const { written, summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    const copied = targetFile(written.sessionId);
    // The bytes that were written differ from the confirmed ones (a copy corrupted in transit). They are
    // verified in the temporary file, so the final name is never used.
    h.fs.onCall(
      'sha256File',
      async (args) => {
        await expect(stat(copied)).rejects.toMatchObject({ code: 'ENOENT' });
        await appendFile(String(args[0]), 'tampered\n');
      },
      { when: isTemporaryCopy },
    );
    await expectAwmError(h.importService.execute(plan), 'AWM-FS-009');
    expect(await readdir(h.b.configDir)).toEqual([]);
    expect((await h.registry.read()).importRecords).toEqual([]);
    const [journal] = await h.transactions.list();
    expect(journal?.status).toBe('rolled-back');
    const rollback = path.join(h.dataRoot, 'quarantine', 'rollback');
    const quarantined = (await readdir(rollback)).filter((name) => name !== '.meta');
    expect(quarantined).toHaveLength(1);
    expect(await readFile(path.join(rollback, quarantined[0] ?? ''), 'utf8')).toContain('tampered');
  });

  it('reports AWM-SES-008 when the source is gone or different once a copy did not verify', async () => {
    const { written, summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    h.fs.onCall(
      'sha256File',
      async (args) => {
        await appendFile(String(args[0]), 'not what was confirmed\n');
        await h.remove(written.file);
      },
      { when: isTemporaryCopy },
    );
    const error = await expectAwmError(h.importService.execute(plan), 'AWM-SES-008');
    expect(error.details).toEqual({ field: 'transcript', reason: 'changed-after-confirmation' });
    expect(await readdir(h.b.configDir)).toEqual([]);
    const [journal] = await h.transactions.list();
    expect(journal?.status).toBe('rolled-back');
  });

  it('does not take an unknown device, or a quarantine folder that does not exist yet, for another volume', async () => {
    const { summary } = await sessionOfA();
    const unknownDevice = Object.create(h.fs) as typeof h.fs;
    unknownDevice.stat = async (target: string) => {
      const info = await h.fs.stat(target);
      return info === undefined ? undefined : { ...info, dev: 0 };
    };
    const blind = service({
      fs: unknownDevice,
      quarantineRoot: path.join(h.dataRoot, 'quarantine'),
    });
    expect((await blind.plan(summary, h.b.id, 'copy')).blockers).toEqual([]);

    const nowhere = Object.create(h.fs) as typeof h.fs;
    nowhere.stat = async (target: string) =>
      target.startsWith(h.dataRoot) || path.dirname(target) === target
        ? undefined
        : h.fs.stat(target);
    const rootless = service({
      fs: nowhere,
      quarantineRoot: path.join(h.dataRoot, 'quarantine'),
    });
    expect((await rootless.plan(summary, h.b.id, 'copy')).blockers).toEqual([]);

    // The quarantine folder is created on first use: its nearest existing ancestor decides.
    const fresh = service({ quarantineRoot: path.join(h.dataRoot, 'not', 'yet', 'there') });
    expect((await fresh.plan(summary, h.b.id, 'copy')).blockers).toEqual([]);
    const otherVolume = Object.create(h.fs) as typeof h.fs;
    otherVolume.stat = async (target: string) => {
      const info = await h.fs.stat(target);
      return info !== undefined && target.startsWith(h.b.configDir)
        ? { ...info, dev: info.dev + 1 }
        : info;
    };
    const split = service({ fs: otherVolume, quarantineRoot: h.quarantine.rootPath });
    expect((await split.plan(summary, h.b.id, 'copy')).blockers).toEqual([
      'target-on-other-volume',
    ]);
    expect((await split.plan(summary, h.b.id, 'fork')).blockers).toEqual([]);
  });

  it('rolls the copy back when the provenance record cannot be stored', async () => {
    const { written, summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    h.registry.failNextUpdate = new AwmError('AWM-CONC-002');
    await expectAwmError(h.importService.execute(plan), 'AWM-CONC-002');
    await expect(stat(targetFile(written.sessionId))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(h.b.configDir)).toEqual([]);
    expect((await h.registry.read()).importRecords).toEqual([]);
  });

  it('keeps a completed import when only linking the record to its journal fails', async () => {
    const { summary } = await sessionOfA();
    let updates = 0;
    const flaky = service({
      registry: {
        readOnly: false,
        update: async (mutation) => {
          updates += 1;
          if (updates === 1) throw new Error('registry busy');
          return h.registry.update(mutation);
        },
      },
    });
    const result = await flaky.execute(await flaky.plan(summary, h.b.id, 'copy'));
    expect(result.transactionId).toBeDefined();
    const [record] = (await h.registry.read()).importRecords;
    expect(record?.id).toBe(result.provenanceId);
    expect(record?.transactionId).toBeUndefined();
    expect(h.logText()).toContain('Import record could not be linked to its transaction');
  });

  it('refuses a copy into a target whose folder is missing', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    await h.remove(h.b.configDir);
    await expectAwmError(h.importService.execute(plan), 'AWM-CFG-001');
    expect(await h.transactions.list()).toEqual([]);
  });
});

describe('execute: refusals', () => {
  async function refuses(
    summary: SessionSummary,
    method: ImportMethod,
    code: ErrorCode,
  ): Promise<void> {
    const plan = await h.importService.plan(summary, h.b.id, method);
    expect(plan.blockers.length).toBeGreaterThan(0);
    await expectAwmError(h.importService.execute(plan), code);
    expect(h.terminal.launched).toEqual([]);
    expect(await h.transactions.list()).toEqual([]);
  }

  it('maps a missing grant to AWM-SES-006 even when it was revoked after planning', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    h.history.revokeAll();
    const error = await expectAwmError(h.importService.execute(plan), 'AWM-SES-006');
    expect(error.details).toMatchObject({ reason: 'policy-denies', blockers: 'policy-denies' });
    expect(await h.transactions.list()).toEqual([]);
    expect(h.logText()).toContain('Session import did not run or did not complete');
  });

  it('maps the same account to AWM-VAL-001', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    await expectAwmError(
      h.importService.execute({ ...plan, targetAccountId: h.a.id }),
      'AWM-VAL-001',
    );
  });

  it('maps restricted sessions to AWM-SES-006', async () => {
    const { summary } = await sessionOfA(conversation(1, app, { restricted: ['ldr'] }));
    await refuses(summary, 'fork', 'AWM-SES-006');
  });

  it('maps corrupted transcripts to AWM-SES-002 and unknown formats to AWM-SES-003', async () => {
    const broken = await sessionOfA(
      new TranscriptBuilder({ sessionId: testUuid(1), cwd: app })
        .raw('{x')
        .user('q')
        .assistant('a'),
    );
    await refuses(broken.summary, 'copy', 'AWM-SES-002');
    const future = await sessionOfA(
      new TranscriptBuilder({ sessionId: testUuid(2), cwd: app }).record({
        type: 'future',
        cwd: app,
      }),
    );
    expect(future.summary.health).toBe('unsupported-format');
    await refuses(future.summary, 'copy', 'AWM-SES-003');
  });

  it('maps a missing cwd to AWM-SES-003 and a different cwd to AWM-CMP-006', async () => {
    h.currentWorkspace = { key: await h.folderKey(app), path: app };
    const noCwd = await h.write(h.a, withoutCwd(1), { projectDirName: encodeProjectDirName(app) });
    await refuses(await listed(noCwd), 'copy', 'AWM-SES-003');
    const sub = await h.folder('app', 'sub');
    const nested = await h.write(h.a, conversation(2, sub), {
      projectDirName: encodeProjectDirName(app),
    });
    await refuses(await listed(nested), 'fork', 'AWM-CMP-006');
  });

  it('maps a duplicate session id to AWM-SES-005', async () => {
    const { summary } = await sessionOfA();
    await h.write(h.b, conversation(1, app));
    await refuses(summary, 'copy', 'AWM-SES-005');
  });

  it('maps an old CLI to AWM-CMP-002 and a missing CLI to AWM-CMP-001', async () => {
    const { summary } = await sessionOfA();
    h.runtime.installationValue = installation('2.1.300', HOST_CLAUDE_EXECUTABLE);
    h.runtime.capabilitiesValue = capabilitiesFor({ major: 2, minor: 1, patch: 300 });
    await refuses(summary, 'fork', 'AWM-CMP-002');
    h.runtime.installationValue = { candidates: [], selectionReason: 'none' };
    await refuses(summary, 'fork', 'AWM-CMP-001');
  });

  it('refuses untrusted workspaces before touching the file system', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'fork');
    h.trusted = false;
    h.fs.calls.length = 0;
    await expectAwmError(h.importService.execute(plan), 'AWM-PERM-002');
    expect(h.fs.calls).toEqual([]);
    expect(h.terminal.launched).toEqual([]);
  });

  it('maps a workspace that loses trust while the import is checked to AWM-PERM-002', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'fork');
    const flipping = service({ trust: { assert: () => undefined, check: () => false } });
    const error = await expectAwmError(flipping.execute(plan), 'AWM-PERM-002');
    expect(error.details).toMatchObject({ reason: 'untrusted-workspace' });
    expect(h.terminal.launched).toEqual([]);
  });

  it('refuses while the registry is read-only', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    const readOnly = service({
      registry: { readOnly: true, update: (mutation) => h.registry.update(mutation) },
    });
    await expectAwmError(readOnly.execute(plan), 'AWM-CFG-004');
    expect(await h.transactions.list()).toEqual([]);
  });

  it('refuses plans that no longer match what the user confirmed', async () => {
    const { written, summary } = await sessionOfA();
    const fork = await h.importService.plan(summary, h.b.id, 'fork');
    const copy = await h.importService.plan(summary, h.b.id, 'copy');
    // A plan that does not belong to this request: AWM-VAL-001.
    const stale = async (plan: SessionImportPlan, field: string): Promise<void> => {
      const error = await expectAwmError(h.importService.execute(plan), 'AWM-VAL-001');
      expect(error.details).toEqual({ field, reason: 'stale-plan' });
    };
    // The conversation is no longer what the user confirmed: AWM-SES-008 (was AWM-VAL-001 'stale-plan').
    const changed = async (plan: SessionImportPlan, field: string): Promise<void> => {
      const error = await expectAwmError(h.importService.execute(plan), 'AWM-SES-008');
      expect(error.details).toEqual({ field, reason: 'changed-after-confirmation' });
    };
    await stale({ ...fork, sourceAccountId: h.b.id }, 'sourceAccountId');
    await changed({ ...fork, cwd: h.root }, 'cwd');
    await changed({ ...copy, copies: [] }, 'copies');
    await stale({ ...fork, forkSpec: undefined }, 'forkSpec');
    const spec = fork.forkSpec;
    if (spec === undefined) throw new Error('no fork spec');
    await stale({ ...fork, forkSpec: { ...spec, args: ['--resume', written.file] } }, 'forkSpec');
    await h.touch(written.file, h.clock.now());
    await changed(fork, 'warnings');
    expect(h.terminal.launched).toEqual([]);
  });

  it('binds the consent to the content of the transcript (AWM-SES-008 when it changed)', async () => {
    const { written, summary } = await sessionOfA();
    const fork = await h.importService.plan(summary, h.b.id, 'fork');
    const copy = await h.importService.plan(summary, h.b.id, 'copy');
    expect(copy.sourceIdentity).toEqual({
      sizeBytes: (await stat(written.file)).size,
      mtimeMs: (await stat(written.file)).mtimeMs,
      sha256: await sha256(written.file),
    });
    expect(fork.sourceIdentity?.sha256).toBe(copy.sourceIdentity?.sha256);

    // Same size, same modification time, other content: only the hash can tell.
    const original = await readFile(written.file, 'utf8');
    const modified = await stat(written.file);
    await writeFile(written.file, original.replace('"cwd"', '"cwD"'));
    await h.touch(written.file, modified.mtime);
    expect((await stat(written.file)).size).toBe(modified.size);
    for (const plan of [fork, copy]) {
      const error = await expectAwmError(h.importService.execute(plan), 'AWM-SES-008');
      expect(error.details).toEqual({ field: 'transcript', reason: 'changed-after-confirmation' });
    }
    expect(h.terminal.launched).toEqual([]);
    expect(await readdir(h.b.configDir)).toEqual([]);
    expect(await h.transactions.list()).toEqual([]);

    // A plan without the identity the user confirmed is malformed, not stale.
    await writeFile(written.file, original);
    await h.touch(written.file, modified.mtime);
    const { sourceIdentity: _dropped, ...unbound } = copy;
    const missing = await expectAwmError(h.importService.execute(unbound), 'AWM-VAL-001');
    expect(missing.details).toEqual({ field: 'plan.sourceIdentity', reason: 'missing' });
    const forged = { ...copy, sourceIdentity: { ...copy.sourceIdentity, sha256: 'not-a-hash' } };
    await expectAwmError(
      h.importService.execute(forged as unknown as SessionImportPlan),
      'AWM-VAL-001',
    );
    // Unchanged again: the confirmed plan runs.
    expect((await h.importService.execute(copy)).method).toBe('copy');
  });

  it('runs one import of a session into an account at a time', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'copy');
    const first = h.importService.execute(plan);
    await expectAwmError(h.importService.execute(plan), 'AWM-CONC-003');
    await first;
    await expectAwmError(h.importService.execute(plan), 'AWM-SES-005');
  });

  it('refuses malformed plans', async () => {
    const { summary } = await sessionOfA();
    const plan = await h.importService.plan(summary, h.b.id, 'fork');
    const malformed: unknown[] = [
      null,
      { ...plan, method: 'move' },
      {
        ...plan,
        session: { ...summary, location: { ...summary.location, viaSharedStore: true } },
      },
      { ...plan, sourceAccountId: 7 },
      { ...plan, cwd: 7 },
      { ...plan, blockers: ['nope'] },
      { ...plan, warnings: ['nope'] },
      { ...plan, warnings: 'nope' },
      { ...plan, copies: [{ source: 'relative', destination: '/x', kind: 'file' }] },
      { ...plan, copies: [{ source: '/x', destination: '/y', kind: 'link' }] },
      { ...plan, copies: [null] },
      { ...plan, bytes: Number.NaN },
      { ...plan, forkSpec: 'spec' },
    ];
    for (const value of malformed) {
      await expectAwmError(h.importService.execute(value as SessionImportPlan), 'AWM-VAL-001');
    }
  });
});

describe('journal descriptions', () => {
  it('stay display-safe and bounded for very long paths', async () => {
    const long = await SessionHarness.create({
      accounts: [
        { label: 'Client A', orgId: ORG_A },
        { label: 'Client B', orgId: ORG_B, folderName: 'b'.repeat(200) },
      ],
    });
    try {
      const folder = await long.folder('p'.repeat(150), 'q'.repeat(150));
      long.open(folder);
      await long.share(folder, long.a, long.b);
      const written = await long.write(long.a, conversation(1, folder));
      await createSessionSidecarDirs(written.projectDir, written.sessionId, ['subagents']);
      const summary = await long.summaryOf(written, long.a);
      await long.importService.execute(await long.importService.plan(summary, long.b.id, 'copy'));
      const [journal] = await long.transactions.list();
      const descriptions = journal?.steps.map((step) => step.description) ?? [];
      expect(descriptions.some((text) => text.includes('…'))).toBe(true);
      for (const text of descriptions) {
        expect(text.length).toBeLessThan(500);
        expect(text).not.toContain(long.home);
      }
    } finally {
      await long.cleanup();
    }
  });
});

describe('provenance and registration', () => {
  it('registers its step handlers once per transaction manager', () => {
    expect(() => service({})).not.toThrow();
  });

  it('surfaces other registration failures', () => {
    expect(() =>
      service({
        transactions: {
          run: (request) => h.transactions.run(request),
          registerHandler: () => {
            throw new AwmError('AWM-VAL-001', { details: { reason: 'invalid-action' } });
          },
        },
      }),
    ).toThrow(AwmError);
  });

  it('keeps the provenance list bounded (oldest records dropped)', async () => {
    const { summary } = await sessionOfA();
    const old = Array.from({ length: MAX_IMPORT_RECORDS }, (_, n) => ({
      id: testUuid(n + 1, 'dddddddd'),
      method: 'fork' as const,
      sessionId: testUuid(n + 1),
      sourceAccountId: h.a.id,
      targetAccountId: h.b.id,
      at: T0,
    }));
    h.registry.externalChange((doc) => ({ ...doc, importRecords: old }));
    const result = await h.importService.execute(
      await h.importService.plan(summary, h.b.id, 'fork'),
    );
    const { importRecords } = await h.registry.read();
    expect(importRecords).toHaveLength(MAX_IMPORT_RECORDS);
    expect(importRecords[0]?.id).toBe(testUuid(2, 'dddddddd'));
    expect(importRecords.at(-1)?.id).toBe(result.provenanceId);
  });
});
