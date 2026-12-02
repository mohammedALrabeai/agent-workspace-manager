import { describe, expect, it } from 'vitest';
import {
  buildAccountEnvironment,
  CONFIG_DIR_VARIABLE,
  configDirProblem,
  detectEnvironmentFindings,
  LOGIN_ONLY_REMOVALS,
  NESTED_SESSION_MARKERS,
  SECURE_STORAGE_VARIABLE,
  SKIP_IDE_AUTO_INSTALL_VARIABLE,
  toProcessEnv,
  type EnvironmentPurpose,
} from '../../../../../src/adapters/claude/cli/environment';
import type { ConfigDirRef } from '../../../../../src/domain/account';
import { thrownAwmError } from './support';

const DEFAULT: ConfigDirRef = { kind: 'default' };
const CUSTOM: ConfigDirRef = { kind: 'custom', path: '/Users/dev/.claude-clients/client-a' };
const PURPOSES: readonly EnvironmentPurpose[] = ['status', 'login', 'interactive'];

describe('buildAccountEnvironment: CLAUDE_CONFIG_DIR', () => {
  it.each(PURPOSES)('passes the exact custom string verbatim (%s)', (purpose) => {
    const spelled = { kind: 'custom', path: '/Users/dev/My Accounts/caf\u0065\u0301/' } as const;
    const { overlay } = buildAccountEnvironment(spelled, {}, { purpose, platform: 'darwin' });
    // NFD and the trailing slash are kept: re-spelling the value would select another sign-in (ADR-0009).
    expect(overlay[CONFIG_DIR_VARIABLE]).toBe('/Users/dev/My Accounts/caf\u0065\u0301/');
  });

  it.each(PURPOSES)(
    'removes the variable for the default account, never "" nor ~/.claude (%s)',
    (purpose) => {
      const { overlay } = buildAccountEnvironment(
        DEFAULT,
        { CLAUDE_CONFIG_DIR: '/inherited' },
        { purpose, platform: 'linux' },
      );
      expect(Object.hasOwn(overlay, CONFIG_DIR_VARIABLE)).toBe(true);
      expect(overlay[CONFIG_DIR_VARIABLE]).toBeNull();
    },
  );

  it('uses the probe folder for probes, whatever account is passed', () => {
    const probe = buildAccountEnvironment(
      CUSTOM,
      {},
      { purpose: 'probe', probeDir: '/data/awm/probe', platform: 'linux' },
    );
    expect(probe.overlay[CONFIG_DIR_VARIABLE]).toBe('/data/awm/probe');
    const probeDefault = buildAccountEnvironment(
      DEFAULT,
      {},
      {
        purpose: 'probe',
        probeDir: 'C:\\Users\\dev\\.agent-workspace-manager\\probe',
        platform: 'win32',
      },
    );
    expect(probeDefault.overlay[CONFIG_DIR_VARIABLE]).toBe(
      'C:\\Users\\dev\\.agent-workspace-manager\\probe',
    );
  });

  it.each([
    [undefined, 'missing'],
    ['', 'empty'],
    ['relative/probe', 'relative'],
    ['~/probe', 'tilde'],
    ['/probe\0x', 'nul-byte'],
  ])('refuses an unusable probe folder %j with AWM-VAL-001 (%s)', (probeDir, reason) => {
    const error = thrownAwmError(() =>
      buildAccountEnvironment(DEFAULT, {}, { purpose: 'probe', probeDir, platform: 'linux' }),
    );
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'probeDir', reason });
  });

  it.each([
    ['', 'empty'],
    ['~/.claude-work', 'tilde'],
    ['~', 'tilde'],
    ['accounts/a', 'relative'],
    ['./a', 'relative'],
    ['/a\0b', 'nul-byte'],
  ])('refuses the custom value %j with AWM-CFG-002 (%s)', (path, reason) => {
    const error = thrownAwmError(() =>
      buildAccountEnvironment(
        { kind: 'custom', path },
        {},
        { purpose: 'interactive', platform: 'linux' },
      ),
    );
    expect(error.code).toBe('AWM-CFG-002');
    expect(error.details).toEqual({ reason });
  });

  it('applies Windows path rules: drive-relative and rooted-without-drive values are refused', () => {
    for (const path of ['C:accounts\\a', '\\accounts\\a', 'accounts\\a']) {
      const error = thrownAwmError(() =>
        buildAccountEnvironment(
          { kind: 'custom', path },
          {},
          { purpose: 'status', platform: 'win32' },
        ),
      );
      expect(error.code).toBe('AWM-CFG-002');
    }
    const unc = buildAccountEnvironment(
      { kind: 'custom', path: '\\\\server\\share\\a' },
      {},
      { purpose: 'status', platform: 'win32' },
    );
    expect(unc.overlay[CONFIG_DIR_VARIABLE]).toBe('\\\\server\\share\\a');
  });
});

describe('buildAccountEnvironment: removed and added variables', () => {
  it.each([...PURPOSES, 'probe' as const])(
    'always removes every nested-session marker (%s)',
    (purpose) => {
      const { overlay } = buildAccountEnvironment(
        DEFAULT,
        {},
        { purpose, probeDir: '/probe', platform: 'darwin' },
      );
      for (const name of NESTED_SESSION_MARKERS) expect(overlay[name]).toBeNull();
      expect(NESTED_SESSION_MARKERS).toEqual([
        'CLAUDECODE',
        'CLAUDE_CODE_ENTRYPOINT',
        'CLAUDE_CODE_SESSION_ID',
        'CLAUDE_CODE_CHILD_SESSION',
        'CLAUDE_CODE_SSE_PORT',
        'CLAUDE_CODE_EXECPATH',
        'CLAUDE_CODE_MESSAGING_SOCKET',
        'CLAUDE_CODE_MESSAGING_TOKEN',
        'CLAUDE_CODE_SESSION_ATTENDED',
        'CLAUDE_CODE_CHILD_NOTES_DIR',
        'CLAUDE_PID',
        'CLAUDE_AGENT_SDK_VERSION',
      ]);
    },
  );

  it('removes the OAuth refresh variables for login only', () => {
    const login = buildAccountEnvironment(
      CUSTOM,
      {},
      { purpose: 'login', platform: 'darwin' },
    ).overlay;
    expect(LOGIN_ONLY_REMOVALS).toEqual([
      'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
      'CLAUDE_CODE_OAUTH_SCOPES',
    ]);
    for (const name of LOGIN_ONLY_REMOVALS) expect(login[name]).toBeNull();
    for (const purpose of ['status', 'interactive'] as const) {
      const overlay = buildAccountEnvironment(CUSTOM, {}, { purpose, platform: 'darwin' }).overlay;
      for (const name of LOGIN_ONLY_REMOVALS) expect(Object.hasOwn(overlay, name)).toBe(false);
    }
  });

  it('never sets CLAUDE_SECURESTORAGE_CONFIG_DIR: it is removed, not forwarded', () => {
    const host = { CLAUDE_SECURESTORAGE_CONFIG_DIR: '/shared-slot' };
    for (const purpose of PURPOSES) {
      const { overlay } = buildAccountEnvironment(CUSTOM, host, { purpose, platform: 'darwin' });
      expect(overlay[SECURE_STORAGE_VARIABLE]).toBeNull();
    }
  });

  it('adds CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1 only when requested', () => {
    const on = buildAccountEnvironment(
      CUSTOM,
      {},
      { purpose: 'interactive', platform: 'linux', skipIdeAutoInstall: true },
    );
    const off = buildAccountEnvironment(
      CUSTOM,
      {},
      { purpose: 'interactive', platform: 'linux', skipIdeAutoInstall: false },
    );
    expect(on.overlay[SKIP_IDE_AUTO_INSTALL_VARIABLE]).toBe('1');
    expect(Object.hasOwn(off.overlay, SKIP_IDE_AUTO_INSTALL_VARIABLE)).toBe(false);
  });

  it('contains only removals, CLAUDE_CONFIG_DIR and the skip flag (nothing copied from the host)', () => {
    const host = { ANTHROPIC_API_KEY: 'sk-ant-secret-value', PATH: '/bin', CLAUDECODE: '1' };
    const { overlay } = buildAccountEnvironment(CUSTOM, host, {
      purpose: 'login',
      platform: 'linux',
      skipIdeAutoInstall: true,
    });
    const strings = Object.entries(overlay).filter(([, value]) => value !== null);
    expect(strings).toEqual([
      [CONFIG_DIR_VARIABLE, CUSTOM.kind === 'custom' ? CUSTOM.path : ''],
      [SKIP_IDE_AUTO_INSTALL_VARIABLE, '1'],
    ]);
    expect(JSON.stringify(overlay)).not.toContain('sk-ant-secret-value');
    expect(Object.isFrozen(overlay)).toBe(true);
  });
});

describe('detectEnvironmentFindings', () => {
  it('reports names (never values) in a stable order', () => {
    const host = {
      CLAUDECODE: '1',
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
      CLAUDE_CODE_PROJECT_DIR_NAME: 'pinned',
      CLAUDE_CONFIG_DIR: '/Users/dev/.claude-work',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_MANTLE: '1',
      ANTHROPIC_PROFILE: 'work',
      ANTHROPIC_API_KEY: 'sk-ant-api03-not-a-real-key',
      CLAUDE_CODE_SSE_PORT: '12345',
      UNRELATED: 'x',
    };
    const findings = detectEnvironmentFindings(host, 'darwin');
    expect(findings).toEqual([
      { variable: 'ANTHROPIC_API_KEY', kind: 'credential-override' },
      { variable: 'ANTHROPIC_PROFILE', kind: 'credential-override' },
      { variable: 'CLAUDE_CODE_USE_BEDROCK', kind: 'provider-override' },
      { variable: 'CLAUDE_CODE_USE_MANTLE', kind: 'provider-override' },
      { variable: 'CLAUDE_SECURESTORAGE_CONFIG_DIR', kind: 'secure-storage-redirect' },
      { variable: 'CLAUDE_CONFIG_DIR', kind: 'inherited-config-dir' },
      { variable: 'CLAUDE_CODE_PROJECT_DIR_NAME', kind: 'project-dir-override' },
      { variable: 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', kind: 'env-scrub' },
      { variable: 'CLAUDECODE', kind: 'nested-session-marker' },
      { variable: 'CLAUDE_CODE_SSE_PORT', kind: 'nested-session-marker' },
    ]);
    const serialized = JSON.stringify(findings);
    for (const value of [
      'sk-ant-api03-not-a-real-key',
      '/Users/dev/.claude-work',
      'pinned',
      'work',
      '12345',
    ]) {
      expect(serialized).not.toContain(value);
    }
  });

  it.each([
    ['', 'invalid-config-dir'],
    ['relative/dir', 'invalid-config-dir'],
    ['~/.claude-work', 'invalid-config-dir'],
    ['~', 'invalid-config-dir'],
    ['/abs/dir', 'inherited-config-dir'],
  ])('classifies an inherited CLAUDE_CONFIG_DIR=%j as %s', (value, kind) => {
    expect(detectEnvironmentFindings({ CLAUDE_CONFIG_DIR: value }, 'linux')).toEqual([
      { variable: 'CLAUDE_CONFIG_DIR', kind },
    ]);
  });

  it('covers every credential and provider variable', () => {
    const credentials = [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_PROFILE',
      'ANTHROPIC_FEDERATION_RULE_ID',
    ];
    const providers = [
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDE_CODE_USE_FOUNDRY',
      'CLAUDE_CODE_USE_ANTHROPIC_AWS',
      'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
      'CLAUDE_CODE_USE_MANTLE',
    ];
    const host = Object.fromEntries([...credentials, ...providers].map((name) => [name, 'x']));
    const findings = detectEnvironmentFindings(host, 'linux');
    expect(findings.filter((f) => f.kind === 'credential-override').map((f) => f.variable)).toEqual(
      credentials,
    );
    expect(findings.filter((f) => f.kind === 'provider-override').map((f) => f.variable)).toEqual(
      providers,
    );
  });

  it('treats variable names case-insensitively on Windows only', () => {
    const host = { anthropic_api_key: 'x', Claude_Config_Dir: 'C:\\accounts\\a', ClaudeCode: '1' };
    expect(detectEnvironmentFindings(host, 'win32')).toEqual([
      { variable: 'ANTHROPIC_API_KEY', kind: 'credential-override' },
      { variable: 'CLAUDE_CONFIG_DIR', kind: 'inherited-config-dir' },
      { variable: 'CLAUDECODE', kind: 'nested-session-marker' },
    ]);
    expect(detectEnvironmentFindings(host, 'linux')).toEqual([]);
    expect(detectEnvironmentFindings(host, 'darwin')).toEqual([]);
  });

  it('uses the first defined spelling on Windows and ignores undefined or non-string values', () => {
    const host: Record<string, string | undefined> = {
      claude_config_dir: undefined,
      CLAUDE_CONFIG_DIR: 'relative',
    };
    expect(detectEnvironmentFindings(host, 'win32')).toEqual([
      { variable: 'CLAUDE_CONFIG_DIR', kind: 'invalid-config-dir' },
    ]);
    expect(detectEnvironmentFindings({ ANTHROPIC_API_KEY: undefined }, 'linux')).toEqual([]);
    const odd = { ANTHROPIC_API_KEY: 42 } as unknown as Record<string, string>;
    expect(detectEnvironmentFindings(odd, 'linux')).toEqual([]);
    expect(detectEnvironmentFindings(odd, 'win32')).toEqual([]);
  });

  it('ignores inherited prototype properties', () => {
    const host = Object.create({ ANTHROPIC_API_KEY: 'from-prototype' }) as Record<string, string>;
    expect(detectEnvironmentFindings(host, 'linux')).toEqual([]);
  });

  it('is part of buildAccountEnvironment and does not depend on the purpose', () => {
    const host = { CLAUDECODE: '1' };
    for (const purpose of PURPOSES) {
      expect(
        buildAccountEnvironment(CUSTOM, host, { purpose, platform: 'linux' }).findings,
      ).toEqual([{ variable: 'CLAUDECODE', kind: 'nested-session-marker' }]);
    }
  });
});

describe('configDirProblem / toProcessEnv', () => {
  it('classifies values', () => {
    expect(configDirProblem(undefined, 'linux')).toBe('empty');
    expect(configDirProblem(42, 'linux')).toBe('empty');
    expect(configDirProblem('/ok', 'linux')).toBeUndefined();
    expect(configDirProblem('C:\\ok', 'win32')).toBeUndefined();
    expect(configDirProblem('/ok', 'win32')).toBe('relative');
  });

  it('maps null (remove) to undefined for ProcessSpec overlays', () => {
    expect(toProcessEnv({ A: 'x', B: null })).toEqual({ A: 'x', B: undefined });
    expect(Object.hasOwn(toProcessEnv({ B: null }), 'B')).toBe(true);
  });
});
