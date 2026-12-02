/**
 * Environment isolation of every Claude process the extension starts (ACCOUNT_ISOLATION R1-R5):
 *  - nested-session markers never reach a child, in any spelling (Windows names are case-insensitive);
 *  - OAuth refresh variables never reach a sign-in (they would sign in without the browser);
 *  - the default account never receives CLAUDE_CONFIG_DIR (not '' and not ~/.claude either);
 *  - CLAUDE_SECURESTORAGE_CONFIG_DIR is never set; host values never leak into overlays or findings.
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildAccountEnvironment,
  LOGIN_ONLY_REMOVALS,
  NESTED_SESSION_MARKERS,
  toProcessEnv,
  type EnvironmentPurpose,
} from '../../../src/adapters/claude/cli/environment';
import { DefaultLaunchSpecBuilder } from '../../../src/adapters/claude/cli/launch-specs';
import { createPlatformAdapter, type PlatformId } from '../../../src/adapters/platforms';
import type { ConfigDirRef } from '../../../src/domain/account';
import { NodeProcessRunner } from '../../../src/infrastructure/process';
import { buildChildEnv } from '../../../src/infrastructure/process/node-process-runner';
import { fixtureLauncher, readInvocations, testHostEnv } from '../../fixtures/fake-claude/harness';
import { createTempDir, type TempDir } from '../../support/fakes';

const PURPOSES: readonly EnvironmentPurpose[] = ['status', 'login', 'interactive'];
const PLATFORMS: readonly PlatformId[] = ['darwin', 'linux', 'win32'];
const CUSTOM = (platform: PlatformId): ConfigDirRef => ({
  kind: 'custom',
  path: platform === 'win32' ? 'C:\\Users\\dev\\.claude-clients\\a' : '/home/dev/.claude-clients/a',
});

/** Variables that must never survive into a child, with secret-like values. */
const HOSTILE_HOST: Record<string, string> = {
  ...Object.fromEntries(NESTED_SESSION_MARKERS.map((name) => [name, `marker-value-${name}`])),
  CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'refresh-token-value-not-real',
  CLAUDE_CODE_OAUTH_SCOPES: 'user:inference user:profile',
  CLAUDE_SECURESTORAGE_CONFIG_DIR: '/shared/credential-slot',
  CLAUDE_CONFIG_DIR: '/inherited/real-account',
};

function childEnv(
  platform: PlatformId,
  host: Record<string, string>,
  overlay: Readonly<Record<string, string | null>>,
) {
  return buildChildEnv(host, toProcessEnv(overlay), 'inherit', platform);
}

function keysFolded(env: Record<string, string>): Set<string> {
  return new Set(Object.keys(env).map((key) => key.toUpperCase()));
}

describe('nested-session markers and secure-storage redirects', () => {
  for (const platform of PLATFORMS) {
    it.each(PURPOSES)(`${platform}: never reach a %s child`, (purpose) => {
      const { overlay } = buildAccountEnvironment(CUSTOM(platform), HOSTILE_HOST, {
        purpose,
        platform,
      });
      const env = childEnv(platform, HOSTILE_HOST, overlay);
      for (const name of [...NESTED_SESSION_MARKERS, 'CLAUDE_SECURESTORAGE_CONFIG_DIR']) {
        expect(Object.hasOwn(env, name)).toBe(false);
      }
    });
  }

  it('Windows: every spelling of a marker is removed (names are case-insensitive)', () => {
    const host = {
      ClaudeCode: '1',
      claude_code_session_id: 'parent',
      Claude_Code_SSE_Port: '1234',
      Claude_SecureStorage_Config_Dir: 'x',
    };
    const { overlay } = buildAccountEnvironment(CUSTOM('win32'), host, {
      purpose: 'interactive',
      platform: 'win32',
    });
    const folded = keysFolded(childEnv('win32', host, overlay));
    for (const name of [
      'CLAUDECODE',
      'CLAUDE_CODE_SESSION_ID',
      'CLAUDE_CODE_SSE_PORT',
      'CLAUDE_SECURESTORAGE_CONFIG_DIR',
    ]) {
      expect(folded.has(name)).toBe(false);
    }
  });

  it('CLAUDE_SECURESTORAGE_CONFIG_DIR is never given a value, whatever the inputs', () => {
    for (const platform of PLATFORMS) {
      for (const purpose of PURPOSES) {
        for (const account of [{ kind: 'default' } as const, CUSTOM(platform)]) {
          const { overlay } = buildAccountEnvironment(account, HOSTILE_HOST, {
            purpose,
            platform,
            skipIdeAutoInstall: true,
          });
          expect(typeof overlay.CLAUDE_SECURESTORAGE_CONFIG_DIR).not.toBe('string');
        }
      }
    }
  });
});

describe('OAuth refresh variables', () => {
  it('never reach a sign-in, on any platform', () => {
    for (const platform of PLATFORMS) {
      const { overlay } = buildAccountEnvironment(CUSTOM(platform), HOSTILE_HOST, {
        purpose: 'login',
        platform,
      });
      const folded = keysFolded(childEnv(platform, HOSTILE_HOST, overlay));
      for (const name of LOGIN_ONLY_REMOVALS) expect(folded.has(name)).toBe(false);
    }
  });

  it('are removed from login terminals built by the launch-spec builder', () => {
    const builder = new DefaultLaunchSpecBuilder({
      hostEnv: HOSTILE_HOST,
      platform: createPlatformAdapter({ platform: 'linux', homeDir: '/home/dev', env: {} }),
      settings: () => ({ skipIdeAutoInstall: false }),
      configDirPath: (account) => (account.kind === 'default' ? '/home/dev/.claude' : account.path),
    });
    for (const method of ['claudeai', 'console', 'sso'] as const) {
      const spec = builder.login(
        '/usr/local/bin/claude',
        CUSTOM('linux'),
        'A',
        method,
        '/home/dev/work',
      );
      expect(spec.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN).toBeNull();
      expect(spec.env.CLAUDE_CODE_OAUTH_SCOPES).toBeNull();
    }
  });
});

describe('the default account never receives CLAUDE_CONFIG_DIR', () => {
  for (const platform of PLATFORMS) {
    it.each(PURPOSES)(`${platform}: %s`, (purpose) => {
      const spellings: Record<string, string> =
        platform === 'win32'
          ? { CLAUDE_CONFIG_DIR: 'C:\\x', claude_config_dir: 'C:\\y' }
          : { CLAUDE_CONFIG_DIR: '/x' };
      const host = { ...HOSTILE_HOST, ...spellings };
      const { overlay } = buildAccountEnvironment({ kind: 'default' }, host, { purpose, platform });
      expect(overlay.CLAUDE_CONFIG_DIR).toBeNull();
      expect(keysFolded(childEnv(platform, host, overlay)).has('CLAUDE_CONFIG_DIR')).toBe(false);
    });
  }

  describe('real process', () => {
    let tmp: TempDir;
    beforeEach(async () => {
      tmp = await createTempDir('awm-claude-env-security-');
    });
    afterEach(async () => {
      await tmp.cleanup();
    });

    it('a default-account child sees neither the inherited value nor the markers', async () => {
      const home = join(tmp.path, 'home');
      const cwd = join(tmp.path, 'cwd');
      await mkdir(home, { recursive: true });
      await mkdir(cwd, { recursive: true });
      const host = testHostEnv(home, {
        ...HOSTILE_HOST,
        CLAUDE_CONFIG_DIR: join(tmp.path, 'inherited'),
      });
      const platform: PlatformId =
        process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
      const { overlay } = buildAccountEnvironment({ kind: 'default' }, host, {
        purpose: 'login',
        platform,
      });
      const result = await new NodeProcessRunner({ baseEnv: host }).run({
        executable: await fixtureLauncher(),
        args: ['--version'],
        env: toProcessEnv(overlay),
        cwd,
        timeoutMs: 15_000,
      });
      expect(result.exitCode).toBe(0);
      const [invocation] = await readInvocations(join(home, '.claude'));
      expect(invocation?.configDir).toBeNull();
      expect(invocation?.claudeEnv).toEqual([]);
    });
  });
});

describe('host values never leak', () => {
  it('overlays only ever contain the account path, the probe folder or "1"', () => {
    for (const platform of PLATFORMS) {
      const account = CUSTOM(platform);
      const allowed = new Set([account.kind === 'custom' ? account.path : '', '1']);
      for (const purpose of PURPOSES) {
        const { overlay } = buildAccountEnvironment(account, HOSTILE_HOST, {
          purpose,
          platform,
          skipIdeAutoInstall: true,
        });
        for (const value of Object.values(overlay)) {
          if (value !== null) expect(allowed.has(value)).toBe(true);
        }
      }
    }
  });

  it('findings carry variable names only', () => {
    const host = {
      ANTHROPIC_API_KEY: 'sk-ant-api03-SECRETSECRETSECRET',
      ANTHROPIC_AUTH_TOKEN: 'bearer-secret',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret',
      ANTHROPIC_PROFILE: 'profile-secret',
      ANTHROPIC_FEDERATION_RULE_ID: 'rule-secret',
      CLAUDE_CODE_USE_BEDROCK: 'bedrock-secret',
      ...HOSTILE_HOST,
    };
    for (const platform of PLATFORMS) {
      const { findings } = buildAccountEnvironment({ kind: 'default' }, host, {
        purpose: 'status',
        platform,
      });
      const serialized = JSON.stringify(findings);
      for (const value of Object.values(host)) expect(serialized).not.toContain(value);
      for (const finding of findings)
        expect(Object.keys(finding).sort()).toEqual(['kind', 'variable']);
    }
  });

  it('never mutates the host environment', () => {
    const host = Object.freeze({ ...HOSTILE_HOST });
    const before = JSON.stringify(host);
    for (const purpose of PURPOSES)
      buildAccountEnvironment(CUSTOM('linux'), host, { purpose, platform: 'linux' });
    expect(JSON.stringify(host)).toBe(before);
  });
});
