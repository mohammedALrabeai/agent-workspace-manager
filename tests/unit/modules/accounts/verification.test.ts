import { describe, expect, it } from 'vitest';

import type { AuthStatus, AuthStatusResult } from '../../../../src/adapters/claude/types';
import { isAwmError } from '../../../../src/core/errors';
import type { VerificationOutcome, VerificationRecord } from '../../../../src/domain/account';
import {
  ACCOUNT_AUTH_MACHINE,
  transition,
  type AccountAuthState,
  type TransitionResult,
} from '../../../../src/domain/state-machines';
import {
  authEventsForOutcome,
  cleanText,
  confirmableIdentity,
  failedVerification,
  formatCliVersion,
  identitiesEqual,
  identityMismatchCode,
  newerVerification,
  outcomeOnly,
  sameConfigDirectoryString,
  sanitizeIdentity,
  verificationFromAuthStatus,
  withoutIdentity,
  type AuthStatusContext,
} from '../../../../src/modules/accounts/verification';
import { ALL_CAPABILITIES, claudeVersion } from '../../../support/fakes';

const AT = new Date('2026-12-02T12:00:00.000Z');
const FOLDER = '/home/tester/.claude-clients/work';

function context(overrides: Partial<AuthStatusContext> = {}): AuthStatusContext {
  return {
    at: AT,
    cliVersion: '2.1.334',
    capabilities: ALL_CAPABILITIES,
    expectedConfigDirectory: FOLDER,
    platform: 'linux',
    ...overrides,
  };
}

function ok(status: Partial<AuthStatus>, exitCode = 0): AuthStatusResult {
  return {
    kind: 'ok',
    exitCode,
    status: {
      loggedIn: true,
      authMethod: 'claude.ai',
      authMethodRaw: 'claude.ai',
      apiProvider: 'firstParty',
      identity: { email: 'Jane@Example.com', orgId: 'org-1', orgName: 'Example Org' },
      configDirectory: FOLDER,
      ...status,
    },
  };
}

function interpret(
  result: AuthStatusResult,
  overrides: Partial<AuthStatusContext> = {},
): VerificationRecord {
  return verificationFromAuthStatus(result, context(overrides));
}

describe('verificationFromAuthStatus', () => {
  it('maps a timeout (process left running) to AWM-PROC-002 and unparseable output to AWM-AUTH-005', () => {
    expect(interpret({ kind: 'timeout' })).toEqual({
      at: AT.toISOString(),
      outcome: 'error',
      errorCode: 'AWM-PROC-002',
      cliVersion: '2.1.334',
    });
    expect(interpret({ kind: 'unparseable', exitCode: 1 })).toMatchObject({
      outcome: 'error',
      errorCode: 'AWM-AUTH-005',
    });
  });

  it('records a claude.ai login in the expected folder as authenticated, with clean facts', () => {
    const record = interpret(ok({ subscriptionType: ' max ' }));
    expect(record).toEqual({
      at: AT.toISOString(),
      outcome: 'authenticated',
      identity: { email: 'Jane@Example.com', orgId: 'org-1', orgName: 'Example Org' },
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      subscriptionType: 'max',
      cliVersion: '2.1.334',
    });
  });

  it('treats a signed-out folder as unauthenticated (AWM-AUTH-001) without identity', () => {
    const record = interpret(
      ok({ loggedIn: false, authMethod: 'none', authMethodRaw: 'none', identity: {} }, 1),
    );
    expect(record).toMatchObject({
      outcome: 'unauthenticated',
      errorCode: 'AWM-AUTH-001',
      authMethod: 'none',
    });
    expect(record.identity).toBeUndefined();
  });

  it('reports a redirected config folder (settings env.CLAUDE_CONFIG_DIR) as mismatch AWM-CFG-003, even when signed out', () => {
    expect(interpret(ok({ configDirectory: '/elsewhere' }))).toMatchObject({
      outcome: 'mismatch',
      errorCode: 'AWM-CFG-003',
    });
    expect(interpret(ok({ loggedIn: false, configDirectory: '/elsewhere' }, 1))).toMatchObject({
      outcome: 'mismatch',
      errorCode: 'AWM-CFG-003',
    });
  });

  it('compares the config folder as an exact string after NFC (a trailing slash is another login)', () => {
    expect(interpret(ok({ configDirectory: `${FOLDER}/` })).outcome).toBe('mismatch');
    const arabic = '/home/tester/\u0645\u0634\u0631\u0648\u0639-\u0623\u062d\u0645\u062f';
    expect(
      interpret(ok({ configDirectory: arabic.normalize('NFD') }), {
        expectedConfigDirectory: arabic,
      }).outcome,
    ).toBe('authenticated');
  });

  it('skips the folder check when the CLI cannot report it (older than 2.1.268) or omits it', () => {
    const capabilities = { ...ALL_CAPABILITIES, configDirectoryField: false };
    expect(interpret(ok({ configDirectory: '/elsewhere' }), { capabilities }).outcome).toBe(
      'authenticated',
    );
    expect(interpret(ok({ configDirectory: undefined })).outcome).toBe('authenticated');
  });

  it('accepts an API key stored by a Console /login, but not keys or tokens from the environment', () => {
    const consoleKey = ok({
      authMethod: 'api_key',
      authMethodRaw: 'api_key',
      apiKeySource: '/login managed key',
      identity: {},
    });
    expect(interpret(consoleKey).outcome).toBe('authenticated');
    for (const status of [
      { authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' },
      { authMethod: 'api_key', apiKeySource: undefined },
      { authMethod: 'oauth_token' },
      { authMethod: 'api_key_helper', apiKeySource: 'apiKeyHelper' },
    ] as const) {
      expect(interpret(ok({ ...status, identity: {} }))).toMatchObject({
        outcome: 'env-override',
        errorCode: 'AWM-AUTH-007',
      });
    }
  });

  it('marks cloud providers and unknown methods as unsupported, and a method-less login as inconsistent', () => {
    expect(
      interpret(ok({ authMethod: 'third_party', apiProvider: 'bedrock', identity: {} })),
    ).toMatchObject({
      outcome: 'unsupported-auth',
      errorCode: 'AWM-AUTH-006',
      apiProvider: 'bedrock',
    });
    expect(interpret(ok({ authMethod: 'unknown', authMethodRaw: 'future' })).outcome).toBe(
      'unsupported-auth',
    );
    expect(interpret(ok({ authMethod: 'none' }))).toMatchObject({
      outcome: 'error',
      errorCode: 'AWM-AUTH-005',
    });
  });

  it('treats "logged in" with a non-zero exit code as unexpected output', () => {
    expect(interpret(ok({}, 1))).toMatchObject({ outcome: 'error', errorCode: 'AWM-AUTH-005' });
  });

  it('detects identity mismatches against the confirmed identity', () => {
    const sameEmail = { email: ' jane@example.COM ', orgId: 'org-1' };
    expect(interpret(ok({}), { expectedIdentity: sameEmail }).outcome).toBe('authenticated');
    expect(interpret(ok({}), { expectedIdentity: { email: 'john@example.com' } })).toMatchObject({
      outcome: 'mismatch',
      errorCode: 'AWM-AUTH-002',
    });
    expect(
      interpret(ok({}), { expectedIdentity: { email: 'jane@example.com', orgId: 'org-2' } }),
    ).toMatchObject({
      outcome: 'mismatch',
      errorCode: 'AWM-AUTH-008',
    });
    expect(
      interpret(ok({ identity: {} }), { expectedIdentity: { email: 'jane@example.com' } }),
    ).toMatchObject({
      outcome: 'mismatch',
      errorCode: 'AWM-AUTH-002',
    });
    expect(interpret(ok({}), { expectedIdentity: { orgId: 'org-1' } }).outcome).toBe(
      'authenticated',
    );
  });

  it('reports a stored login that already ended as expired (AWM-AUTH-009)', () => {
    expect(interpret(ok({ loginExpiresAt: '2026-12-01T00:00:00.000Z' }))).toMatchObject({
      outcome: 'expired',
      errorCode: 'AWM-AUTH-009',
    });
    expect(interpret(ok({ loginExpiresAt: '2027-01-01T00:00:00.000Z' })).outcome).toBe(
      'authenticated',
    );
    expect(interpret(ok({ loginExpiresAt: AT.toISOString() })).outcome).toBe('authenticated');
    expect(interpret(ok({ loginExpiresAt: 'not a date' })).outcome).toBe('authenticated');
  });

  it('drops identity and provider values with control or bidi characters', () => {
    const record = interpret(
      ok({
        identity: { email: 'a@b.co', orgName: 'Evil\u202Egro', orgId: 'x'.repeat(400) },
        apiProvider: 'first\nParty',
      }),
    );
    expect(record.identity).toEqual({ email: 'a@b.co' });
    expect(record.apiProvider).toBeUndefined();
  });
});

describe('identity helpers', () => {
  it('sanitizes identities and rejects baselines without an e-mail or organization id', () => {
    expect(sanitizeIdentity(undefined)).toBeUndefined();
    expect(sanitizeIdentity(null)).toBeUndefined();
    expect(sanitizeIdentity({ email: '   ' })).toBeUndefined();
    expect(confirmableIdentity({ email: ' jane@example.com ' })).toEqual({
      email: 'jane@example.com',
    });
    expect(confirmableIdentity({ orgId: 'org-1', orgName: 'Org' })).toEqual({
      orgId: 'org-1',
      orgName: 'Org',
    });
    for (const identity of [{}, { orgName: 'Only a name' }, { email: '\u202Ejane@example.com' }]) {
      let error: unknown;
      try {
        confirmableIdentity(identity);
      } catch (caught) {
        error = caught;
      }
      expect(isAwmError(error) && error.code).toBe('AWM-VAL-001');
    }
  });

  it('cleans free text', () => {
    expect(cleanText(42)).toBeUndefined();
    expect(cleanText('  caf\u0065\u0301 ')).toBe('caf\u00e9');
    expect(cleanText('tab\there')).toBeUndefined();
  });

  it('compares identities field by field', () => {
    expect(identitiesEqual(undefined, undefined)).toBe(true);
    expect(identitiesEqual({ email: 'a@b.co' }, { email: 'a@b.co' })).toBe(true);
    expect(identitiesEqual({ email: 'a@b.co' }, { email: 'a@b.co', orgName: 'X' })).toBe(false);
  });

  it('classifies mismatches only against a baseline', () => {
    expect(identityMismatchCode(undefined, { email: 'a@b.co' })).toBeUndefined();
    expect(identityMismatchCode({ email: 'a@b.co' }, undefined)).toBe('AWM-AUTH-002');
  });
});

describe('record helpers', () => {
  const full: VerificationRecord = {
    at: '2026-12-02T12:00:00.000Z',
    outcome: 'authenticated',
    identity: { email: 'a@b.co' },
  };

  it('strips identity values for persistence without consent', () => {
    expect(withoutIdentity(full)).toEqual({ at: full.at, outcome: 'authenticated' });
    const plain = outcomeOnly(full.at, 'missing-directory', 'AWM-CFG-001');
    expect(withoutIdentity(plain)).toBe(plain);
  });

  it('builds outcome-only and failed records without undefined fields', () => {
    expect(outcomeOnly(full.at, 'missing-directory', 'AWM-CFG-001', '2.1.334')).toEqual({
      at: full.at,
      outcome: 'missing-directory',
      errorCode: 'AWM-CFG-001',
      cliVersion: '2.1.334',
    });
    expect(Object.keys(failedVerification(full.at, 'AWM-CMP-001'))).toEqual([
      'at',
      'outcome',
      'errorCode',
    ]);
  });

  it('picks the newer record and keeps the preferred one on ties', () => {
    const later: VerificationRecord = {
      at: '2026-12-02T13:00:00.000Z',
      outcome: 'unauthenticated',
    };
    const tie: VerificationRecord = { at: full.at, outcome: 'error' };
    expect(newerVerification(undefined, later)).toBe(later);
    expect(newerVerification(full, undefined)).toBe(full);
    expect(newerVerification(full, later)).toBe(later);
    expect(newerVerification(later, full)).toBe(later);
    expect(newerVerification(full, tie)).toBe(full);
  });

  it('formats CLI versions and compares config-dir strings per platform', () => {
    expect(formatCliVersion(claudeVersion('2.1.317'))).toBe('2.1.317');
    expect(sameConfigDirectoryString('c:\\Users\\T\\acct', 'C:\\Users\\T\\acct', 'win32')).toBe(
      true,
    );
    expect(sameConfigDirectoryString('C:\\Users\\T\\Acct', 'C:\\Users\\T\\acct', 'win32')).toBe(
      false,
    );
    expect(sameConfigDirectoryString('/Users/T/Acct', '/Users/T/acct', 'darwin')).toBe(false);
  });
});

describe('authEventsForOutcome', () => {
  const expected: Record<VerificationOutcome, AccountAuthState> = {
    authenticated: 'connected',
    unauthenticated: 'disconnected',
    expired: 'expired',
    mismatch: 'mismatch',
    'unsupported-auth': 'error',
    'env-override': 'error',
    'missing-directory': 'error',
    error: 'error',
  };

  it.each(Object.entries(expected))(
    'moves a verifying account to the right state for %s',
    (outcome, state) => {
      let current: AccountAuthState = 'verifying';
      for (const event of authEventsForOutcome(outcome as VerificationOutcome)) {
        const result: TransitionResult<AccountAuthState> = transition(
          ACCOUNT_AUTH_MACHINE,
          current,
          event,
        );
        expect(result.ok).toBe(true);
        if (result.ok) current = result.to;
      }
      expect(current).toBe(state);
    },
  );
});
