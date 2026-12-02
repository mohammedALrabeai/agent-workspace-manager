import { describe, expect, it } from 'vitest';

import { configValues, parseGitConfig } from '../../../../src/modules/workspaces/git-config';

function parse(text: string) {
  const entries = parseGitConfig(text);
  if (entries === undefined) throw new Error('expected a valid config');
  return entries;
}

describe('parseGitConfig: what git writes', () => {
  it('reads a typical clone config', () => {
    const entries = parse(
      [
        '[core]',
        '\trepositoryformatversion = 0',
        '\tbare = false',
        '[remote "origin"]',
        '\turl = git@github.com:acme/app.git',
        '\tfetch = +refs/heads/*:refs/remotes/origin/*',
        '[branch "main"]',
        '\tremote = origin',
        '',
      ].join('\n'),
    );
    expect(configValues(entries, 'remote', 'origin', 'url')).toEqual([
      'git@github.com:acme/app.git',
    ]);
    expect(configValues(entries, 'core', undefined, 'bare')).toEqual(['false']);
    expect(configValues(entries, 'branch', 'main', 'remote')).toEqual(['origin']);
  });

  it('matches sections and names case-insensitively, quoted subsections exactly', () => {
    const entries = parse('[Remote "Origin"]\n\tURL = a\n[remote "origin"]\n\turl = b\n');
    expect(configValues(entries, 'REMOTE', 'origin', 'Url')).toEqual(['b']);
    expect(configValues(entries, 'remote', 'Origin', 'url')).toEqual(['a']);
  });

  it('keeps every value in file order (multi-valued variables)', () => {
    const entries = parse('[remote "origin"]\nurl = first\nurl = second\n');
    expect(configValues(entries, 'remote', 'origin', 'url')).toEqual(['first', 'second']);
  });

  it('accepts the legacy [section.subsection] form (subsection lower-cased)', () => {
    const entries = parse('[remote.Origin]\nurl = legacy\n');
    expect(configValues(entries, 'remote', 'origin', 'url')).toEqual(['legacy']);
  });

  it('handles comments, blank lines, CRLF and a variable on the header line', () => {
    const text =
      '# comment\r\n; another\r\n\r\n[core] worktree = ../wt ; trailing\r\n[x]\r\n  y = 1 # c\r\n';
    const entries = parse(text);
    expect(configValues(entries, 'core', undefined, 'worktree')).toEqual(['../wt']);
    expect(configValues(entries, 'x', undefined, 'y')).toEqual(['1']);
  });

  it('a bare variable name means true', () => {
    const entries = parse('[core]\n\tbare\n\tsymlinks # comment\n[last]\n\tflag');
    expect(configValues(entries, 'core', undefined, 'bare')).toEqual(['true']);
    expect(configValues(entries, 'core', undefined, 'symlinks')).toEqual(['true']);
    expect(configValues(entries, 'last', undefined, 'flag')).toEqual(['true']);
  });

  it('applies git value rules: quotes, escapes, inner spaces and continuations', () => {
    const entries = parse(
      [
        '[v]',
        '\tquoted = "a # not a comment ; either"',
        '\tspaces =   one  two\t three   ',
        '\tescapes = tab\\tnew\\nback\\bquote\\"slash\\\\',
        '\tjoined = "ab"cd" e"',
        '\tcontinued = first \\',
        '   second',
        '\tempty =',
        '\tsub = x',
      ].join('\n'),
    );
    expect(configValues(entries, 'v', undefined, 'quoted')).toEqual(['a # not a comment ; either']);
    expect(configValues(entries, 'v', undefined, 'spaces')).toEqual(['one  two\t three']);
    expect(configValues(entries, 'v', undefined, 'escapes')).toEqual([
      'tab\tnew\nback\bquote"slash\\',
    ]);
    expect(configValues(entries, 'v', undefined, 'joined')).toEqual(['abcd e']);
    // The space before the backslash and the indentation of the next line are both kept, as git does.
    expect(configValues(entries, 'v', undefined, 'continued')).toEqual(['first    second']);
    expect(configValues(entries, 'v', undefined, 'empty')).toEqual(['']);
  });

  it('unescapes quoted subsection names', () => {
    const entries = parse('[remote "we\\"ird\\\\name"]\nurl = u\n');
    expect(configValues(entries, 'remote', 'we"ird\\name', 'url')).toEqual(['u']);
  });

  it('an empty file has no entries', () => {
    expect(parseGitConfig('')).toEqual([]);
  });
});

describe('parseGitConfig: malformed files are rejected as a whole', () => {
  it.each([
    ['a variable outside any section', 'url = x\n[remote "origin"]\nurl = y\n'],
    ['an unterminated quoted value', '[a]\nb = "open\n'],
    ['an unknown escape', '[a]\nb = bad\\q\n'],
    ['a header without "]"', '[remote "origin"\nurl = x\n'],
    ['an empty section name', '[]\nx = 1\n'],
    ['an unterminated subsection', '[remote "origin]\n'],
    ['a subsection that spans lines', '[remote "ori\ngin"]\n'],
    ['an escape at the end of a subsection', '[remote "origin\\'],
    ['a subsection without quotes', '[remote origin]\n'],
    ['a dotted name with a quoted subsection', '[a.b "c"]\nx = 1\n'],
    ['an empty legacy part', '[remote.]\nx = 1\n'],
    ['a variable name starting with a digit', '[a]\n1b = x\n'],
    ['text after a variable name', '[a]\nb c\n'],
    ['a stray character', '[a]\n= x\n'],
  ])('%s', (_label, text) => {
    expect(parseGitConfig(text)).toBeUndefined();
  });
});
