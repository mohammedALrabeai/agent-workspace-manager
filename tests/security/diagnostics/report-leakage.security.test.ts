/**
 * Security properties of the diagnostics center (FR-DIA-01/02, THREAT_MODEL "information disclosure"):
 *  - environment variable values never reach results, exports or logs (names only);
 *  - e-mail addresses, organization names, the home folder and the user name are redacted in exports;
 *  - setting values and shell start-up file contents are never quoted;
 *  - Markdown exports stay inert (no links, HTML or command URIs from labels or paths);
 *  - every failing dependency is isolated: the run completes and each check reports a code, never a
 *    message or stack trace.
 */
import { describe, expect, it } from 'vitest';

import { AwmError } from '../../../src/core/errors';
import {
  ALL_CHECKS,
  DefaultDiagnosticsService,
  MarkdownJsonReportExporter,
  type DiagnosticReport,
  type DiagnosticsDeps,
} from '../../../src/modules/diagnostics';
import { OFFICIAL_SETTINGS } from '../../../src/shared/ids';
import { FakeExtensionHostEnvironment } from '../../support/fakes';
import {
  backupSummary,
  createHarness,
  uuid,
  verification,
  type DiagnosticsHarness,
} from '../../unit/modules/diagnostics/support/diagnostics-harness';

const ENV_SECRETS: Readonly<Record<string, string>> = {
  ANTHROPIC_API_KEY: 'sk-ant-api03-LEAKCANARY-api-key-0123456789abcdef', // secret-scan:allow (leak canary)
  ANTHROPIC_AUTH_TOKEN: 'leakcanary-auth-token-value',
  CLAUDE_CODE_OAUTH_TOKEN: 'leakcanary-oauth-token-value',
  ANTHROPIC_PROFILE: 'leakcanary-profile-name',
  ANTHROPIC_FEDERATION_RULE_ID: 'leakcanary-federation-rule',
  ANTHROPIC_ORGANIZATION_ID: 'leakcanary-organization-id',
  CLAUDE_CODE_USE_BEDROCK: 'leakcanary-bedrock-flag',
  CLAUDE_SECURESTORAGE_CONFIG_DIR: '/leakcanary/secure-storage',
  CLAUDE_CONFIG_DIR: '/leakcanary/inherited-config-dir',
  CLAUDE_CODE_PROJECT_DIR_NAME: 'leakcanary-project-dir',
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: 'leakcanary-scrub',
  AWS_SECRET_ACCESS_KEY: 'leakcanary-aws-secret',
};

const EMAIL = 'jane.doe@example.com';
const ORG = 'Leak Canary Holdings';

async function exportsOf(
  h: DiagnosticsHarness,
  service: DefaultDiagnosticsService,
  report: DiagnosticReport,
): Promise<string[]> {
  const exporter = new MarkdownJsonReportExporter({
    homeDir: () => h.home,
    secrets: () => service.redactionSecrets(),
  });
  // describe() interpolates every param, like a careless localization would.
  const describe = (check: { id: string; params: object }) => ({
    title: `${check.id}: ${JSON.stringify(check.params)}`,
  });
  return [
    JSON.stringify(report),
    exporter.toMarkdown(report, { redact: true, describe }),
    exporter.toMarkdown(report, { redact: false, describe }),
    exporter.toJson(report, { redact: true }),
    exporter.toJson(report, { redact: false }),
    h.logText(),
  ];
}

describe('diagnostics never disclose environment values', () => {
  it('reports variables by name only, in results, every export and the log', async () => {
    const h = createHarness();
    h.deps = { ...h.deps, hostEnv: new FakeExtensionHostEnvironment({ ...ENV_SECRETS }) };
    const account = h.accounts.add({ label: 'Work', path: h.inHome('.claude-clients', 'work') });
    h.fs.dir(account.configDirPath);
    h.accounts.verifyResults.set(account.record.id, verification('env-override'));
    const service = new DefaultDiagnosticsService(h.deps);
    const report = await service.run({ includeAccountVerification: true });
    const names = report.checks.map((check) => check.params.variable).filter(Boolean);
    expect(names).toEqual(
      expect.arrayContaining([
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_ORGANIZATION_ID',
        'CLAUDE_CODE_USE_BEDROCK',
        'CLAUDE_SECURESTORAGE_CONFIG_DIR',
        'CLAUDE_CONFIG_DIR',
        'CLAUDE_CODE_PROJECT_DIR_NAME',
        'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
      ]),
    );
    for (const text of await exportsOf(h, service, report)) {
      expect(text).not.toMatch(/leakcanary/i);
      expect(text).not.toContain('sk-ant-');
    }
  });

  it('never quotes setting values or shell start-up files', async () => {
    const h = createHarness();
    h.settingsPort.set(OFFICIAL_SETTINGS.environmentVariables, {
      globalValue: [
        { name: 'CLAUDE_CONFIG_DIR', value: 'leakcanary-relative' },
        { name: 'ANTHROPIC_API_KEY', value: 'sk-ant-api03-LEAKCANARY-panel' },
      ],
    });
    h.settingsPort.set(OFFICIAL_SETTINGS.claudeProcessWrapper, {
      globalValue: '/opt/leakcanary-wrapper --token leakcanary',
    });
    h.settingsPort.set('terminal.integrated.env.linux', {
      globalValue: { CLAUDE_CONFIG_DIR: '/leakcanary/terminal' },
    });
    h.fs.file(
      h.inHome('.zshrc'),
      'export ANTHROPIC_API_KEY=sk-ant-api03-LEAKCANARY-zshrc\nexport CLAUDE_CONFIG_DIR=/leakcanary/zsh\n',
    );
    const service = new DefaultDiagnosticsService(h.deps);
    const report = await service.run({ includeAccountVerification: false });
    expect(report.checks.find((check) => check.id === 'shell.exports-config-dir')?.params).toEqual({
      file: '~/.zshrc',
    });
    for (const text of await exportsOf(h, service, report)) {
      expect(text).not.toMatch(/leakcanary/i);
    }
  });
});

describe('diagnostics exports redact identities and home paths', () => {
  it('hides e-mails, organizations, the home folder and the user name when redacting', async () => {
    const h = createHarness({ platform: 'darwin' });
    const own = h.accounts.add({
      label: EMAIL,
      path: h.inHome('.claude-clients', 'leak-canary-holdings'),
      identity: { email: EMAIL, orgName: ORG, orgId: 'org-leakcanary-uuid' },
    });
    h.accounts.add({
      label: `${ORG} team`,
      path: '/Volumes/data/tester/claude',
      lastVerification: verification('authenticated', {
        identity: { email: 'other.person@corp.example' },
      }),
    });
    h.accounts.verifyResults.set(
      own.record.id,
      verification('mismatch', { identity: { email: EMAIL, orgName: ORG } }),
    );
    h.backup.summaries = [backupSummary(uuid(1))];
    const service = new DefaultDiagnosticsService(h.deps);
    const report = await service.run({ includeAccountVerification: true });

    // Results themselves never carry identity values (labels are the user's own display names).
    const raw = JSON.stringify(
      report.checks.map((check) => ({ ...check.params, account: undefined })),
    );
    expect(raw).not.toMatch(/example|org-leakcanary-uuid/);

    const exporter = new MarkdownJsonReportExporter({
      homeDir: () => h.home,
      secrets: () => service.redactionSecrets(),
    });
    const describe = (check: { id: string; params: object }) => ({
      title: `${check.id} ${JSON.stringify(check.params)} ${h.home}/x`,
    });
    for (const text of [
      exporter.toMarkdown(report, { redact: true, describe }),
      exporter.toJson(report, { redact: true }),
    ]) {
      expect(text).not.toMatch(/@|example\.(com|org)/);
      expect(text).not.toMatch(/Leak Canary Holdings/i);
      expect(text).not.toContain('org-leakcanary-uuid');
      expect(text).not.toContain('/Users/tester');
      expect(text).not.toMatch(/\btester\b/);
      expect(text).toContain('<user>');
    }
    // Without redaction the user's own labels stay visible (preview before saving, FR-DIA-02).
    expect(exporter.toJson(report, { redact: false })).toContain(EMAIL);
  });

  it('keeps hostile labels inert in Markdown', async () => {
    const h = createHarness();
    h.accounts.add({
      label: '[x](command:workbench.action.terminal.sendSequence) <img src=x onerror=alert(1)>',
    });
    const service = new DefaultDiagnosticsService(h.deps);
    const report = await service.run({ includeAccountVerification: false });
    const markdown = new MarkdownJsonReportExporter().toMarkdown(report, {
      redact: true,
      describe: (check) => ({ title: String(check.params.account ?? check.id) }),
    });
    // Values are code spans (Markdown is not interpreted inside them); everything else must be escaped.
    const outsideCodeSpans = markdown.replace(/(`+)[^`\n]*?.*?\1/g, '');
    expect(markdown).toContain('`[x](command:workbench.action.terminal.sendSequence)');
    expect(outsideCodeSpans).toContain('\\[x\\](command:');
    expect(outsideCodeSpans).not.toMatch(/(^|[^\\])\[x\]\(command:/m);
    expect(outsideCodeSpans).not.toMatch(/(^|[^\\])<img/m);
  });
});

describe('diagnostics isolate failing dependencies', () => {
  function throwing(code: ConstructorParameters<typeof AwmError>[0]) {
    return () => {
      throw new AwmError(code, { details: { reason: 'leakcanary reason text' } });
    };
  }

  it('completes the run when every dependency fails, with codes and no messages', async () => {
    const h = createHarness();
    const rejecting = <T>(code: ConstructorParameters<typeof AwmError>[0]) =>
      (() => Promise.reject(new AwmError(code))) as () => Promise<T>;
    const deps: DiagnosticsDeps = {
      ...h.deps,
      runtime: { refresh: rejecting('AWM-PROC-001'), capabilities: rejecting('AWM-PROC-001') },
      accounts: { list: rejecting('AWM-CFG-004'), verify: rejecting('AWM-CFG-004') },
      bindings: {
        identify: rejecting('AWM-FS-002'),
        resolve: rejecting('AWM-FS-002'),
        list: rejecting('AWM-FS-002'),
      },
      workspace: { describe: throwing('AWM-INT-001') },
      settingsPort: { inspect: throwing('AWM-CFG-008') },
      settings: { current: throwing('AWM-CFG-008') },
      official: { detect: throwing('AWM-CMP-003') },
      hostEnv: {
        snapshot: () => {
          throw new Error('leakcanary message with sk-ant-api03-LEAKCANARY0123456789'); // secret-scan:allow (leak canary)
        },
      },
      history: { policyFor: rejecting('AWM-CFG-004'), retention: rejecting('AWM-CFG-004') },
      backup: {
        list: rejecting('AWM-BAK-002'),
        verify: rejecting('AWM-BAK-002'),
        rootPath: h.backup.rootPath,
      },
      transactions: { findIncomplete: rejecting('AWM-TX-002') },
      platform: {
        info: h.platform.info,
        paths: { ...h.platform.paths, homeDir: throwing('AWM-VAL-001') },
      },
    };
    const service = new DefaultDiagnosticsService(deps);
    const report = await service.run({ includeAccountVerification: true });
    const failed = new Set(report.checks.filter((c) => c.severity === 'error').map((c) => c.id));
    // Every check that needs a failing dependency failed on its own; nothing aborted the run.
    for (const id of [
      'cli.found',
      'official.installed',
      'env.supported',
      'env.credential-override',
      'shell.exports-config-dir',
      'account.directory',
      'account.verification',
      'settings.panel-config-dir-invalid',
      'workspace.binding',
      'history.retention',
      'backups.integrity',
      'recovery.incomplete-transactions',
    ]) {
      expect(failed, id).toContain(id);
    }
    expect(
      report.checks.every((check) => check.severity !== 'error' || check.errorCode !== undefined),
    ).toBe(true);
    expect(new Set(report.checks.map((check) => check.id)).size).toBeGreaterThanOrEqual(
      ALL_CHECKS.length - 6,
    );
    const everything = JSON.stringify(report) + h.logText();
    expect(everything).not.toMatch(/leakcanary/i);
    expect(everything).not.toContain('sk-ant-');
    expect(everything).not.toMatch(/\bat .+\.ts:\d+/);
  });
});
