import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../../../src/core/errors';
import { collisionRiskKinds } from '../../../../../src/modules/diagnostics';
import { WORKSPACE_CHECKS } from '../../../../../src/modules/diagnostics/checks/workspace';
import {
  bindingRecord,
  createHarness,
  uuid,
  type DiagnosticsHarness,
} from '../support/diagnostics-harness';

function openFolder(h: DiagnosticsHarness, ...parts: string[]): string {
  const folder = h.inHome(...parts);
  h.workspace.change({ kind: 'folder', folders: [folder] });
  return folder;
}

describe('workspace checks', () => {
  it('lists its checks in report order', () => {
    expect(WORKSPACE_CHECKS.map((check) => check.id)).toEqual([
      'workspace.binding',
      'workspace.path-collision-risk',
      'workspace.other-windows',
    ]);
  });

  describe('workspace.binding', () => {
    it('is ok for a bound workspace and names the account', async () => {
      const h = createHarness();
      const account = h.accounts.add({ label: 'Client A' });
      h.bindings.bindFolder(openFolder(h, 'project'), account.record.id);
      expect(await h.run('workspace.binding')).toEqual([
        {
          severity: 'ok',
          params: {
            status: 'bound',
            via: 'exact',
            accountId: account.record.id,
            account: 'Client A',
          },
        },
      ]);
    });

    it('still reports the binding when the account list is unavailable', async () => {
      const h = createHarness();
      h.bindings.bindFolder(openFolder(h, 'project'), uuid(7));
      h.accounts.listError = new AwmError('AWM-CFG-004');
      expect(await h.run('workspace.binding')).toEqual([
        { severity: 'ok', params: { status: 'bound', via: 'exact', accountId: uuid(7) } },
      ]);
      expect(h.logText()).toContain('AWM-CFG-004');
    });

    it('describes unbound, unavailable, moved and not bindable workspaces', async () => {
      const h = createHarness();
      h.bindings.resolution = { status: 'unbound' };
      expect(await h.run('workspace.binding')).toEqual([
        { severity: 'info', params: { status: 'unbound' }, recovery: 'chooseAccount' },
      ]);
      const binding = bindingRecord({ path: '/p', accountId: uuid(9) });
      h.bindings.resolution = { status: 'account-unavailable', binding };
      expect(await h.run('workspace.binding')).toEqual([
        {
          severity: 'error',
          params: { status: 'account-unavailable', accountId: uuid(9) },
          errorCode: 'AWM-CFG-007',
        },
      ]);
      h.bindings.resolution = { status: 'possibly-moved', candidates: [binding, binding] };
      expect(await h.run('workspace.binding')).toEqual([
        {
          severity: 'warning',
          params: { status: 'possibly-moved', candidates: 2 },
          recovery: 'relinkWorkspace',
        },
      ]);
      h.bindings.resolution = { status: 'not-bindable', reason: 'untitled-multi-root' };
      expect(await h.run('workspace.binding')).toEqual([
        { severity: 'info', params: { status: 'not-bindable', reason: 'untitled-multi-root' } },
      ]);
    });
  });

  describe('workspace.path-collision-risk', () => {
    it('does not apply without workspace folders', async () => {
      expect(await createHarness().run('workspace.path-collision-risk')).toEqual([]);
    });

    it('is ok for plain paths (separators, "-", "_", "." and spaces are not flagged)', async () => {
      const h = createHarness();
      openFolder(h, 'my projects', 'web-app_v2.1');
      expect(await h.run('workspace.path-collision-risk')).toEqual([
        { severity: 'ok', params: { folder: '~/my projects/web-app_v2.1', sharedWith: 0 } },
      ]);
    });

    it('informs about non-ASCII and other punctuation in each folder', async () => {
      const h = createHarness();
      const arabic = h.inHome('مشاريع', 'عميل');
      const punctuation = h.inHome('client@acme (old)');
      h.workspace.change({ kind: 'workspace-file', folders: [arabic, punctuation] });
      expect(await h.run('workspace.path-collision-risk')).toEqual([
        {
          severity: 'info',
          params: { folder: '~/مشاريع/عميل', characters: 'non-ascii', sharedWith: 0 },
        },
        {
          severity: 'info',
          params: { folder: '~/client@acme (old)', characters: 'punctuation', sharedWith: 0 },
        },
      ]);
    });

    it('warns when another bound workspace maps to the same Claude Code project folder', async () => {
      const h = createHarness();
      const folder = openFolder(h, 'مشروع');
      h.bindings.bindFolder(folder, uuid(1));
      h.bindings.views = [
        ...h.bindings.views,
        {
          record: bindingRecord({ id: uuid(901), path: h.inHome('برنام') }),
          accountMissing: false,
          pathExists: true,
          isCurrent: false,
          otherWindows: 0,
        },
        {
          record: bindingRecord({
            id: uuid(902),
            path: h.inHome('a.code-workspace'),
            kind: 'workspace-file',
          }),
          accountMissing: false,
          pathExists: true,
          isCurrent: false,
          otherWindows: 0,
        },
      ];
      expect(await h.run('workspace.path-collision-risk')).toEqual([
        {
          severity: 'warning',
          params: { folder: '~/مشروع', characters: 'non-ascii', sharedWith: 1 },
        },
      ]);
    });

    it('compares project folder names case-insensitively on macOS and Windows', async () => {
      const h = createHarness({ platform: 'darwin' });
      openFolder(h, 'Pro_ject');
      const other = (path: string) => ({
        record: bindingRecord({ path }),
        accountMissing: false,
        pathExists: true,
        isCurrent: false,
        otherWindows: 0,
      });
      // "Pro_ject" and "pro-ject" are different folders whose project folder names differ in case only.
      h.bindings.views = [other(h.inHome('pro-ject'))];
      expect((await h.run('workspace.path-collision-risk'))[0]?.params.sharedWith).toBe(1);
      // The same folder spelled in another case is the same workspace on these volumes.
      h.bindings.views = [other(h.inHome('PRO_JECT'))];
      expect((await h.run('workspace.path-collision-risk'))[0]?.params.sharedWith).toBe(0);
      const linux = createHarness({ platform: 'linux' });
      openFolder(linux, 'Pro_ject');
      linux.bindings.views = [other(linux.inHome('pro-ject'))];
      expect((await linux.run('workspace.path-collision-risk'))[0]?.params.sharedWith).toBe(0);
    });

    it('keeps the character check when bindings are unavailable', async () => {
      const h = createHarness();
      openFolder(h, 'é');
      h.bindings.listError = new AwmError('AWM-CFG-004');
      expect(await h.run('workspace.path-collision-risk')).toEqual([
        { severity: 'info', params: { folder: '~/é', characters: 'non-ascii' } },
      ]);
    });

    it('does not flag the drive letter of Windows paths', async () => {
      const h = createHarness({ platform: 'win32' });
      openFolder(h, 'src', 'app');
      expect((await h.run('workspace.path-collision-risk'))[0]).toEqual({
        severity: 'ok',
        params: { folder: '~\\src\\app', sharedWith: 0 },
      });
    });
  });

  describe('workspace.other-windows', () => {
    it('does not apply to a workspace without a binding', async () => {
      expect(await createHarness().run('workspace.other-windows')).toEqual([]);
    });

    it('counts the other live windows that show the bound workspace', async () => {
      const h = createHarness();
      h.bindings.bindFolder(openFolder(h, 'project'), uuid(1));
      expect(await h.run('workspace.other-windows')).toEqual([
        { severity: 'ok', params: { count: 0 } },
      ]);
      h.bindings.views = h.bindings.views.map((view) => ({ ...view, otherWindows: 2 }));
      expect(await h.run('workspace.other-windows')).toEqual([
        { severity: 'info', params: { count: 2 } },
      ]);
    });
  });
});

describe('collisionRiskKinds', () => {
  it.each([
    ['/home/u/plain-name_1.0 x', 'linux', []],
    ['/home/u/naïve', 'linux', ['non-ascii']],
    ['/home/u/a+b', 'linux', ['punctuation']],
    ['/home/u/😀/a,b', 'darwin', ['non-ascii', 'punctuation']],
    ['C:\\Users\\u\\proj', 'win32', []],
    ['C:\\Users\\u\\pro:j', 'win32', ['punctuation']],
    ['C:/tmp/a', 'linux', ['punctuation']],
  ] as const)('%s on %s -> %j', (path, platform, expected) => {
    expect(collisionRiskKinds(path, platform)).toEqual(expected);
  });
});
