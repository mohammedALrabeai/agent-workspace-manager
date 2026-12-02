import { describe, expect, it } from 'vitest';
import {
  extractFirstJsonObject,
  MAX_AUTH_STATUS_OUTPUT_CHARS,
  parseAuthStatusOutput,
  toAuthStatus,
} from '../../../../../src/adapters/claude/cli/auth-status-parser';
import type { AuthStatus, AuthStatusResult } from '../../../../../src/adapters/claude/types';

function ok(result: AuthStatusResult): AuthStatus {
  if (result.kind !== 'ok') throw new Error(`expected ok, got ${result.kind}`);
  return result.status;
}

const SIGNED_IN = {
  loggedIn: true,
  authMethod: 'claude.ai',
  apiProvider: 'firstParty',
  apiKeySource: '/login managed key',
  email: 'dev@example.com',
  orgId: '11111111-2222-4333-8444-555555555555',
  orgName: 'Example Org',
  subscriptionType: 'max',
  configDirectory: '/Users/dev/.claude-clients/a',
  loginExpiresAt: '2027-01-01T00:00:00.000Z',
};

describe('parseAuthStatusOutput: shapes', () => {
  it('maps a signed-in claude.ai result', () => {
    const result = parseAuthStatusOutput(JSON.stringify(SIGNED_IN, null, 2), 0);
    expect(result).toEqual({
      kind: 'ok',
      exitCode: 0,
      status: {
        loggedIn: true,
        authMethod: 'claude.ai',
        authMethodRaw: 'claude.ai',
        apiProvider: 'firstParty',
        apiKeySource: '/login managed key',
        identity: {
          email: 'dev@example.com',
          orgId: '11111111-2222-4333-8444-555555555555',
          orgName: 'Example Org',
        },
        subscriptionType: 'max',
        configDirectory: '/Users/dev/.claude-clients/a',
        loginExpiresAt: '2027-01-01T00:00:00.000Z',
      },
    });
  });

  it('treats exit code 1 with loggedIn:false as a normal signed-out result', () => {
    const result = parseAuthStatusOutput(
      '{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty"}\n',
      1,
    );
    expect(result).toEqual({
      kind: 'ok',
      exitCode: 1,
      status: {
        loggedIn: false,
        authMethod: 'none',
        authMethodRaw: 'none',
        apiProvider: 'firstParty',
        identity: {},
      },
    });
  });

  it.each(['none', 'claude.ai', 'oauth_token', 'api_key', 'api_key_helper', 'third_party'])(
    'keeps the documented authMethod %s',
    (method) => {
      const loggedIn = method !== 'none';
      const status = ok(
        parseAuthStatusOutput(JSON.stringify({ loggedIn, authMethod: method }), loggedIn ? 0 : 1),
      );
      expect(status.authMethod).toBe(method);
      expect(status.authMethodRaw).toBe(method);
    },
  );

  it('maps unknown or missing auth methods to "unknown" and keeps the raw value', () => {
    expect(
      ok(parseAuthStatusOutput('{"loggedIn":true,"authMethod":"gateway_sso"}', 0)),
    ).toMatchObject({
      authMethod: 'unknown',
      authMethodRaw: 'gateway_sso',
    });
    expect(
      ok(parseAuthStatusOutput('{"loggedIn":true,"authMethod":"Claude.AI"}', 0)).authMethod,
    ).toBe('unknown');
    expect(ok(parseAuthStatusOutput('{"loggedIn":true}', 0))).toMatchObject({
      authMethod: 'unknown',
      authMethodRaw: '',
    });
    expect(ok(parseAuthStatusOutput('{"loggedIn":true,"authMethod":7}', 0)).authMethod).toBe(
      'unknown',
    );
  });

  it('defaults apiProvider to firstParty and keeps reported providers', () => {
    expect(ok(parseAuthStatusOutput('{"loggedIn":false}', 1)).apiProvider).toBe('firstParty');
    expect(
      ok(
        parseAuthStatusOutput(
          '{"loggedIn":true,"authMethod":"third_party","apiProvider":"bedrock"}',
          0,
        ),
      ).apiProvider,
    ).toBe('bedrock');
    expect(ok(parseAuthStatusOutput('{"loggedIn":true,"apiProvider":null}', 0)).apiProvider).toBe(
      'firstParty',
    );
  });

  it('treats null, empty strings and wrong types of optional fields as absent', () => {
    const status = ok(
      parseAuthStatusOutput(
        JSON.stringify({
          loggedIn: true,
          authMethod: 'claude.ai',
          email: null,
          orgId: '',
          orgName: 42,
          subscriptionType: null,
          configDirectory: ['x'],
          loginExpiresAt: null,
          apiKeySource: {},
        }),
        0,
      ),
    );
    expect(status).toEqual({
      loggedIn: true,
      authMethod: 'claude.ai',
      authMethodRaw: 'claude.ai',
      apiProvider: 'firstParty',
      identity: {},
    });
  });

  it('ignores unknown keys (newer CLIs add fields)', () => {
    const output = JSON.stringify({
      loggedIn: false,
      authMethod: 'none',
      apiProvider: 'firstParty',
      analyticsDisabled: false,
      projectsDirectory: '/cfg/projects',
      configDirectory: '/cfg',
      loginExpiresAt: null,
      consoleProfileSignInOffered: true,
      planTier: 'max_5x',
    });
    const status = ok(parseAuthStatusOutput(output, 1));
    expect(Object.keys(status).sort()).toEqual([
      'apiProvider',
      'authMethod',
      'authMethodRaw',
      'configDirectory',
      'identity',
      'loggedIn',
    ]);
  });

  it('keeps configDirectory byte-exact (trailing slash, NFD, RTL)', () => {
    const dir = '/Users/dev/حساب/café/';
    expect(
      ok(parseAuthStatusOutput(JSON.stringify({ loggedIn: false, configDirectory: dir }), 1))
        .configDirectory,
    ).toBe(dir);
  });

  it('returns frozen results', () => {
    const result = parseAuthStatusOutput(JSON.stringify(SIGNED_IN), 0);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(ok(result))).toBe(true);
    expect(Object.isFrozen(ok(result).identity)).toBe(true);
  });
});

describe('parseAuthStatusOutput: noise and failures', () => {
  it('strips ANSI/VT sequences (Windows screen-reader mode appends ESC[2G, #113207)', () => {
    const noisy = `\u001b]0;claude\u0007\u001b[2K\u001b[1G{\n  "loggedIn": false,\n  "authMethod": "none"\n}\u001b[2G\n`;
    expect(ok(parseAuthStatusOutput(noisy, 1)).loggedIn).toBe(false);
  });

  it('finds the object after leading text and ignores trailing text', () => {
    const output =
      'Warning: something happened\n{"loggedIn":true,"authMethod":"api_key","apiKeySource":"ANTHROPIC_API_KEY"}\ntrailing {junk';
    expect(ok(parseAuthStatusOutput(output, 0))).toMatchObject({
      authMethod: 'api_key',
      apiKeySource: 'ANTHROPIC_API_KEY',
    });
  });

  it('is string-aware: braces and quotes inside strings do not end the object', () => {
    const output = JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      orgName: 'Braces } { and "quotes" \\ ok',
    });
    expect(ok(parseAuthStatusOutput(output, 0)).identity.orgName).toBe(
      'Braces } { and "quotes" \\ ok',
    );
  });

  it.each([
    ['', 'empty'],
    ['Not logged in. Run claude auth login to authenticate.\n', '--text output'],
    ['{"loggedIn": tr', 'truncated'],
    ['[1, 2, 3]', 'array without object'],
    ['{"authMethod": "none"}', 'missing loggedIn'],
    ['{"loggedIn": "false"}', 'string loggedIn'],
    ['{"loggedIn": 0}', 'numeric loggedIn'],
    ['{"loggedIn": null}', 'null loggedIn'],
    ["{'loggedIn': true}", 'single quotes'],
  ])('reports %j as unparseable (%s)', (stdout) => {
    expect(parseAuthStatusOutput(stdout, 1)).toEqual({ kind: 'unparseable', exitCode: 1 });
  });

  it.each([
    [true, 1],
    [false, 0],
    [true, 2],
    [false, 2],
    [true, null],
    [false, null],
  ])('refuses loggedIn=%s with exit code %s (contradictory evidence)', (loggedIn, exitCode) => {
    expect(parseAuthStatusOutput(JSON.stringify({ loggedIn }), exitCode)).toEqual({
      kind: 'unparseable',
      exitCode,
    });
  });

  it('refuses inputs above the size cap without scanning them', () => {
    const huge = `{"loggedIn":false}${' '.repeat(MAX_AUTH_STATUS_OUTPUT_CHARS)}`;
    expect(parseAuthStatusOutput(huge, 1)).toEqual({ kind: 'unparseable', exitCode: 1 });
  });
});

describe('extractFirstJsonObject', () => {
  it('skips a non-JSON braced region and continues after it', () => {
    expect(extractFirstJsonObject('note {not json} then {"a":1}')).toEqual({ a: 1 });
  });

  it('skips an opening brace that never closes', () => {
    expect(extractFirstJsonObject('{ unclosed {"a":2}')).toEqual({ a: 2 });
  });

  it('takes the FIRST valid object', () => {
    expect(extractFirstJsonObject('{"a":1}{"a":2}')).toEqual({ a: 1 });
  });

  it('finds the first balanced object wherever it starts (also inside other JSON text)', () => {
    expect(extractFirstJsonObject('[{"a":4}]')).toEqual({ a: 4 });
  });

  it('gives up after a bounded number of candidates', () => {
    expect(extractFirstJsonObject(`${'{x} '.repeat(8)}{"a":3}`)).toBeUndefined();
    expect(extractFirstJsonObject(`${'{x} '.repeat(7)}{"a":3}`)).toEqual({ a: 3 });
  });

  it('returns undefined when there is no brace', () => {
    expect(extractFirstJsonObject('no object here')).toBeUndefined();
  });
});

describe('toAuthStatus', () => {
  it('requires a boolean loggedIn', () => {
    expect(toAuthStatus({})).toBeUndefined();
    expect(toAuthStatus({ loggedIn: true })).toMatchObject({ loggedIn: true, identity: {} });
  });
});
