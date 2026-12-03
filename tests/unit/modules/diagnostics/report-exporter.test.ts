import { describe, expect, it } from 'vitest';

import {
  MarkdownJsonReportExporter,
  REPORT_FORMAT,
  REPORT_SCHEMA_VERSION,
  type DiagnosticCheck,
  type DiagnosticReport,
  type ReportExportOptions,
} from '../../../../src/modules/diagnostics';

const HOME = '/Users/jane';

function report(checks: readonly DiagnosticCheck[]): DiagnosticReport {
  return {
    generatedAt: '2026-12-02T12:00:00.000Z',
    extensionVersion: '0.1.0',
    vscodeVersion: '1.148.0',
    platform: 'darwin arm64 25.5.0',
    checks,
  };
}

const CHECKS: readonly DiagnosticCheck[] = [
  {
    id: 'account.directory',
    category: 'accounts',
    severity: 'error',
    params: {
      account: 'jane.doe@example.com',
      path: '/Users/jane/.claude-clients/Acme Corp',
      missing: 1,
      managed: true,
    },
    errorCode: 'AWM-CFG-001',
    recovery: 'reconnectAccount',
  },
  { id: 'cli.found', category: 'installation', severity: 'ok', params: { version: '2.1.334' } },
  { id: 'env.subprocess-scrub', category: 'environment', severity: 'info', params: {} },
  { id: 'backups.integrity', category: 'backups', severity: 'warning', params: { verified: 2 } },
];

const titles: ReportExportOptions['describe'] = (check) => ({
  title: `Title of ${check.id}`,
  ...(check.id === 'account.directory'
    ? { detail: `Folder ${String(check.params.path)} of ${String(check.params.account)}` }
    : {}),
});

function exporter(secrets: readonly string[] = ['Acme Corp']): MarkdownJsonReportExporter {
  return new MarkdownJsonReportExporter({ homeDir: () => HOME, secrets: () => secrets });
}

describe('MarkdownJsonReportExporter.toMarkdown', () => {
  it('writes the header, a summary and one section per category in report order', () => {
    const markdown = exporter().toMarkdown(report(CHECKS), { redact: true, describe: titles });
    const lines = markdown.split('\n');
    expect(lines.slice(0, 8)).toEqual([
      '# Agent Workspace Manager diagnostics report',
      '',
      '- Generated: `2026-12-02T12:00:00.000Z`',
      '- Extension version: `0.1.0`',
      '- VS Code version: `1.148.0`',
      '- Platform: `darwin arm64 25.5.0`',
      '- Redacted: yes',
      '- Summary: 4 checks, 1 ok, 1 info, 1 warnings, 1 errors',
    ]);
    const headings = lines.filter((line) => line.startsWith('## '));
    expect(headings).toEqual(['## Installation', '## Environment', '## Accounts', '## Backups']);
    expect(markdown).toContain(
      '- [OK] Title of cli.found\n  - id: `cli.found`\n  - version: `2.1.334`',
    );
    expect(markdown).toContain(
      '- [INFO] Title of env.subprocess-scrub\n  - id: `env.subprocess-scrub`\n',
    );
    expect(markdown).toContain('- [WARN] Title of backups.integrity');
    expect(markdown).toContain(
      '- [ERROR] Title of account.directory\n' +
        '  - Folder ~/.claude-clients/\\<redacted\\> of \\<email\\>\n' +
        '  - id: `account.directory`, code: `AWM-CFG-001`, recovery: `reconnectAccount`\n' +
        '  - account: `<email>`\n' +
        '  - path: `~/.claude-clients/<redacted>`\n' +
        '  - missing: `1`\n' +
        '  - managed: `true`',
    );
    expect(markdown.endsWith('\n')).toBe(true);
  });

  it('redacts e-mails, home paths, known identities and the user name; passes redacted params to describe()', () => {
    const seen: DiagnosticCheck[] = [];
    const markdown = exporter(['Acme Corp', 'org-123']).toMarkdown(
      report([
        {
          id: 'x.y',
          category: 'settings',
          severity: 'info',
          params: {
            note: 'acme corp uses org-123 for jane in /Volumes/jane/data and C:\\Users\\jane\\x',
            other: 'janet and jane-doe and xjane',
          },
        },
      ]),
      {
        redact: true,
        describe: (check) => {
          seen.push(check);
          return { title: `About ${String(check.params.note)} jane@example.com ${HOME}/x` };
        },
      },
    );
    expect(seen[0]?.params.note).toBe(
      '<redacted> uses <redacted> for <user> in /Volumes/<user>/data and C:~\\x',
    );
    expect(markdown).not.toMatch(/acme|org-123|example\.com/i);
    expect(markdown).not.toMatch(/\bjane\b/);
    expect(markdown).toContain('`janet and <user>-doe and xjane`');
    expect(markdown).toContain('About \\<redacted\\> uses \\<redacted\\> for \\<user\\>');
    expect(markdown).toContain('\\<email\\> ~/x');
  });

  it('leaves the report as it is when redaction is off', () => {
    const markdown = exporter().toMarkdown(
      report([
        ...CHECKS,
        { id: 'z.z', category: 'recovery', severity: 'ok', params: { absent: undefined, n: 0 } },
      ]),
      { redact: false, describe: titles },
    );
    expect(markdown).toContain('  - id: `z.z`\n  - n: `0`\n');
    expect(markdown).not.toContain('absent');
    expect(markdown).toContain('- Redacted: no');
    expect(markdown).toContain('`/Users/jane/.claude-clients/Acme Corp`');
    expect(markdown).toContain('`jane.doe@example.com`');
  });

  it('redacts unless redact is exactly false', () => {
    const options = { redact: undefined, describe: titles } as unknown as ReportExportOptions;
    expect(exporter().toMarkdown(report(CHECKS), options)).toContain('- Redacted: yes');
  });

  it('falls back to the check id when describe() fails or returns no title', () => {
    const variants: Array<ReportExportOptions['describe']> = [
      () => {
        throw new Error('l10n bug');
      },
      () => ({ title: '   ' }),
      () => 'text' as never,
      () => null as never,
      undefined as never,
      () => ({ title: 'Kept', detail: 42 }) as never,
    ];
    const results = variants.map((describe) =>
      exporter().toMarkdown(report([CHECKS[1] as DiagnosticCheck]), { redact: true, describe }),
    );
    for (const markdown of results.slice(0, 5)) expect(markdown).toContain('- [OK] cli.found\n');
    expect(results[5]).toContain('- [OK] Kept\n  - id: `cli.found`');
  });

  it('keeps the output inert: escaped titles, fenced values, one line per value', () => {
    const markdown = exporter([]).toMarkdown(
      report([
        {
          id: 'x.y',
          category: 'workspace',
          severity: 'ok',
          params: {
            label: 'a `tick` and ``two``',
            start: '`edge`',
            newline: 'first\nsecond\r\nthird\u2028fourth',
            bidi: 'abc\u202Edef\u2066x',
            empty: '',
          },
        },
      ]),
      {
        redact: false,
        describe: () => ({
          title: '[click](command:workbench.action.reloadWindow) <img src=x> *bold* _u_ |t| ~s~ \\',
          detail: 'line\nbreak',
        }),
      },
    );
    expect(markdown).toContain(
      '- [OK] \\[click\\](command:workbench.action.reloadWindow) \\<img src=x\\> \\*bold\\* \\_u\\_ \\|t\\| ~s~ \\\\',
    );
    expect(markdown).toContain('  - line break');
    expect(markdown).toContain('  - label: ``` a `tick` and ``two`` ```');
    expect(markdown).toContain('  - start: `` `edge` ``');
    expect(markdown).toContain('  - newline: `first second  third fourth`');
    expect(markdown).toContain('  - bidi: `abc def x`');
    expect(markdown).toContain('  - empty: ` `');
    expect(markdown).not.toContain('\u202E');
  });

  it('never drops checks of unexpected categories or severities', () => {
    const markdown = exporter().toMarkdown(
      report([
        { id: 'x.y', category: 'mystery_*' as never, severity: 'fatal' as never, params: {} },
        { id: 'y.z', category: 'recovery', severity: 'ok', params: { skipped: undefined } },
      ]),
      { redact: true, describe: titles },
    );
    expect(markdown).toContain('## Recovery');
    expect(markdown).toContain('## mystery\\_\\*');
    expect(markdown).toContain('- [fatal] Title of x.y');
    expect(markdown).toContain('- Summary: 2 checks, 1 ok, 0 info, 0 warnings, 0 errors');
    expect(markdown.indexOf('## Recovery')).toBeLessThan(markdown.indexOf('## mystery'));
    expect(markdown).not.toContain('skipped');
  });

  it('works without redaction sources and survives failing ones', () => {
    const quiet = new MarkdownJsonReportExporter();
    expect(quiet.toMarkdown(report(CHECKS), { redact: true, describe: titles })).toContain(
      '`/Users/jane/.claude-clients/Acme Corp`',
    );
    const failing = new MarkdownJsonReportExporter({
      homeDir: () => {
        throw new Error('no home');
      },
      secrets: () => {
        throw new Error('no secrets');
      },
    });
    expect(failing.toMarkdown(report(CHECKS), { redact: true, describe: titles })).toContain(
      '<email>',
    );
    const odd = new MarkdownJsonReportExporter({
      homeDir: () => '/ab',
      secrets: () => [42 as never, 'Acme Corp'],
    });
    const markdown = odd.toMarkdown(report(CHECKS), { redact: true, describe: titles });
    expect(markdown).toContain('`/Users/jane/.claude-clients/<redacted>`');
    expect(markdown).not.toContain('<user>');
  });
});

describe('MarkdownJsonReportExporter.toJson', () => {
  it('exports the same data as JSON, redacted', () => {
    const json = exporter().toJson(report(CHECKS), { redact: true });
    const document = JSON.parse(json) as Record<string, unknown>;
    expect(document).toEqual({
      format: REPORT_FORMAT,
      schemaVersion: REPORT_SCHEMA_VERSION,
      generatedAt: '2026-12-02T12:00:00.000Z',
      extensionVersion: '0.1.0',
      vscodeVersion: '1.148.0',
      platform: 'darwin arm64 25.5.0',
      redacted: true,
      summary: { total: 4, ok: 1, info: 1, warning: 1, error: 1 },
      checks: [
        {
          id: 'account.directory',
          category: 'accounts',
          severity: 'error',
          errorCode: 'AWM-CFG-001',
          recovery: 'reconnectAccount',
          params: {
            account: '<email>',
            path: '~/.claude-clients/<redacted>',
            missing: 1,
            managed: true,
          },
        },
        {
          id: 'cli.found',
          category: 'installation',
          severity: 'ok',
          params: { version: '2.1.334' },
        },
        { id: 'env.subprocess-scrub', category: 'environment', severity: 'info', params: {} },
        {
          id: 'backups.integrity',
          category: 'backups',
          severity: 'warning',
          params: { verified: 2 },
        },
      ],
    });
    expect(json.endsWith('\n')).toBe(true);
    expect(REPORT_FORMAT).toBe('agent-workspace-manager.diagnostics');
  });

  it('exports raw values when redaction is off', () => {
    const document = JSON.parse(exporter().toJson(report(CHECKS), { redact: false })) as {
      redacted: boolean;
      checks: Array<{ params: Record<string, unknown> }>;
    };
    expect(document.redacted).toBe(false);
    expect(document.checks[0]?.params.account).toBe('jane.doe@example.com');
  });
});
