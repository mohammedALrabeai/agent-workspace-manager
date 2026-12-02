/**
 * Claude Code CLI output variants observed per version (docs/research/CLAUDE_CODE_INTEGRATION.md §4, §9;
 * COMPATIBILITY_LIMITATIONS.md §3 LX-2/LX-3/LX-6/LX-15, §8 V1-V3). Fixtures are the documented shapes with
 * fake identities; re-check them whenever a new CLI version is added to TESTED_RANGE.
 */
import { describe, expect, it } from 'vitest';
import { parseAuthStatusOutput } from '../../../src/adapters/claude/cli/auth-status-parser';
import {
  capabilitiesFor,
  parseClaudeVersion,
  parseVersionNumbers,
  supportStatus,
  TESTED_RANGE,
} from '../../../src/adapters/claude/cli/version';
import type { AuthStatus, AuthStatusResult } from '../../../src/adapters/claude/types';

function status(result: AuthStatusResult): AuthStatus {
  if (result.kind !== 'ok') throw new Error(`expected ok, got ${result.kind}`);
  return result.status;
}

const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

describe('`claude --version` (V1)', () => {
  it.each([
    ['2.1.221 (Claude Code)\n', '2.1.221'],
    ['2.1.334 (Claude Code)\n', '2.1.334'],
    ['2.1.211 (Claude Code)\n', '2.1.211'], // docs example (setup)
    ['2.1.334 (Claude Code)\r\n', '2.1.334'], // Windows line ending
  ])('parses %j', (output, version) => {
    const parsed = parseClaudeVersion(output);
    expect(
      parsed === undefined ? undefined : `${parsed.major}.${parsed.minor}.${parsed.patch}`,
    ).toBe(version);
  });
});

describe('version gates against the compatibility matrix', () => {
  it.each<[string, Partial<Record<keyof ReturnType<typeof capabilitiesFor>, boolean>>, string]>([
    ['2.1.40', { authSubcommands: false }, 'too-old'],
    ['2.1.41', { authSubcommands: true, safeAuthStatus: false }, 'too-old'],
    ['2.1.221', { crossProjectResumeById: false, configDirectoryField: false }, 'too-old'],
    ['2.1.223', { crossProjectResumeById: true, projectDirNameOverride: false }, 'too-old'],
    ['2.1.268', { configDirectoryField: true, safeAuthStatus: false }, 'too-old'],
    [
      '2.1.317',
      {
        safeAuthStatus: true,
        resumeByTranscriptPath: true,
        loginExpiresAtField: false,
        noIdeAutoInstall: false,
      },
      'supported',
    ],
    [
      '2.1.318',
      { loginExpiresAtField: true, noIdeAutoInstall: true, rtlPathsSafeOnWindows: false },
      'supported',
    ],
    ['2.1.334', { rtlPathsSafeOnWindows: true }, 'supported'],
    ['2.1.400', { rtlPathsSafeOnWindows: true, safeAuthStatus: true }, 'untested-newer'],
  ])('%s', (raw, expected, support) => {
    const version = parseVersionNumbers(raw);
    if (version === undefined) throw new Error('bad fixture');
    expect(capabilitiesFor(version)).toMatchObject(expected);
    expect(supportStatus(version)).toBe(support);
  });

  it('tests against the documented range', () => {
    expect(TESTED_RANGE).toEqual({ min: '2.1.317', maxTested: '2.1.334' });
  });
});

describe('`auth status --json` shapes (V2)', () => {
  it('2.1.221 signed out (E05): three fields, exit 1', () => {
    const output = '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}';
    expect(status(parseAuthStatusOutput(output, 1))).toEqual({
      loggedIn: false,
      authMethod: 'none',
      authMethodRaw: 'none',
      apiProvider: 'firstParty',
      identity: {},
    });
  });

  it('2.1.334 signed out (E06/LX-2): extra fields, loginExpiresAt null, pretty-printed', () => {
    const output = pretty({
      loggedIn: false,
      authMethod: 'none',
      apiProvider: 'firstParty',
      analyticsDisabled: false,
      projectsDirectory: '/tmp/awm/cfg/projects',
      configDirectory: '/tmp/awm/cfg',
      loginExpiresAt: null,
      consoleProfileSignInOffered: true,
    });
    const parsed = status(parseAuthStatusOutput(output, 1));
    expect(parsed.configDirectory).toBe('/tmp/awm/cfg');
    expect(parsed.loginExpiresAt).toBeUndefined();
  });

  it('claude.ai sign-in shape (#45922): apiKeySource and a null subscriptionType', () => {
    const output = pretty({
      loggedIn: true,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      apiKeySource: '/login managed key',
      email: 'user@example.com',
      orgId: '00000000-0000-4000-8000-000000000001',
      orgName: 'Example',
      subscriptionType: null,
    });
    expect(status(parseAuthStatusOutput(output, 0))).toEqual({
      loggedIn: true,
      authMethod: 'claude.ai',
      authMethodRaw: 'claude.ai',
      apiProvider: 'firstParty',
      apiKeySource: '/login managed key',
      identity: {
        email: 'user@example.com',
        orgId: '00000000-0000-4000-8000-000000000001',
        orgName: 'Example',
      },
    });
  });

  it.each([
    [
      { authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' },
      'api_key',
    ],
    [{ authMethod: 'oauth_token', apiProvider: 'firstParty' }, 'oauth_token'],
    [
      { authMethod: 'api_key_helper', apiProvider: 'firstParty', apiKeySource: 'apiKeyHelper' },
      'api_key_helper',
    ],
    [{ authMethod: 'third_party', apiProvider: 'bedrock' }, 'third_party'],
    [{ authMethod: 'third_party', apiProvider: 'vertex' }, 'third_party'],
    [{ authMethod: 'third_party', apiProvider: 'foundry' }, 'third_party'],
    [{ authMethod: 'third_party', apiProvider: 'anthropicAws' }, 'third_party'],
    [{ authMethod: 'third_party', apiProvider: 'anthropicGoogleCloud' }, 'third_party'],
    [{ authMethod: 'third_party', apiProvider: 'mantle' }, 'third_party'],
  ])('credential-source matrix row (E09-E11): %j', (fields, method) => {
    const parsed = status(parseAuthStatusOutput(pretty({ loggedIn: true, ...fields }), 0));
    expect(parsed.authMethod).toBe(method);
    expect(parsed.apiProvider).toBe(fields.apiProvider);
  });

  it('a gateway provider (2.1.334 code, I12) is kept verbatim', () => {
    expect(
      status(
        parseAuthStatusOutput(
          '{"loggedIn":true,"authMethod":"oauth_token","apiProvider":"gateway"}',
          0,
        ),
      ).apiProvider,
    ).toBe('gateway');
  });
});

describe('`auth status` output hygiene (V3)', () => {
  it('Windows screen-reader mode appends ESC[2G after the JSON (#113207)', () => {
    const output = `${pretty({ loggedIn: false, authMethod: 'none' }).trimEnd()}\u001b[2G\r\n`;
    expect(status(parseAuthStatusOutput(output, 1)).loggedIn).toBe(false);
  });

  it('keeps Arabic path segments in logical order and NFC/NFD spellings as reported (LX-3, LX-14)', () => {
    const arabic = '/Users/dev/حساب العمل/إعدادات';
    expect(
      status(parseAuthStatusOutput(pretty({ loggedIn: false, configDirectory: arabic }), 1))
        .configDirectory,
    ).toBe(arabic);
  });

  it('keeps a trailing slash in configDirectory (LX-6)', () => {
    expect(
      status(parseAuthStatusOutput('{"loggedIn":false,"configDirectory":"/tmp/cfg/"}', 1))
        .configDirectory,
    ).toBe('/tmp/cfg/');
  });

  it('--text output is not JSON and is reported as unparseable (the adapter only ever asks for --json)', () => {
    expect(
      parseAuthStatusOutput('Not logged in. Run claude auth login to authenticate.\n', 1).kind,
    ).toBe('unparseable');
    expect(
      parseAuthStatusOutput('Not logged in. Run claude auth login to authenticate.\u001b[54G\n', 1)
        .kind,
    ).toBe('unparseable');
  });

  it('an old CLI that treats `auth status` as a prompt answers with text, never with a status', () => {
    expect(parseAuthStatusOutput('Not logged in · Please run /login\n', 1).kind).toBe(
      'unparseable',
    );
  });
});
