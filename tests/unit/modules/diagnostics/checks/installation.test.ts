import { describe, expect, it } from 'vitest';

import type {
  ClaudeExecutableCandidate,
  ClaudeInstallation,
} from '../../../../../src/adapters/claude/types';
import { ALL_CHECKS } from '../../../../../src/modules/diagnostics';
import { INSTALLATION_CHECKS } from '../../../../../src/modules/diagnostics/checks/installation';
import { claudeVersion } from '../../../../support/fakes';
import { createHarness, type DiagnosticsHarness } from '../support/diagnostics-harness';

function candidate(
  path: string,
  overrides: Partial<ClaudeExecutableCandidate> = {},
): ClaudeExecutableCandidate {
  return { path, source: 'path', version: claudeVersion('2.1.334'), ...overrides };
}

function install(h: DiagnosticsHarness, value: ClaudeInstallation): void {
  h.runtime.installationValue = value;
}

function selectedInstallation(
  selected: ClaudeExecutableCandidate,
  others: readonly ClaudeExecutableCandidate[] = [],
): ClaudeInstallation {
  return { selected, candidates: [selected, ...others], selectionReason: 'highest-version' };
}

describe('installation checks', () => {
  it('lists its checks in report order', () => {
    expect(INSTALLATION_CHECKS.map((check) => check.id)).toEqual([
      'cli.found',
      'cli.selected',
      'cli.version-support',
      'cli.setting-invalid',
      'cli.version-skew',
      'cli.candidates',
    ]);
    expect(INSTALLATION_CHECKS.every((check) => check.category === 'installation')).toBe(true);
  });

  describe('cli.found', () => {
    it('reports the selected executable with its source and version', async () => {
      const h = createHarness();
      expect(await h.run('cli.found')).toEqual([
        { severity: 'ok', params: { source: 'path', version: '2.1.334' } },
      ]);
    });

    it('is an error with AWM-CMP-001 when nothing usable was found', async () => {
      const h = createHarness();
      install(h, {
        candidates: [candidate('/opt/claude', { version: undefined, errorCode: 'AWM-PROC-003' })],
        selectionReason: 'none',
      });
      expect(await h.run('cli.found')).toEqual([
        { severity: 'error', params: { candidates: 1 }, errorCode: 'AWM-CMP-001' },
      ]);
    });

    it('shows "unknown" for a selected executable without a version', async () => {
      const h = createHarness();
      install(h, selectedInstallation(candidate('/usr/bin/claude', { version: undefined })));
      const [result] = await h.run('cli.found');
      expect(result?.params.version).toBe('unknown');
    });

    it('re-discovers the installation once per run, shared by every installation check', async () => {
      const h = createHarness();
      const context = h.context();
      for (const check of INSTALLATION_CHECKS) await check.run(context);
      expect(h.runtime.refreshCount).toBe(1);
    });
  });

  describe('cli.selected', () => {
    it('shows the path below the home folder with "~"', async () => {
      const h = createHarness();
      install(
        h,
        selectedInstallation(
          candidate(h.inHome('.local', 'bin', 'claude'), { source: 'native-installer' }),
        ),
      );
      expect(await h.run('cli.selected')).toEqual([
        {
          severity: 'ok',
          params: {
            path: '~/.local/bin/claude',
            source: 'native-installer',
            version: '2.1.334',
            selection: 'highest-version',
          },
        },
      ]);
    });

    it('does not apply when nothing is selected', async () => {
      const h = createHarness();
      install(h, { candidates: [], selectionReason: 'none' });
      expect(await h.run('cli.selected')).toEqual([]);
    });
  });

  describe('cli.version-support', () => {
    it.each([
      ['2.1.334', 'ok', 'supported', undefined],
      ['2.1.317', 'ok', 'supported', undefined],
      ['2.1.400', 'info', 'untested-newer', undefined],
      ['2.1.221', 'error', 'too-old', 'AWM-CMP-002'],
    ] as const)('%s is %s (%s)', async (version, severity, status, errorCode) => {
      const h = createHarness();
      install(
        h,
        selectedInstallation(candidate('/usr/bin/claude', { version: claudeVersion(version) })),
      );
      const [result] = await h.run('cli.version-support');
      expect(result).toEqual({
        severity,
        params: { version, status, minimum: '2.1.317', maxTested: '2.1.334' },
        ...(errorCode === undefined ? {} : { errorCode }),
      });
    });

    it('does not apply without a selected version', async () => {
      const h = createHarness();
      install(h, selectedInstallation(candidate('/usr/bin/claude', { version: undefined })));
      expect(await h.run('cli.version-support')).toEqual([]);
    });
  });

  describe('cli.setting-invalid', () => {
    it.each([undefined, '', '   '])('does not apply when the setting is %j', async (value) => {
      const h = createHarness();
      h.settings.snapshot = {
        ...h.settings.snapshot,
        ...(value === undefined ? {} : { claudeExecutablePath: value }),
      };
      expect(await h.run('cli.setting-invalid')).toEqual([]);
    });

    it('is ok when the configured executable works', async () => {
      const h = createHarness();
      const configured = h.inHome('tools', 'claude');
      h.settings.snapshot = { ...h.settings.snapshot, claudeExecutablePath: configured };
      install(h, {
        selected: candidate(configured, { source: 'setting' }),
        candidates: [candidate(configured, { source: 'setting' })],
        selectionReason: 'setting',
      });
      expect(await h.run('cli.setting-invalid')).toEqual([
        { severity: 'ok', params: { path: '~/tools/claude', version: '2.1.334' } },
      ]);
    });

    it("reports the candidate's own error code and offers the settings", async () => {
      const h = createHarness();
      h.settings.snapshot = {
        ...h.settings.snapshot,
        claudeExecutablePath: ' /opt/missing/claude ',
      };
      install(h, {
        candidates: [
          candidate('/opt/missing/claude', {
            source: 'setting',
            version: undefined,
            errorCode: 'AWM-CMP-001',
          }),
          candidate('/usr/bin/claude'),
        ],
        selectionReason: 'none',
      });
      expect(await h.run('cli.setting-invalid')).toEqual([
        {
          severity: 'error',
          params: { path: '/opt/missing/claude' },
          errorCode: 'AWM-CMP-001',
          recovery: 'openSettings',
        },
      ]);
    });

    it('falls back to AWM-CMP-002 for unknown codes and for a candidate without a version', async () => {
      const h = createHarness();
      h.settings.snapshot = { ...h.settings.snapshot, claudeExecutablePath: '/opt/claude' };
      install(h, {
        candidates: [candidate('/opt/claude', { source: 'setting', errorCode: 'NOT-A-CODE' })],
        selectionReason: 'none',
      });
      expect((await h.run('cli.setting-invalid'))[0]?.errorCode).toBe('AWM-CMP-002');
      install(h, {
        candidates: [candidate('/opt/claude', { source: 'setting', version: undefined })],
        selectionReason: 'none',
      });
      expect((await h.run('cli.setting-invalid'))[0]?.errorCode).toBe('AWM-CMP-002');
    });

    it('reports a configured path that discovery did not consider', async () => {
      const h = createHarness();
      h.settings.snapshot = { ...h.settings.snapshot, claudeExecutablePath: '/opt/claude' };
      expect(await h.run('cli.setting-invalid')).toEqual([
        {
          severity: 'error',
          params: { path: '/opt/claude', reason: 'not-discovered' },
          errorCode: 'AWM-CMP-001',
          recovery: 'openSettings',
        },
      ]);
    });
  });

  describe('cli.version-skew', () => {
    function withBundled(h: DiagnosticsHarness, selected: string, bundled: string): void {
      install(
        h,
        selectedInstallation(candidate('/usr/bin/claude', { version: claudeVersion(selected) }), [
          candidate('/ext/claude', {
            source: 'official-extension',
            version: claudeVersion(bundled),
          }),
        ]),
      );
    }

    it.each([
      ['2.1.334', '2.1.334', 'ok', 'none'],
      ['2.1.221', '2.1.334', 'info', 'patch'],
      ['2.0.334', '2.1.334', 'warning', 'minor'],
      ['1.1.334', '2.1.334', 'warning', 'major'],
    ] as const)(
      'selected %s vs bundled %s is %s (%s)',
      async (selected, bundled, severity, skew) => {
        const h = createHarness();
        withBundled(h, selected, bundled);
        const [result] = await h.run('cli.version-skew');
        expect(result).toEqual({
          severity,
          params: {
            selectedVersion: selected,
            bundledVersion: bundled,
            bundledSource: 'probe',
            skew,
          },
          ...(severity === 'warning' ? { recovery: 'installClaude' } : {}),
        });
      },
    );

    it("falls back to the official extension's version when its binary was not probed", async () => {
      const h = createHarness();
      install(
        h,
        selectedInstallation(candidate('/usr/bin/claude', { version: claudeVersion('2.1.221') }), [
          candidate('/ext/claude', {
            source: 'official-extension',
            version: undefined,
            errorCode: 'AWM-PROC-002',
          }),
        ]),
      );
      h.official.change({ bundledBinaryPath: '/ext/claude', version: ' 2.1.330 ' });
      const [result] = await h.run('cli.version-skew');
      expect(result?.params).toMatchObject({
        bundledVersion: '2.1.330',
        bundledSource: 'extension',
      });
    });

    it('does not apply without a bundled binary, a parseable extension version or a selection', async () => {
      const h = createHarness();
      // FakeOfficialExtensionPort reports no bundled binary by default.
      expect(await h.run('cli.version-skew')).toEqual([]);
      h.official.change({ bundledBinaryPath: '/ext/claude', version: 'latest' });
      expect(await h.run('cli.version-skew')).toEqual([]);
      h.official.change({ installed: false, version: '2.1.334' });
      expect(await h.run('cli.version-skew')).toEqual([]);
      install(h, { candidates: [], selectionReason: 'none' });
      h.official.change({ installed: true });
      expect(await h.run('cli.version-skew')).toEqual([]);
    });

    it('does not use a version that is not a string', async () => {
      const h = createHarness();
      h.official.change({ bundledBinaryPath: '/ext/claude', version: undefined });
      expect(await h.run('cli.version-skew')).toEqual([]);
    });
  });

  describe('cli.candidates', () => {
    it('is information when no candidate exists', async () => {
      const h = createHarness();
      install(h, { candidates: [], selectionReason: 'none' });
      expect(await h.run('cli.candidates')).toEqual([
        { severity: 'info', params: { count: 0, usable: 0, failed: 0 } },
      ]);
    });

    it('lists every candidate with source, version and error', async () => {
      const h = createHarness();
      install(
        h,
        selectedInstallation(
          candidate(h.inHome('.local', 'bin', 'claude'), { source: 'native-installer' }),
          [
            candidate('/usr/local/bin/claude', {
              source: 'homebrew',
              version: undefined,
              errorCode: 'AWM-PROC-003',
            }),
          ],
        ),
      );
      expect(await h.run('cli.candidates')).toEqual([
        {
          severity: 'info',
          params: {
            count: 2,
            usable: 1,
            failed: 1,
            candidates:
              '~/.local/bin/claude (native-installer, 2.1.334); /usr/local/bin/claude (homebrew, AWM-PROC-003)',
          },
        },
      ]);
    });

    it('is ok when every candidate works', async () => {
      const h = createHarness();
      const [result] = await h.run('cli.candidates');
      expect(result).toEqual({
        severity: 'ok',
        params: {
          count: 1,
          usable: 1,
          failed: 0,
          candidates: '/usr/local/bin/claude (path, 2.1.334)',
        },
      });
    });
  });

  it('are part of the full check list', () => {
    for (const check of INSTALLATION_CHECKS) expect(ALL_CHECKS).toContain(check);
  });
});
