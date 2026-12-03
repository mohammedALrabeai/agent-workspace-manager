/**
 * DefaultResumeService: same-account `--resume <uuid>` specs in the recorded cwd (with the workspace
 * fallback), in-use and CLI-version warnings, `--continue`, the refusals that keep the CLI from creating
 * missing account folders, and delegation of other accounts' sessions to the import planner.
 */
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../../../src/adapters/claude/cli';
import type { ClaudeInstallation } from '../../../../src/adapters/claude/types';
import type { SessionSummary } from '../../../../src/domain/session';
import { DefaultResumeService, IN_USE_WINDOW_MS } from '../../../../src/modules/sessions';
import { HOST_CLAUDE_EXECUTABLE, claudeVersion, installation } from '../../../support/fakes';
import { testUuid } from '../../../fixtures/transcripts/builder';
import { expectAwmError } from '../../../fixtures/transcripts/support';
import { SessionHarness, type WrittenSession } from './support/session-harness';

const isWindows = process.platform === 'win32';
const posixIt = it.skipIf(isWindows);

let h: SessionHarness;
let app: string;
let written: WrittenSession;
let summary: SessionSummary;

beforeEach(async () => {
  h = await SessionHarness.create();
  app = await h.folder('app');
  h.open(app);
  written = await h.write(h.a, h.typical(1, app));
  summary = await h.summaryOf(written);
});

afterEach(async () => {
  await h.cleanup();
});

function withVersion(raw: string): void {
  const [major = 0, minor = 0, patch = 0] = raw.split('.').map(Number);
  h.runtime.installationValue = installation(raw, HOST_CLAUDE_EXECUTABLE);
  h.runtime.capabilitiesValue = capabilitiesFor({ major, minor, patch });
}

describe('planResume (same account)', () => {
  it('resumes by id in the recorded cwd with the account environment', async () => {
    const plan = await h.resume.planResume(summary, h.a.id);
    expect(plan).toMatchObject({
      kind: 'same-account',
      accountId: h.a.id,
      warnings: [],
      spec: {
        name: 'Claude Code · Client A',
        executable: HOST_CLAUDE_EXECUTABLE,
        args: ['--resume', written.sessionId],
        cwd: app,
      },
    });
    if (plan.kind !== 'same-account') throw new Error('unexpected plan');
    expect(plan.spec.env.CLAUDE_CONFIG_DIR).toBe(h.a.configDir);
    expect(h.terminal.launched).toEqual([]);
  });

  it('warns when the transcript changed within the last minute', async () => {
    expect(IN_USE_WINDOW_MS).toBe(60_000);
    await h.touch(written.file, new Date(h.clock.now().getTime() - 59_000));
    const plan = await h.resume.planResume(summary, h.a.id);
    expect(plan.kind === 'same-account' && plan.warnings).toEqual(['possibly-in-use']);
    await h.touch(written.file, new Date(h.clock.now().getTime() - 61_000));
    const later = await h.resume.planResume(summary, h.a.id);
    expect(later.kind === 'same-account' && later.warnings).toEqual([]);
  });

  it('falls back to the first usable workspace folder when the recorded cwd is gone', async () => {
    await h.remove(app);
    const other = await h.folder('other');
    h.open('relative/folder', other);
    const plan = await h.resume.planResume(summary, h.a.id);
    if (plan.kind !== 'same-account') throw new Error('unexpected plan');
    expect(plan.spec.cwd).toBe(other);
    expect(plan.warnings).toEqual(['cwd-missing']);
    const { cwd: _cwd, ...withoutCwd } = summary;
    const noCwd = await h.resume.planResume(withoutCwd, h.a.id);
    expect(noCwd.kind === 'same-account' && noCwd.warnings).toEqual(['cwd-missing']);
  });

  it('refuses to resume without any usable working directory', async () => {
    await h.remove(app);
    h.open();
    await expectAwmError(h.resume.planResume(summary, h.a.id), 'AWM-FS-001');
  });

  it('treats a recorded cwd that cannot be inspected as missing', async () => {
    h.fs.failOn('stat', new Error('EACCES: simulated'), { when: (args) => args[0] === app });
    const plan = await h.resume.planResume(summary, h.a.id);
    expect(plan.kind === 'same-account' && plan.warnings).toEqual(['cwd-missing']);
  });

  it('treats a recorded cwd that is a file as missing', async () => {
    const file = path.join(h.root, 'not-a-folder');
    await writeFile(file, 'x');
    const plan = await h.resume.planResume({ ...summary, cwd: file }, h.a.id);
    if (plan.kind !== 'same-account') throw new Error('unexpected plan');
    expect(plan.warnings).toEqual(['cwd-missing']);
    expect(plan.spec.cwd).toBe(app);
  });

  it('warns about CLIs outside the supported range and old ones that search one project only', async () => {
    withVersion('2.1.221');
    const old = await h.resume.planResume(summary, h.a.id);
    expect(old.kind === 'same-account' && old.warnings).toEqual([
      'unsupported-cli',
      'old-cli-same-project-only',
    ]);
    withVersion('2.1.300');
    const tooOld = await h.resume.planResume(summary, h.a.id);
    expect(tooOld.kind === 'same-account' && tooOld.warnings).toEqual(['unsupported-cli']);
    withVersion('2.1.320');
    const supported = await h.resume.planResume(summary, h.a.id);
    expect(supported.kind === 'same-account' && supported.warnings).toEqual([]);
  });

  it('warns when the CLI version is unknown', async () => {
    h.runtime.capabilitiesValue = undefined;
    const unknownCapabilities = await h.resume.planResume(summary, h.a.id);
    expect(unknownCapabilities.kind === 'same-account' && unknownCapabilities.warnings).toEqual([
      'unsupported-cli',
    ]);
    const candidate = { path: HOST_CLAUDE_EXECUTABLE, source: 'path' as const };
    const noVersion: ClaudeInstallation = {
      selected: candidate,
      candidates: [candidate],
      selectionReason: 'highest-version',
    };
    h.runtime.installationValue = noVersion;
    h.runtime.capabilitiesValue = capabilitiesFor(claudeVersion('2.1.334'));
    const plan = await h.resume.planResume(summary, h.a.id);
    expect(plan.kind === 'same-account' && plan.warnings).toEqual(['unsupported-cli']);
  });

  it('refuses without a Claude Code executable', async () => {
    h.runtime.installationValue = { candidates: [], selectionReason: 'none' };
    await expectAwmError(h.resume.planResume(summary, h.a.id), 'AWM-CMP-001');
  });

  it('refuses when the custom account folder is missing (the CLI would create it)', async () => {
    await h.remove(h.a.configDir);
    await expectAwmError(h.resume.planResume(summary, h.a.id), 'AWM-CFG-001');
  });

  it('refuses transcripts that are gone or are not regular files', async () => {
    await h.remove(written.file);
    await expectAwmError(h.resume.planResume(summary, h.a.id), 'AWM-SES-001');
    await mkdir(written.file);
    await expectAwmError(h.resume.planResume(summary, h.a.id), 'AWM-FS-002');
  });

  posixIt('refuses a transcript that was replaced by a link', async () => {
    await h.remove(written.file);
    await symlink(path.join(h.root, 'elsewhere.jsonl'), written.file);
    await expectAwmError(h.resume.planResume(summary, h.a.id), 'AWM-FS-005');
  });

  it('refuses a transcript whose project folder was replaced by a link', async () => {
    const elsewhere = path.join(h.root, 'elsewhere');
    await mkdir(elsewhere);
    await writeFile(path.join(elsewhere, path.basename(written.file)), 'x');
    await h.remove(written.projectDir);
    await symlink(elsewhere, written.projectDir, isWindows ? 'junction' : 'dir');
    await expectAwmError(h.resume.planResume(summary, h.a.id), 'AWM-FS-005');
  });

  it('refuses summaries that do not come from the account folder', async () => {
    const forged = { ...summary, location: { ...summary.location, configDir: h.b.configDir } };
    await expectAwmError(h.resume.planResume(forged, h.a.id), 'AWM-VAL-001');
    const elsewhere = {
      ...summary,
      location: { ...summary.location, filePath: written.file + '.x' },
    };
    await expectAwmError(h.resume.planResume(elsewhere, h.a.id), 'AWM-VAL-001');
    await expectAwmError(h.resume.planResume(summary, ''), 'AWM-VAL-001');
    await expectAwmError(
      h.resume.planResume({ ...summary, sessionId: 'not-a-uuid' }, h.a.id),
      'AWM-VAL-001',
    );
  });

  it('applies the injected platform rules to session paths', async () => {
    const windows = new DefaultResumeService({
      accounts: h.accountService,
      runtime: h.runtime,
      launchSpecs: h.launchSpecs,
      importService: h.importService,
      fs: h.fs,
      clock: h.clock,
      workspaceFolders: () => h.workspaceFolders,
      platform: isWindows ? 'linux' : 'win32',
    });
    await expectAwmError(windows.planResume(summary, h.a.id), 'AWM-VAL-001');
  });
});

describe('planResume (another account)', () => {
  it('never resumes another account in place: it returns the fork import plan', async () => {
    await h.share(app, h.a, h.b);
    const plan = await h.resume.planResume(summary, h.b.id);
    expect(plan.kind).toBe('cross-account');
    if (plan.kind !== 'cross-account') throw new Error('unexpected plan');
    expect(plan.importPlan).toMatchObject({
      method: 'fork',
      sourceAccountId: h.a.id,
      targetAccountId: h.b.id,
    });
    expect(plan.importPlan.forkSpec?.args).toEqual(['--resume', written.file, '--fork-session']);
    expect(h.terminal.launched).toEqual([]);
  });

  it('reports the policy blocker for accounts without a grant', async () => {
    const plan = await h.resume.planResume(summary, h.b.id);
    expect(plan.kind === 'cross-account' && plan.importPlan.blockers).toEqual(['policy-denies']);
  });
});

describe('continueLatestSpec', () => {
  it('builds `claude --continue` for the account in the folder', async () => {
    const spec = await h.resume.continueLatestSpec(h.b.id, app);
    expect(spec).toMatchObject({
      name: 'Claude Code · Client B',
      executable: HOST_CLAUDE_EXECUTABLE,
      args: ['--continue'],
      cwd: app,
    });
    expect(spec.env.CLAUDE_CONFIG_DIR).toBe(h.b.configDir);
  });

  it('refuses folders that are missing, relative or files', async () => {
    await expectAwmError(
      h.resume.continueLatestSpec(h.a.id, path.join(h.root, 'missing')),
      'AWM-FS-001',
    );
    await expectAwmError(h.resume.continueLatestSpec(h.a.id, 'relative'), 'AWM-VAL-001');
    await expectAwmError(h.resume.continueLatestSpec(h.a.id, written.file), 'AWM-FS-001');
  });

  it('refuses unknown accounts, missing account folders and a missing CLI', async () => {
    await expectAwmError(h.resume.continueLatestSpec(testUuid(9, 'acc0000a'), app), 'AWM-CFG-006');
    await expectAwmError(h.resume.continueLatestSpec('', app), 'AWM-VAL-001');
    h.runtime.installationValue = { candidates: [], selectionReason: 'none' };
    await expectAwmError(h.resume.continueLatestSpec(h.a.id, app), 'AWM-CMP-001');
    await h.remove(h.b.configDir);
    await expectAwmError(h.resume.continueLatestSpec(h.b.id, app), 'AWM-CFG-001');
  });

  it('uses the host platform rules by default', async () => {
    const service = new DefaultResumeService({
      accounts: h.accountService,
      runtime: h.runtime,
      launchSpecs: h.launchSpecs,
      importService: h.importService,
      fs: h.fs,
      clock: h.clock,
      workspaceFolders: () => [],
    });
    expect((await service.continueLatestSpec(h.a.id, app)).cwd).toBe(app);
    expect((await service.planResume(summary, h.a.id)).kind).toBe('same-account');
  });
});
