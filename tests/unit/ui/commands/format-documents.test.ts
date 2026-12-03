import { describe, expect, it } from 'vitest';
import {
  MarkdownDocument,
  aboutMarkdown,
  accountDetailsMarkdown,
  backupVerificationMarkdown,
  code,
  historyPolicyMarkdown,
  retentionMarkdown,
} from '../../../../src/ui/commands/documents';
import {
  absoluteTime,
  displayLocale,
  formatBytes,
  formatList,
  plain,
  relativeTime,
} from '../../../../src/ui/commands/format';
import {
  ACCOUNT_A,
  HOME,
  NOW,
  accountRecord,
  accountView,
  backupSummary,
} from './support/fake-services';

const env = {
  language: 'en',
  now: new Date(NOW),
  displayPath: (path: string) => (path.startsWith(HOME) ? `~${path.slice(HOME.length)}` : path),
};

describe('plain', () => {
  it('reduces data to single-line plain text without links, codicons or direction controls', () => {
    expect(plain('[Open](command:workbench.action.terminal.sendSequence)')).toBe(
      '(Open)(command:workbench.action.terminal.sendSequence)',
    );
    expect(plain('$(alert) Client')).toBe('$ (alert) Client');
    expect(plain('a\u202eb\u2066c\nd\te')).toBe('a b c d e');
    expect(plain('  spaced   out  ')).toBe('spaced out');
  });

  it('cuts long values with an ellipsis', () => {
    expect(plain('x'.repeat(10), 5)).toBe('xxxx…');
    expect(plain('xxxxx', 5)).toBe('xxxxx');
  });
});

describe('time, size and list formatting', () => {
  const now = new Date(NOW);
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

  it('formats relative times in the display language', () => {
    expect(relativeTime(ago(10_000), now, 'en')).toBe('10 seconds ago');
    expect(relativeTime(ago(5 * 60_000), now, 'en')).toBe('5 minutes ago');
    expect(relativeTime(ago(2 * 3_600_000), now, 'en')).toBe('2 hours ago');
    expect(relativeTime(ago(3 * 86_400_000), now, 'en')).toBe('3 days ago');
    expect(relativeTime(ago(65 * 86_400_000), now, 'en')).toBe('2 months ago');
    expect(relativeTime(ago(800 * 86_400_000), now, 'en')).toBe('2 years ago');
    expect(relativeTime(new Date(now.getTime() + 86_400_000).toISOString(), now, 'en')).toBe(
      'tomorrow',
    );
    expect(relativeTime(ago(2 * 3_600_000), now, 'ar')).not.toBe('2 hours ago');
  });

  it('returns undefined for missing or unreadable timestamps', () => {
    expect(relativeTime(undefined, now, 'en')).toBeUndefined();
    expect(relativeTime('yesterday', now, 'en')).toBeUndefined();
    expect(absoluteTime(undefined, 'en')).toBeUndefined();
    expect(absoluteTime('not a date', 'en')).toBeUndefined();
    expect(absoluteTime(NOW, 'en')).toMatch(/2026/);
  });

  it('falls back to English for unknown display languages', () => {
    expect(displayLocale('ar')).toBe('ar');
    expect(displayLocale('not a locale!')).toBe('en');
    expect(relativeTime(ago(60_000), now, '!!')).toBe('1 minute ago');
  });

  it('formats sizes and lists', () => {
    expect(formatBytes(512, 'en')).toBe('512 bytes');
    expect(formatBytes(0, 'en')).toBe('0 bytes');
    expect(formatBytes(-5, 'en')).toBe('0 bytes');
    expect(formatBytes(Number.NaN, 'en')).toBe('0 bytes');
    expect(formatBytes(1536, 'en')).toBe('1.5 kB');
    expect(formatBytes(3 * 1024 ** 2, 'en')).toBe('3 MB');
    expect(formatBytes(2 * 1024 ** 5, 'en')).toBe('2,048 TB');
    expect(formatList(['A', 'B', 'C'], 'en')).toBe('A, B, and C');
  });
});

describe('Markdown documents', () => {
  it('wraps data in code spans that cannot be broken out of', () => {
    expect(code('plain')).toBe('`plain`');
    expect(code('a`b')).toBe('``a`b``');
    expect(code('`start')).toBe('`` `start ``');
    expect(code('')).toBe('` `');
    expect(code('line\nbreak\u202e')).toBe('`line break`');
    expect(code('x'.repeat(600))).toHaveLength(500 + 2);
  });

  it('writes headings, paragraphs, bullets and tables on single lines with escaped pipes', () => {
    const markdown = new MarkdownDocument()
      .heading(2, 'Title\nwith break')
      .paragraph('first\nsecond')
      .bullets([])
      .bullets(['one', 'two'])
      .table(['A', 'B'], [[code('x|y'), 'z']])
      .trusted('**bold**')
      .toString();
    expect(markdown).toBe(
      '## Title with break\n\nfirst second\n\n- one\n- two\n\n| A | B |\n| --- | --- |\n| `x\\|y` | z |\n\n**bold**\n',
    );
  });

  it('describes default, managed and imported accounts', () => {
    const fresh = accountView(
      accountRecord(ACCOUNT_A, { label: 'Default', configDir: { kind: 'default' } }),
      {
        health: 'unknown',
        lastVerification: undefined,
        isDefault: true,
      },
    );
    const text = accountDetailsMarkdown(fresh, env);
    expect(text).toContain('| State | not verified yet |');
    expect(text).toContain('| Folder | `~/.claude` |');
    expect(text).toContain('| Folder type | Claude Code default folder |');
    expect(text).toContain('| Default account | Yes |');
    expect(text).toContain('| Color | none |');
    expect(text).toContain('| Last verification | never |');
    expect(text).toContain('| Signed-in identity (last known) | unknown |');
    const imported = accountView(
      accountRecord(ACCOUNT_A, { managedDirectory: false, color: 'purple' }),
      {
        lastVerification: {
          at: NOW,
          outcome: 'authenticated',
          identity: { orgId: 'org-1' },
          authMethod: '',
        },
      },
    );
    const importedText = accountDetailsMarkdown(imported, env);
    expect(importedText).toContain('| Folder type | Imported |');
    expect(importedText).toContain('| Color | Purple |');
    expect(importedText).toContain('`org-1`');
    expect(importedText).toContain('| Sign-in method | unknown |');
  });

  it('describes the policy with and without a grant', () => {
    const isolated = historyPolicyMarkdown(
      { workspacePath: `${HOME}/p`, policy: { mode: 'isolated' }, labelOf: (id) => id },
      env,
    );
    expect(isolated).toContain('Isolated: each account sees only its own conversations (default).');
    expect(isolated).not.toContain('Accounts that share history');
    const global = historyPolicyMarkdown(
      {
        workspacePath: `${HOME}/p`,
        policy: {
          mode: 'global',
          grant: {
            id: 'g',
            mode: 'global',
            accountIds: ['a', 'b'],
            createdAt: 'bad',
            updatedAt: 'bad',
          },
        },
        labelOf: (id) => id.toUpperCase(),
      },
      env,
    );
    expect(global).toContain('Shared across all projects');
    expect(global).toContain('Accounts that share history: `A`, `B`');
    expect(global).toContain('Shared since: never');
  });

  it('lists retention and backup verification results', () => {
    expect(
      retentionMarkdown([
        { label: 'X', info: { accountId: 'x', cleanupPeriodDays: 14, assumedDefault: true } },
      ]),
    ).toContain('| `X` | 30 days (Claude Code default) |  |');
    const rows = backupVerificationMarkdown(
      [
        {
          summary: backupSummary({ description: 'a|b' }),
          result: { id: 'x', ok: true, missing: [], mismatched: [], manifestValid: true },
        },
      ],
      env,
    );
    expect(rows).toContain('`a\\|b`');
    expect(rows).toContain('(1 hour ago)');
  });

  it('builds the About document in English or Arabic', () => {
    expect(aboutMarkdown('1.2.3', 'en')).toContain(
      'Agent Workspace Manager `1.2.3`. Independent extension',
    );
    expect(aboutMarkdown('$&', 'en')).toContain('Agent Workspace Manager `$&`.');
    const arabic = aboutMarkdown('1.2.3', 'AR');
    expect(arabic.startsWith('# About Agent Workspace Manager\n\n<div dir="rtl" lang="ar">')).toBe(
      true,
    );
    expect(arabic.trimEnd().endsWith('</div>')).toBe(true);
  });
});
