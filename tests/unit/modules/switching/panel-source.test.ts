import { describe, expect, it } from 'vitest';

import { createPlatformAdapter } from '../../../../src/adapters/platforms';
import { AwmError } from '../../../../src/core/errors';
import { createLogger, MemoryLogSink } from '../../../../src/core/logger';
import { ConfigDirKeys, PanelSource, PANEL_MARKER_KEY } from '../../../../src/modules/switching';
import {
  environmentInfo,
  FakeOfficialExtensionPort,
  FakeSettingsPort,
  MemoryMemento,
  MemoryRegistryStore,
} from '../../../support/fakes';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  accountRecord,
  errno,
  PANEL_KEY,
  platformAdapter,
} from './support/switching-harness';

const A_DIR = '/home/tester/.claude-clients/a';
const B_DIR = '/home/tester/.claude-clients/b';

describe('ConfigDirKeys', () => {
  it('uses lexical keys until paths are resolved, then their canonical keys', async () => {
    const platform = platformAdapter('darwin', {
      '/Users/tester/link': '/Users/tester/.claude-clients/A',
    });
    const keys = new ConfigDirKeys(platform, createLogger(new MemoryLogSink()));
    expect(keys.keyOf('/Users/tester/Link/')).toBe('/users/tester/link');
    await keys.resolve(['/Users/tester/link', '/Users/tester/link', 'relative/path']);
    expect(keys.keyOf('/Users/tester/link')).toBe('/users/tester/.claude-clients/a');
    expect(keys.keyOf('relative/path')).toBe(platform.paths.toKey('relative/path', false));
  });

  it('keeps Linux keys case-sensitive', () => {
    const keys = new ConfigDirKeys(platformAdapter('linux'), createLogger(new MemoryLogSink()));
    expect(keys.keyOf('/Home/Tester/A')).toBe('/Home/Tester/A');
  });

  it('replaces the cache on every resolve and falls back to lexical keys on errors', async () => {
    const sink = new MemoryLogSink();
    const platform = createPlatformAdapter({
      platform: 'linux',
      homeDir: '/home/tester',
      env: {},
      realpath: async (path) => {
        if (path === '/denied') throw errno('EACCES');
        if (path === '/a' || path === '/b') return `/real${path}`;
        throw errno('ENOENT');
      },
      stat: async () => {
        throw errno('ENOENT');
      },
    });
    const keys = new ConfigDirKeys(platform, createLogger(sink));
    await keys.resolve(['/a', '/denied']);
    expect(keys.keyOf('/a')).toBe('/real/a');
    expect(keys.keyOf('/denied')).toBe('/denied');
    expect(sink.lines.map((line) => line.line).join('\n')).toContain('could not be resolved');
    await keys.resolve(['/b']);
    expect(keys.keyOf('/a')).toBe('/a');
    expect(keys.keyOf('/b')).toBe('/real/b');
  });
});

describe('PanelSource', () => {
  function source(registry = new MemoryRegistryStore()) {
    const settingsPort = new FakeSettingsPort();
    const profileState = new MemoryMemento();
    const sink = new MemoryLogSink();
    const reader = new PanelSource({
      settingsPort,
      official: new FakeOfficialExtensionPort(),
      environment: environmentInfo(),
      hostEnv: { CLAUDE_CONFIG_DIR: '/inherited/link' },
      platform: platformAdapter('linux', { '/inherited/link': B_DIR, '/setting/link': A_DIR }),
      profileState,
      registry,
      logger: createLogger(sink),
    });
    return { reader, settingsPort, profileState, sink, registry };
  }

  it('names accounts only after reload() and resolves the setting and inherited spellings', async () => {
    const registry = new MemoryRegistryStore({
      accounts: [
        accountRecord(ACCOUNT_A, 'A', { kind: 'custom', path: A_DIR }),
        accountRecord(ACCOUNT_B, 'B', { kind: 'custom', path: B_DIR }),
      ],
    });
    const { reader, settingsPort } = source(registry);
    expect(reader.read()).toEqual({
      source: 'inherited-environment',
      configDir: '/inherited/link',
      appliedByExtension: false,
    });
    settingsPort.set(PANEL_KEY, {
      globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: '/setting/link' }],
    });
    await reader.reload();
    expect(reader.read()).toEqual({
      source: 'profile-setting',
      configDir: '/setting/link',
      accountId: ACCOUNT_A,
      appliedByExtension: false,
    });
    settingsPort.set(PANEL_KEY, { globalValue: undefined });
    expect(reader.read()).toMatchObject({ source: 'inherited-environment', accountId: ACCOUNT_B });
  });

  it('keeps the previous accounts when the registry cannot be read', async () => {
    const registry = new MemoryRegistryStore({
      accounts: [accountRecord(ACCOUNT_B, 'B', { kind: 'custom', path: B_DIR })],
    });
    const { reader, sink } = source(registry);
    await reader.reload();
    registry.read = () => Promise.reject(new AwmError('AWM-CFG-004'));
    await reader.reload();
    expect(reader.read().accountId).toBe(ACCOUNT_B);
    expect(sink.lines.map((line) => line.line).join('\n')).toContain('AWM-CFG-004');
  });

  it('reads the marker from profile state', async () => {
    const { reader, profileState, settingsPort } = source();
    expect(reader.marker()).toBeUndefined();
    await profileState.update(PANEL_MARKER_KEY, {
      applied: [{ name: 'CLAUDE_CONFIG_DIR', value: '/inherited/link' }],
      backupId: '00000000-0000-4000-8000-000000000501',
      at: '2026-12-02T12:00:00.000Z',
    });
    settingsPort.set(PANEL_KEY, {
      globalValue: [{ name: 'CLAUDE_CONFIG_DIR', value: '/inherited/link' }],
    });
    expect(reader.marker()?.backupId).toBe('00000000-0000-4000-8000-000000000501');
    expect(reader.read().appliedByExtension).toBe(true);
    expect(reader.settingValue()).toEqual([
      { name: 'CLAUDE_CONFIG_DIR', value: '/inherited/link' },
    ]);
  });
});
