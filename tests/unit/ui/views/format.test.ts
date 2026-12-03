import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';

import {
  MAX_DISPLAY_LENGTH,
  TimeFormatter,
  TooltipBuilder,
  accountIcon,
  accountThemeColorId,
  escapeIcons,
  escapeMarkdown,
  languageName,
  plainText,
  shortId,
} from '../../../../src/ui/views/format';
import { ACCOUNT_COLORS } from '../../../../src/domain/account';
import { fixedClock } from '../../../support/fakes';
import { NOW, minutesAgo, themeColorId } from './support/ui-services';

const RLO = String.fromCharCode(0x202e);
const LRI = String.fromCharCode(0x2066);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const NUL = String.fromCharCode(0);
const ESC = String.fromCharCode(0x1b);

function formatter(locale = 'en'): TimeFormatter {
  return new TimeFormatter(locale, fixedClock(NOW));
}

describe('TimeFormatter.relativeTime', () => {
  it.each([
    [0, 'just now'],
    [0.5, 'just now'],
    [1, '1 minute ago'],
    [44, '44 minutes ago'],
    [45, '1 hour ago'],
    [120, '2 hours ago'],
    [21 * 60, '21 hours ago'],
    [22 * 60, 'yesterday'],
    [3 * 24 * 60, '3 days ago'],
    [26 * 24 * 60, 'last month'],
    [90 * 24 * 60, '3 months ago'],
    [400 * 24 * 60, 'last year'],
    [3 * 365 * 24 * 60, '3 years ago'],
  ])('formats %s minutes ago as "%s"', (minutes, expected) => {
    expect(formatter().relativeTime(minutesAgo(minutes))).toBe(expected);
  });

  it('treats future timestamps (clock skew) as just now', () => {
    expect(formatter().relativeTime(minutesAgo(-30))).toBe('just now');
  });

  it('returns undefined for missing or unparsable timestamps', () => {
    expect(formatter().relativeTime(undefined)).toBeUndefined();
    expect(formatter().relativeTime('not a date')).toBeUndefined();
  });

  it('follows the display language', () => {
    expect(formatter('ar').relativeTime(minutesAgo(120))).toBe(
      new Intl.RelativeTimeFormat('ar', { numeric: 'auto' }).format(-2, 'hour'),
    );
  });

  it('falls back to English for unsupported or malformed locales', () => {
    expect(formatter('qps-ploc').relativeTime(minutesAgo(120))).toBe('2 hours ago');
    expect(formatter('en_US').relativeTime(minutesAgo(120))).toBe('2 hours ago');
  });
});

describe('TimeFormatter.absoluteTime', () => {
  it('formats with the medium date and short time style of the locale', () => {
    const expected = new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(NOW));
    expect(formatter().absoluteTime(NOW)).toBe(expected);
  });

  it('returns undefined for missing or unparsable timestamps', () => {
    expect(formatter().absoluteTime(undefined)).toBeUndefined();
    expect(formatter().absoluteTime('yesterday-ish')).toBeUndefined();
  });
});

describe('plainText', () => {
  it('removes control, line-separator and bidirectional characters and collapses spaces', () => {
    expect(plainText(`a${NUL}b${ESC}[31mc${RLO}d${LRI}e${LINE_SEPARATOR}f\n\tg  h`)).toBe(
      'a b [31mc d e f g h',
    );
  });

  it('shortens long text by code points with an ellipsis', () => {
    const text = '😀'.repeat(MAX_DISPLAY_LENGTH + 5);
    const shortened = plainText(text);
    expect(Array.from(shortened)).toHaveLength(MAX_DISPLAY_LENGTH);
    expect(shortened.endsWith('…')).toBe(true);
    expect(Array.from(shortened).every((char) => char === '😀' || char === '…')).toBe(true);
    expect(plainText('abcdef', 4)).toBe('abc…');
    expect(plainText('abcd', 4)).toBe('abcd');
  });
});

describe('escapeMarkdown', () => {
  it('neutralizes links, emphasis, HTML, autolinks and theme icons', () => {
    const hostile =
      '[Click](command:agentWorkspaceManager.accounts.remove) **x** <img src=x> https://evil.example $(bug)';
    const escaped = escapeMarkdown(hostile);
    expect(escaped).toBe(
      '\\[Click\\]\\(command\\:agentWorkspaceManager\\.accounts\\.remove\\) \\*\\*x\\*\\* \\<img src\\=x\\> https\\://evil\\.example \\$\\(bug\\)',
    );
    expect(escaped).not.toMatch(/(^|[^\\])\[/);
    expect(escaped).not.toMatch(/(^|[^\\])\(/);
  });

  it('keeps everything on one line (no new Markdown blocks from data)', () => {
    expect(escapeMarkdown('line\n# heading\n- item')).toBe('line \\# heading \\- item');
  });
});

describe('escapeIcons', () => {
  it('shows $(icon) syntax in data literally', () => {
    expect(escapeIcons('Client $(bug) A')).toBe('Client \\$(bug) A');
    expect(escapeIcons('Client A')).toBe('Client A');
  });
});

describe('shortId', () => {
  it('keeps the first block of an id', () => {
    expect(shortId('11111111-1111-4111-8111-111111111111')).toBe('11111111');
  });
});

describe('TooltipBuilder', () => {
  it('escapes every line and enables only the linked commands', () => {
    const tooltip = new TooltipBuilder()
      .title('Client [A]')
      .line('Folder: ~/x_y')
      .line(undefined)
      .line('')
      .bullets(['one*', 'two'])
      .bullets([])
      .separator()
      .links([
        { label: 'Switch', command: 'agentWorkspaceManager.switchAccount' },
        {
          label: 'Verify [now]',
          command: 'agentWorkspaceManager.accounts.verify',
          args: [{ kind: 'account', accountId: 'abc' }],
        },
      ])
      .links([])
      .build() as unknown as vscode.MarkdownString & { supportThemeIcons?: boolean };
    expect(tooltip.value).toBe(
      [
        '**Client \\[A\\]**',
        'Folder\\: \\~/x\\_y',
        '- one\\*\n- two',
        '---',
        `[Switch](command:agentWorkspaceManager.switchAccount) · [Verify \\[now\\]](command:agentWorkspaceManager.accounts.verify?${encodeURIComponent(
          JSON.stringify([{ kind: 'account', accountId: 'abc' }]),
        )})`,
      ].join('\n\n'),
    );
    expect(tooltip.isTrusted).toEqual({
      enabledCommands: [
        'agentWorkspaceManager.switchAccount',
        'agentWorkspaceManager.accounts.verify',
      ],
    });
    expect(tooltip.supportThemeIcons).toBe(false);
  });

  it('is not trusted when it has no command links', () => {
    expect(new TooltipBuilder().title('x').build().isTrusted).toBe(false);
  });
});

describe('account colours', () => {
  it('maps every account colour to a theme colour (DESIGN_SYSTEM.md)', () => {
    expect(ACCOUNT_COLORS.map((color) => accountThemeColorId(color))).toEqual([
      'terminal.ansiBlue',
      'terminal.ansiGreen',
      'terminal.ansiYellow',
      'charts.orange',
      'terminal.ansiRed',
      'charts.purple',
      'terminal.ansiMagenta',
      'terminal.ansiCyan',
      'disabledForeground',
    ]);
  });

  it('tints the icon only when the account has a colour', () => {
    const tinted = accountIcon('pass', 'green');
    expect(tinted.id).toBe('pass');
    expect(themeColorId(tinted.color)).toBe('terminal.ansiGreen');
    expect(accountIcon('pass', undefined).color).toBeUndefined();
  });
});

describe('languageName', () => {
  it('names the language in itself and keeps unknown codes', () => {
    expect(languageName('en')).toBe('English');
    expect(languageName('ar')).toBe(new Intl.DisplayNames(['ar'], { type: 'language' }).of('ar'));
    expect(languageName('not a locale')).toBe('not a locale');
  });
});
