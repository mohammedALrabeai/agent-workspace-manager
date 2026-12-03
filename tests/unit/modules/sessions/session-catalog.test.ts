/**
 * FileSessionCatalog on synthetic config trees (real NodeFileSystem, layout and bounded reader in a temp
 * directory): recorded-cwd matching, title/preview derivation and the previews setting, health filtering,
 * text filter, ordering, per-account cap, history map, duplicates, collisions, long folder names, cache
 * invalidation and the handling of unreadable entries.
 */
import { mkdir, rename, stat, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { encodeProjectDirName } from '../../../../src/adapters/claude/storage';
import { createPathService } from '../../../../src/adapters/platforms';
import { AwmError } from '../../../../src/core/errors';
import type { AccountView } from '../../../../src/modules/accounts/types';
import {
  DEFAULT_MAX_SESSIONS_PER_ACCOUNT,
  FileSessionCatalog,
  MAX_RESOLVED_PATHS,
  type SessionQuery,
} from '../../../../src/modules/sessions';
import { TranscriptBuilder, testUuid } from '../../../fixtures/transcripts/builder';
import { expectAwmError } from '../../../fixtures/transcripts/support';
import { errnoError, pathEndsWith } from '../recovery/recovery-test-support';
import { ORG_A, ORG_B, OWNER_A, SessionHarness } from './support/session-harness';

const isWindows = process.platform === 'win32';
const posixIt = it.skipIf(isWindows);
const SHOW_PREVIEWS = 'agentWorkspaceManager.sessions.showPreviews';
const MAX_PER_ACCOUNT = 'agentWorkspaceManager.sessions.maxPerAccount';

let h: SessionHarness;
let app: string;

beforeEach(async () => {
  h = await SessionHarness.create();
  app = await h.folder('app');
  h.open(app);
});

afterEach(async () => {
  await h.cleanup();
});

function query(overrides: Partial<SessionQuery> = {}): SessionQuery {
  return { workspaceFolders: [app], accountIds: [h.a.id, h.b.id], ...overrides };
}

/** A conversation whose records carry no cwd at all (older or foreign writers). */
function withoutCwd(n: number): { sessionId: string; text: string } {
  const sessionId = testUuid(n);
  const lines = [
    {
      type: 'user',
      sessionId,
      uuid: testUuid(1, 'bbbbbbbb'),
      message: { role: 'user', content: 'hi' },
    },
    { type: 'assistant', sessionId, uuid: testUuid(2, 'bbbbbbbb'), message: { role: 'assistant' } },
  ];
  return { sessionId, text: lines.map((line) => `${JSON.stringify(line)}\n`).join('') };
}

describe('listing', () => {
  it('lists the sessions of the workspace with metadata derived from the transcript', async () => {
    const written = await h.write(
      h.a,
      h.typical(1, app, { gitBranch: 'feature/x' }).customTitle('Custom name'),
      { modifiedAt: h.minutesAgo(5) },
    );
    const result = await h.catalog.list(query());
    expect(result).toEqual({
      sessions: [
        {
          sessionId: written.sessionId,
          location: {
            accountId: h.a.id,
            configDir: h.a.configDir,
            projectDirName: encodeProjectDirName(app),
            filePath: written.file,
            viaSharedStore: false,
          },
          cwd: app,
          title: 'Custom name',
          preview: 'Add a synthetic feature to the demo app',
          gitBranch: 'feature/x',
          cliVersion: '2.1.334',
          createdAt: '2026-11-30T10:00:01.000Z',
          modifiedAt: h.minutesAgo(5).toISOString(),
          sizeBytes: (await stat(written.file)).size,
          health: 'ok',
          owner: {
            accountUuid: testUuid(1, '11111111'),
            organizationUuid: testUuid(2, '22222222'),
            restricted: [],
          },
        },
      ],
      countsByAccount: { [h.a.id]: 1, [h.b.id]: 0 },
      truncated: false,
      anomalies: [],
      collisions: [],
    });
  });

  it('passes the ownership facts of the transcript on (identifiers only)', async () => {
    const restricted = await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(1), cwd: app })
        .user('prompt')
        .assistant('reply')
        .sessionOwner({ accountUuid: OWNER_A, organizationUuid: ORG_A, restricted: ['ldr'] })
        .hybridOrganization({ organizationUuid: ORG_B })
        .sessionOwner({ accountUuid: OWNER_A, organizationUuid: ORG_A }),
    );
    const hybridOnly = await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(2), cwd: app })
        .user('prompt')
        .assistant('reply')
        .hybridOrganization({ organizationUuid: ORG_B, accountUuid: OWNER_A }),
    );
    const older = await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(3), cwd: app, version: '2.1.221' })
        .user('prompt')
        .assistant('reply'),
    );
    expect((await h.summaryOf(restricted, h.a)).owner).toEqual({
      accountUuid: OWNER_A,
      organizationUuid: ORG_A,
      restricted: ['ldr'],
      hybridOrganizationUuids: [ORG_B],
    });
    expect((await h.summaryOf(hybridOnly, h.a)).owner).toEqual({
      restricted: [],
      hybridOrganizationUuids: [ORG_B],
    });
    expect(await h.summaryOf(older, h.a)).not.toHaveProperty('owner');
  });

  it('derives the title from the AI title, then the last prompt, then the summary', async () => {
    const ai = await h.write(h.a, h.typical(1, app));
    const prompts = await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(2), cwd: app })
        .user('first prompt')
        .assistant('reply')
        .lastPrompt('latest prompt')
        .summary('a summary'),
    );
    const titles = async (): Promise<Record<string, unknown>> => {
      const { sessions } = await h.catalog.list(query());
      return Object.fromEntries(sessions.map((s) => [s.sessionId, [s.title, s.preview]]));
    };
    expect(await titles()).toEqual({
      [ai.sessionId]: ['Synthetic feature work', 'Add a synthetic feature to the demo app'],
      [prompts.sessionId]: ['latest prompt', 'first prompt'],
    });
    await h.settingsPort.update(SHOW_PREVIEWS, false, 'global');
    expect(await titles()).toEqual({
      [ai.sessionId]: ['Synthetic feature work', undefined],
      [prompts.sessionId]: ['a summary', undefined],
    });
  });

  it('never searches prompt previews while previews are off', async () => {
    await h.write(h.a, h.typical(1, app));
    await h.settingsPort.update(SHOW_PREVIEWS, false, 'global');
    expect((await h.catalog.list(query({ text: 'demo app' }))).sessions).toEqual([]);
    expect((await h.catalog.list(query({ text: 'synthetic feature work' }))).sessions).toHaveLength(
      1,
    );
  });

  it('reports the version of the last writer', async () => {
    const builder = new TranscriptBuilder({ sessionId: testUuid(1), cwd: app, version: '2.1.300' })
      .user('q')
      .assistant('a');
    builder.record({ type: 'assistant', version: '2.1.334', message: { role: 'assistant' } });
    await h.write(h.a, builder);
    const [summary] = (await h.catalog.list(query())).sessions;
    expect(summary?.cliVersion).toBe('2.1.334');
  });

  it('hides subagent transcripts, files without messages and names that are not transcripts', async () => {
    const real = await h.write(h.a, h.typical(1, app));
    await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(2), cwd: app, isSidechain: true })
        .user('subagent task')
        .assistant('done'),
    );
    await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(3), cwd: app }).fileHistorySnapshot(),
    );
    await writeFile(path.join(real.projectDir, 'agent-1234.jsonl'), h.typical(4, app).text());
    await writeFile(path.join(real.projectDir, `${testUuid(5)}.jsonl.superseded-1`), 'x\n');
    await mkdir(path.join(real.projectDir, testUuid(6)), { recursive: true });
    const result = await h.catalog.list(query());
    expect(result.sessions.map((s) => s.sessionId)).toEqual([real.sessionId]);
    expect(result.anomalies).toEqual([]);
  });

  it('lists damaged transcripts only when unhealthy sessions are requested', async () => {
    const ok = await h.write(h.a, h.typical(1, app));
    const corrupted = await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(2), cwd: app })
        .raw('{not json')
        .user('q')
        .assistant('a'),
    );
    const unsupported = await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(3), cwd: app }).record({
        type: 'record-of-the-future',
        cwd: app,
      }),
    );
    const garbage = await h.write(
      h.a,
      { sessionId: testUuid(4), text: 'garbage without any json\n' },
      { projectDirName: encodeProjectDirName(app) },
    );
    expect((await h.catalog.list(query())).sessions.map((s) => s.sessionId)).toEqual([
      ok.sessionId,
    ]);
    const all = await h.catalog.list(query({ includeUnhealthy: true }));
    expect(Object.fromEntries(all.sessions.map((s) => [s.sessionId, s.health]))).toEqual({
      [ok.sessionId]: 'ok',
      [corrupted.sessionId]: 'corrupted',
      [unsupported.sessionId]: 'unsupported-format',
      [garbage.sessionId]: 'corrupted',
    });
    expect(all.countsByAccount[h.a.id]).toBe(4);
  });

  it('accepts sessions started in a sub-folder of the workspace folder', async () => {
    const sub = await h.folder('app', 'packages', 'core');
    const written = await h.write(h.a, h.typical(1, sub), {
      projectDirName: encodeProjectDirName(app),
    });
    const [summary] = (await h.catalog.list(query())).sessions;
    expect(summary?.sessionId).toBe(written.sessionId);
    expect(summary?.cwd).toBe(sub);
  });

  it('matches a workspace folder given through a link by its real location', async () => {
    const written = await h.write(h.a, h.typical(1, app));
    const link = path.join(h.root, 'link-to-app');
    await symlink(app, link, isWindows ? 'junction' : 'dir');
    const result = await h.catalog.list(query({ workspaceFolders: [link, `${app}${path.sep}`] }));
    expect(result.sessions.map((s) => s.sessionId)).toEqual([written.sessionId]);
  });

  it('lists sessions without a recorded cwd only from the exactly named folder', async () => {
    const written = await h.write(h.a, withoutCwd(1), {
      projectDirName: encodeProjectDirName(app),
    });
    const [summary] = (await h.catalog.list(query())).sessions;
    expect(summary?.sessionId).toBe(written.sessionId);
    expect(summary?.cwd).toBeUndefined();
  });

  it('returns nothing for an empty workspace or no accounts', async () => {
    await h.write(h.a, h.typical(1, app));
    expect(await h.catalog.list(query({ workspaceFolders: [] }))).toEqual({
      sessions: [],
      countsByAccount: {},
      truncated: false,
      anomalies: [],
      collisions: [],
    });
    expect((await h.catalog.list(query({ accountIds: [] }))).sessions).toEqual([]);
  });

  it('counts accounts without a projects folder as empty and skips accounts that are not managed', async () => {
    await h.write(h.a, h.typical(1, app));
    const result = await h.catalog.list(query({ accountIds: [h.b.id, testUuid(99, 'acc0000a')] }));
    expect(result.countsByAccount).toEqual({ [h.b.id]: 0 });
    expect(result.sessions).toEqual([]);
  });
});

describe('filtering, ordering and limits', () => {
  it('filters case-insensitively on title, preview, last prompt, branch and id', async () => {
    const titled = await h.write(h.a, h.typical(1, app).customTitle('Fix LOGIN flow'));
    const branch = await h.write(h.a, h.typical(2, app, { gitBranch: 'release/مشروع' }));
    const prompt = await h.write(
      h.a,
      new TranscriptBuilder({ sessionId: testUuid(3), cwd: app })
        .user('Explain the parser')
        .assistant('ok')
        .aiTitle('Parser')
        .lastPrompt('Now refactor the TOKENIZER'),
    );
    const ids = async (text: string): Promise<string[]> =>
      (await h.catalog.list(query({ text }))).sessions.map((s) => s.sessionId).sort();
    expect(await ids('login')).toEqual([titled.sessionId]);
    expect(await ids('  مشروع ')).toEqual([branch.sessionId]);
    expect(await ids('tokenizer')).toEqual([prompt.sessionId]);
    expect(await ids('explain THE')).toEqual([prompt.sessionId]);
    expect(await ids(testUuid(2).slice(-6))).toEqual([branch.sessionId]);
    expect(await ids('nothing matches this')).toEqual([]);
    expect(await ids('   ')).toHaveLength(3);
    const filtered = await h.catalog.list(query({ text: 'login' }));
    expect(filtered.countsByAccount).toEqual({ [h.a.id]: 1, [h.b.id]: 0 });
  });

  it('sorts newest first across accounts, the window account first on equal times', async () => {
    const older = await h.write(h.a, h.typical(1, app), { modifiedAt: h.minutesAgo(30) });
    const newest = await h.write(h.b, h.typical(2, app), { modifiedAt: h.minutesAgo(1) });
    const tieA = await h.write(h.a, h.typical(3, app), { modifiedAt: h.minutesAgo(10) });
    const tieB = await h.write(h.b, h.typical(4, app), { modifiedAt: h.minutesAgo(10) });
    const order = async (windowAccountId?: string): Promise<string[]> =>
      (
        await h.catalog.list(query(windowAccountId === undefined ? {} : { windowAccountId }))
      ).sessions.map((s) => s.sessionId);
    expect(await order(h.b.id)).toEqual([
      newest.sessionId,
      tieB.sessionId,
      tieA.sessionId,
      older.sessionId,
    ]);
    expect(await order(h.a.id)).toEqual([
      newest.sessionId,
      tieA.sessionId,
      tieB.sessionId,
      older.sessionId,
    ]);
  });

  it('caps each account at sessions.maxPerAccount, newest first, and counts every match', async () => {
    await h.settingsPort.update(MAX_PER_ACCOUNT, 20, 'global');
    for (let n = 1; n <= 22; n++) {
      await h.write(h.a, h.typical(n, app), { modifiedAt: h.minutesAgo(100 - n) });
    }
    const other = await h.write(h.b, h.typical(50, app), { modifiedAt: h.minutesAgo(500) });
    const result = await h.catalog.list(query());
    const ofA = result.sessions.filter((s) => s.location.accountId === h.a.id);
    expect(ofA).toHaveLength(20);
    expect(ofA[0]?.sessionId).toBe(testUuid(22));
    expect(ofA.map((s) => s.sessionId)).not.toContain(testUuid(1));
    expect(result.sessions.map((s) => s.sessionId)).toContain(other.sessionId);
    expect(result.truncated).toBe(true);
    expect(result.countsByAccount).toEqual({ [h.a.id]: 22, [h.b.id]: 1 });
  });

  it('falls back to the default cap when the setting holds no usable value', async () => {
    expect(DEFAULT_MAX_SESSIONS_PER_ACCOUNT).toBe(300);
    const catalog = new FileSessionCatalog({
      accounts: h.accountService,
      layout: h.layout,
      reader: h.reader,
      fs: h.fs,
      paths: h.platform.paths,
      settings: { current: () => ({ ...h.settings.current(), maxSessionsPerAccount: 0 }) },
      clock: h.clock,
      logger: h.logger,
    });
    await h.write(h.a, h.typical(1, app));
    const result = await catalog.list(query());
    expect(result.sessions).toHaveLength(1);
    expect(result.truncated).toBe(false);
  });

  it('flags the same session id stored in several accounts on every copy', async () => {
    const original = await h.write(h.a, h.typical(1, app));
    const copy = await h.write(h.b, h.typical(1, app), { modifiedAt: h.minutesAgo(2) });
    const single = await h.write(h.a, h.typical(2, app));
    const result = await h.catalog.list(query());
    const byPath = Object.fromEntries(
      result.sessions.map((s) => [s.location.filePath, s.duplicateOf]),
    );
    expect(byPath).toEqual({
      [original.file]: [copy.file],
      [copy.file]: [original.file],
      [single.file]: undefined,
    });
  });
});

describe('recorded cwd versus folder names', () => {
  it('reports punctuation collisions and lists only the sessions of the open folder', async () => {
    const dashed = await h.folder('my-app');
    const underscored = await h.folder('my_app');
    expect(encodeProjectDirName(dashed)).toBe(encodeProjectDirName(underscored));
    h.open(dashed);
    const mine = await h.write(h.a, h.typical(1, dashed));
    await h.write(h.a, h.typical(2, underscored));
    const result = await h.catalog.list(query({ workspaceFolders: [dashed] }));
    expect(result.sessions.map((s) => s.sessionId)).toEqual([mine.sessionId]);
    expect(result.collisions).toEqual([encodeProjectDirName(dashed)]);
    expect(result.countsByAccount[h.a.id]).toBe(1);
    const theirs = await h.catalog.list(query({ workspaceFolders: [underscored] }));
    expect(theirs.sessions.map((s) => s.sessionId)).toEqual([testUuid(2)]);
  });

  it('separates Arabic sibling folders that share one storage folder', async () => {
    const project = await h.folder('مشاريع', 'مشروع');
    const client = await h.folder('مشاريع', 'عميلة');
    expect(encodeProjectDirName(project)).toBe(encodeProjectDirName(client));
    const ours = await h.write(h.a, h.typical(1, project));
    const theirs = await h.write(h.a, h.typical(2, client));
    const forProject = await h.catalog.list(query({ workspaceFolders: [project] }));
    expect(forProject.sessions.map((s) => s.sessionId)).toEqual([ours.sessionId]);
    expect(forProject.collisions).toEqual([encodeProjectDirName(project)]);
    const both = await h.catalog.list(query({ workspaceFolders: [project, client] }));
    expect(both.sessions.map((s) => s.sessionId).sort()).toEqual(
      [ours.sessionId, theirs.sessionId].sort(),
    );
    expect(both.collisions).toEqual([]);
  });

  it('matches NFD spellings of the workspace folder against NFC recorded paths', async () => {
    const nfc = await h.folder('أحمد');
    const written = await h.write(h.a, h.typical(1, nfc));
    const nfd = nfc.normalize('NFD');
    expect(nfd).not.toBe(nfc);
    const result = await h.catalog.list(query({ workspaceFolders: [nfd] }));
    expect(result.sessions.map((s) => s.sessionId)).toEqual([written.sessionId]);
  });

  it('finds long folder names by their 200-character prefix and verifies the recorded cwd', async () => {
    const long = await h.folder('l'.repeat(120), 'm'.repeat(120));
    const exact = encodeProjectDirName(long);
    expect(exact.length).toBeGreaterThan(200);
    const prefix = exact.slice(0, 200);
    const other = path.join(path.dirname(long), `${'m'.repeat(119)}x`);
    const inExact = await h.write(h.a, h.typical(1, long));
    const inVariant = await h.write(h.a, h.typical(2, long), { projectDirName: `${prefix}-zz9` });
    await h.write(h.a, h.typical(3, other), { projectDirName: `${prefix}-abc` });
    await h.write(h.a, withoutCwd(4), { projectDirName: `${prefix}-def` });
    await mkdir(path.join(h.projectsDir(h.a), 'unrelated-folder'));
    const result = await h.catalog.list(query({ workspaceFolders: [long] }));
    expect(
      Object.fromEntries(result.sessions.map((s) => [s.sessionId, s.location.projectDirName])),
    ).toEqual({ [inExact.sessionId]: exact, [inVariant.sessionId]: `${prefix}-zz9` });
    expect(result.collisions).toEqual([]);
  });

  it('compares long-name prefixes case-insensitively only where the platform folds case', async () => {
    const long = await h.folder('l'.repeat(120), 'm'.repeat(120));
    const prefix = encodeProjectDirName(long).slice(0, 200);
    const variant = await h.write(h.a, h.typical(1, long), {
      projectDirName: `${prefix.toUpperCase()}-zz9`,
    });
    const linuxRules = new FileSessionCatalog({
      accounts: h.accountService,
      layout: h.layout,
      reader: h.reader,
      fs: h.fs,
      paths: createPathService({
        platform: { id: 'linux', arch: 'x64', release: 'test' },
        homeDir: h.home,
      }),
      settings: h.settings,
      clock: h.clock,
      logger: h.logger,
    });
    const q = query({ workspaceFolders: [long], accountIds: [h.a.id] });
    // Linux rules read POSIX paths only: on a Windows host the temp folder ("C:\\...") is not an absolute
    // path for them, so the case-sensitive half runs where the host's paths are POSIX paths.
    if (isWindows) {
      await expectAwmError(linuxRules.list(q), 'AWM-VAL-001');
    } else {
      expect((await linuxRules.list(q)).sessions).toEqual([]);
    }
    if (h.platform.info.id !== 'linux') {
      expect((await h.catalog.list(q)).sessions.map((s) => s.sessionId)).toEqual([
        variant.sessionId,
      ]);
    }
  });

  it('still lists the exact folder when the long-name prefix scan cannot read projects/', async () => {
    const long = await h.folder('l'.repeat(120), 'm'.repeat(120));
    const written = await h.write(h.a, h.typical(1, long));
    h.fs.failOn('readdir', errnoError('EACCES'), {
      when: (args) => args[0] === h.projectsDir(h.a),
    });
    const result = await h.catalog.list(query({ workspaceFolders: [long], accountIds: [h.a.id] }));
    expect(result.sessions.map((s) => s.sessionId)).toEqual([written.sessionId]);
    expect(result.anomalies).toEqual([h.platform.paths.toDisplayPath(h.projectsDir(h.a))]);
  });

  it('keeps resolved paths until invalidate()', async () => {
    const first = await h.folder('first');
    const second = await h.folder('second');
    const one = await h.write(h.a, h.typical(1, first));
    const two = await h.write(h.a, h.typical(2, second));
    const link = path.join(h.root, 'current');
    await symlink(first, link, isWindows ? 'junction' : 'dir');
    const ids = async (): Promise<string[]> =>
      (await h.catalog.list(query({ workspaceFolders: [link] }))).sessions.map((s) => s.sessionId);
    expect(await ids()).toEqual([one.sessionId]);
    await h.remove(link);
    await symlink(second, link, isWindows ? 'junction' : 'dir');
    expect(await ids()).toEqual([one.sessionId]);
    h.catalog.invalidate();
    expect(await ids()).toEqual([two.sessionId]);
  });

  it('bounds the cache of resolved paths', async () => {
    expect(MAX_RESOLVED_PATHS).toBe(2000);
    const folders = Array.from({ length: MAX_RESOLVED_PATHS + 5 }, (_, n) =>
      path.join(h.root, 'missing', `f${n}`),
    );
    const written = await h.write(h.a, h.typical(1, app));
    const result = await h.catalog.list(query({ workspaceFolders: [...folders, app] }));
    expect(result.sessions.map((s) => s.sessionId)).toEqual([written.sessionId]);
  });
});

describe('unreadable entries', () => {
  it('reports transcripts the reader cannot read and keeps listing the others', async () => {
    const good = await h.write(h.a, h.typical(1, app));
    const bad = await h.write(h.a, h.typical(2, app));
    h.fs.failOn('readRange', errnoError('EIO'), { when: pathEndsWith(path.basename(bad.file)) });
    const result = await h.catalog.list(query());
    expect(result.sessions.map((s) => s.sessionId)).toEqual([good.sessionId]);
    expect(result.anomalies).toEqual([h.platform.paths.toDisplayPath(bad.file)]);
    expect(h.logText()).toContain('Links or unreadable entries were skipped');
    expect(h.logText()).not.toContain(bad.file);
  });

  it('skips transcripts that vanish while they are listed', async () => {
    const good = await h.write(h.a, h.typical(1, app));
    const gone = await h.write(h.a, h.typical(2, app));
    h.fs.onCall('readRange', () => h.remove(gone.file), {
      when: pathEndsWith(path.basename(gone.file)),
    });
    const result = await h.catalog.list(query());
    expect(result.sessions.map((s) => s.sessionId)).toEqual([good.sessionId]);
    expect(result.anomalies).toEqual([]);
  });

  it('reports project folders and transcripts that cannot be inspected', async () => {
    const written = await h.write(h.a, h.typical(1, app));
    h.fs.failOn('readdir', errnoError('EACCES'), { when: pathEndsWith(written.projectDirName) });
    h.fs.failOn('lstat', errnoError('EIO'), {
      when: pathEndsWith(path.basename(h.b.configDir) + '/projects'),
    });
    await mkdir(h.projectsDir(h.b), { recursive: true });
    const result = await h.catalog.list(query());
    expect(result.sessions).toEqual([]);
    expect(result.anomalies).toEqual(
      [written.projectDir, h.projectsDir(h.b)].map((p) => h.platform.paths.toDisplayPath(p)).sort(),
    );
  });

  it('reports a transcript whose lstat fails, a projects entry that is a file and odd transcript entries', async () => {
    const written = await h.write(h.a, h.typical(1, app));
    h.fs.failOn('lstat', errnoError('EIO'), { when: pathEndsWith(path.basename(written.file)) });
    await mkdir(h.b.configDir, { recursive: true });
    await writeFile(h.projectsDir(h.b), 'not a folder');
    const odd = path.join(written.projectDir, `${testUuid(7)}.jsonl`);
    await mkdir(odd);
    const result = await h.catalog.list(query());
    expect(result.sessions).toEqual([]);
    expect(result.anomalies).toEqual(
      [written.file, odd, h.projectsDir(h.b)].map((p) => h.platform.paths.toDisplayPath(p)).sort(),
    );
  });

  it('reports a project folder replaced by a file', async () => {
    const written = await h.write(h.a, h.typical(1, app));
    await rename(written.projectDir, `${written.projectDir}.moved`);
    await writeFile(written.projectDir, 'file instead of folder');
    const result = await h.catalog.list(query());
    expect(result.anomalies).toEqual([h.platform.paths.toDisplayPath(written.projectDir)]);
  });

  posixIt(
    'reports a transcript that is replaced by a link after the folder was listed',
    async () => {
      const written = await h.write(h.a, h.typical(1, app));
      const elsewhere = path.join(h.root, 'elsewhere.jsonl');
      await writeFile(elsewhere, h.typical(9, app).text());
      h.fs.onCall(
        'lstat',
        async () => {
          await h.remove(written.file);
          await symlink(elsewhere, written.file);
        },
        { when: pathEndsWith(path.basename(written.file)) },
      );
      const result = await h.catalog.list(query());
      expect(result.sessions).toEqual([]);
      expect(result.anomalies).toEqual([h.platform.paths.toDisplayPath(written.file)]);
    },
  );
});

describe('accounts and queries', () => {
  function stubCatalog(get: (id: string) => Promise<AccountView>): FileSessionCatalog {
    return new FileSessionCatalog({
      accounts: { get },
      layout: h.layout,
      reader: h.reader,
      fs: h.fs,
      paths: h.platform.paths,
      settings: h.settings,
      clock: h.clock,
      logger: h.logger,
    });
  }

  it('skips an account whose folder setting cannot be used', async () => {
    const view = await h.accountService.get(h.a.id);
    const catalog = stubCatalog(async () => ({
      ...view,
      record: { ...view.record, configDir: { kind: 'custom', path: 'relative/folder' } },
    }));
    const result = await catalog.list(query({ accountIds: [h.a.id] }));
    expect(result.countsByAccount).toEqual({ [h.a.id]: 0 });
    expect(h.logText()).toContain('Account folder cannot be used to list sessions');
  });

  it('propagates registry failures other than unknown accounts', async () => {
    const catalog = stubCatalog(async () => {
      throw new AwmError('AWM-CFG-004');
    });
    await expectAwmError(catalog.list(query()), 'AWM-CFG-004');
  });

  it.each([
    ['not an object', null],
    ['folders not an array', { workspaceFolders: 'x', accountIds: [] }],
    ['relative folder', { workspaceFolders: ['relative'], accountIds: [] }],
    ['accounts not an array', { workspaceFolders: [], accountIds: 'x' }],
    ['empty account id', { workspaceFolders: [], accountIds: [''] }],
    ['window account not a string', { workspaceFolders: [], accountIds: [], windowAccountId: 5 }],
    ['text not a string', { workspaceFolders: [], accountIds: [], text: 5 }],
    [
      'includeUnhealthy not a boolean',
      { workspaceFolders: [], accountIds: [], includeUnhealthy: 'yes' },
    ],
  ])('refuses a malformed query (%s)', async (_label, malformed) => {
    await expectAwmError(h.catalog.list(malformed as unknown as SessionQuery), 'AWM-VAL-001');
  });
});
