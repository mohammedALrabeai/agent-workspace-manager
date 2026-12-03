import { describe, expect, it } from 'vitest';
import {
  accountIdArg,
  addAccountArgs,
  bindingIdArg,
  importAccountArgs,
  sessionArg,
  settingArg,
  signInArgs,
} from '../../../../src/ui/commands/args';
import { ACCOUNT_A, BINDING_1, SESSION_1 } from './support/fake-services';

class Impostor {
  readonly kind = 'account';
  readonly accountId = ACCOUNT_A;
}

describe('accountIdArg', () => {
  it('accepts account nodes and { accountId }', () => {
    expect(accountIdArg({ kind: 'account', accountId: ACCOUNT_A })).toBe(ACCOUNT_A);
    expect(accountIdArg({ accountId: ACCOUNT_A })).toBe(ACCOUNT_A);
    expect(
      accountIdArg(Object.assign(Object.create(null) as object, { accountId: ACCOUNT_A })),
    ).toBe(ACCOUNT_A);
  });

  it.each([
    ['undefined', undefined],
    ['a string id', ACCOUNT_A],
    ['a node with a forged id', { kind: 'account', accountId: '../../etc/passwd' }],
    ['a node of another kind', { kind: 'session', accountId: ACCOUNT_A }],
    ['extra keys', { accountId: ACCOUNT_A, path: '/tmp/evil' }],
    ['a non-uuid id', { accountId: 'not-a-uuid' }],
    ['an array', [ACCOUNT_A]],
    ['a number id', { accountId: 42 }],
  ])('ignores %s', (_name, value) => {
    expect(accountIdArg(value)).toBeUndefined();
  });

  it('accepts class instances only through the node guard', () => {
    expect(accountIdArg(new Impostor())).toBe(ACCOUNT_A);
    expect(accountIdArg(Object.assign(new Impostor(), { kind: 'x' }))).toBeUndefined();
  });
});

describe('signInArgs', () => {
  it('accepts nodes and { accountId, method? }', () => {
    expect(signInArgs({ kind: 'account', accountId: ACCOUNT_A })).toEqual({ accountId: ACCOUNT_A });
    expect(signInArgs({ accountId: ACCOUNT_A })).toEqual({ accountId: ACCOUNT_A });
    expect(signInArgs({ accountId: ACCOUNT_A, method: 'sso' })).toEqual({
      accountId: ACCOUNT_A,
      method: 'sso',
    });
  });

  it('rejects unknown methods, ids and keys', () => {
    expect(signInArgs({ accountId: ACCOUNT_A, method: 'password' })).toBeUndefined();
    expect(signInArgs({ accountId: 'x' })).toBeUndefined();
    expect(signInArgs({ accountId: ACCOUNT_A, email: 'a@b.c' })).toBeUndefined();
    expect(signInArgs({ method: 'sso' })).toBeUndefined();
    expect(signInArgs(undefined)).toBeUndefined();
  });
});

describe('addAccountArgs', () => {
  it('accepts the documented shape and normalizes the label', () => {
    expect(addAccountArgs({ label: '  Client   A ' })).toEqual({ label: 'Client A' });
    expect(
      addAccountArgs({
        label: 'B',
        color: 'blue',
        rememberIdentity: true,
        signIn: true,
        method: 'console',
      }),
    ).toEqual({
      label: 'B',
      color: 'blue',
      rememberIdentity: true,
      signIn: true,
      method: 'console',
    });
  });

  it.each([
    ['no label', { color: 'blue' }],
    ['an empty label', { label: '   ' }],
    ['a label with a bidi override', { label: 'Client\u202eA' }],
    ['a label that is too long', { label: 'x'.repeat(49) }],
    ['a non-string label', { label: 7 }],
    ['an unknown colour', { label: 'A', color: 'chartreuse' }],
    ['a non-boolean consent', { label: 'A', rememberIdentity: 'yes' }],
    ['a non-boolean sign-in flag', { label: 'A', signIn: 1 }],
    ['an unknown method', { label: 'A', method: 'token' }],
    ['an unknown key', { label: 'A', configDir: '/tmp/x' }],
    ['a string', 'A'],
  ])('ignores %s', (_name, value) => {
    expect(addAccountArgs(value)).toBeUndefined();
  });
});

describe('importAccountArgs', () => {
  it('accepts { default: true } and { path } with optional extras', () => {
    expect(importAccountArgs({ default: true })).toEqual({ source: { kind: 'default' } });
    expect(
      importAccountArgs(
        { path: '/home/tester/.claude-x', label: 'X', color: 'red', rememberIdentity: false },
        'linux',
      ),
    ).toEqual({
      source: { kind: 'path', path: '/home/tester/.claude-x' },
      label: 'X',
      color: 'red',
      rememberIdentity: false,
    });
  });

  it('judges the path by the rules of the given platform (default: the host)', () => {
    const windowsPath = 'C:\\Users\\tester\\.claude-x';
    expect(importAccountArgs({ path: windowsPath }, 'win32')).toEqual({
      source: { kind: 'path', path: windowsPath },
    });
    expect(importAccountArgs({ path: windowsPath }, 'darwin')).toBeUndefined();
    expect(importAccountArgs({ path: '/home/tester/.claude-x' }, 'win32')).toBeUndefined();
    const hostPath = process.platform === 'win32' ? windowsPath : '/home/tester/.claude-x';
    expect(importAccountArgs({ path: hostPath })).toEqual({
      source: { kind: 'path', path: hostPath },
    });
  });

  it.each([
    ['both sources', { default: true, path: '/x' }],
    ['no source', { label: 'X' }],
    ['default other than true', { default: 'yes' }],
    ['a relative path', { path: 'relative/dir' }],
    ['a tilde path', { path: '~/.claude' }],
    ['a path with NUL', { path: '/tmp/a\u0000b' }],
    ['a non-string path', { path: 5 }],
    ['an invalid label', { default: true, label: '' }],
    ['an unknown colour', { default: true, color: 'pink' }],
    ['a non-boolean consent', { default: true, rememberIdentity: 'no' }],
    ['an unknown key', { default: true, signIn: true }],
    ['null', null],
  ])('ignores %s', (_name, value) => {
    expect(importAccountArgs(value)).toBeUndefined();
  });
});

describe('session, binding and setting arguments', () => {
  it('keeps only the ids of a session node', () => {
    expect(
      sessionArg({ kind: 'session', accountId: ACCOUNT_A, sessionId: SESSION_1, path: '/evil' }),
    ).toEqual({
      kind: 'session',
      accountId: ACCOUNT_A,
      sessionId: SESSION_1,
    });
    expect(
      sessionArg({ kind: 'session', accountId: ACCOUNT_A, sessionId: '../x' }),
    ).toBeUndefined();
    expect(sessionArg({ accountId: ACCOUNT_A, sessionId: SESSION_1 })).toBeUndefined();
  });

  it('accepts binding nodes only', () => {
    expect(bindingIdArg({ kind: 'binding', bindingId: BINDING_1 })).toBe(BINDING_1);
    expect(bindingIdArg({ bindingId: BINDING_1 })).toBeUndefined();
    expect(bindingIdArg({ kind: 'binding', bindingId: 'x' })).toBeUndefined();
  });

  it('accepts known setting keys only', () => {
    expect(settingArg({ setting: 'claude.executablePath' })).toBe('claude.executablePath');
    expect(settingArg({ setting: 'terminal.integrated.env.osx' })).toBeUndefined();
    expect(settingArg({ setting: 'claude.executablePath', extra: 1 })).toBeUndefined();
    expect(settingArg('claude.executablePath')).toBeUndefined();
  });
});
