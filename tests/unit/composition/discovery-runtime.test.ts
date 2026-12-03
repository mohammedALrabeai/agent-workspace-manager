import { describe, expect, it } from 'vitest';

import type { DiscoveryOptions } from '../../../src/adapters/claude/types';
import { DiscoveryRuntime, discoveryOptions } from '../../../src/composition/discovery-runtime';
import { Emitter } from '../../../src/core/events';
import { createLogger, MemoryLogSink } from '../../../src/core/logger';
import type { ExtensionSettingsSnapshot } from '../../../src/modules/settings/types';
import { FakeClaudeRuntime, FakeOfficialExtensionPort } from '../../support/fakes';

const ENV = { PATH: '/usr/bin' };
const BUNDLED = '/ext/anthropic.claude-code-2.1.334/resources/native-binary/claude';

/** The two settings discovery depends on, plus one it does not. */
interface Inputs {
  claudeExecutablePath?: string;
  useOfficialExtensionBinary: boolean;
  statusBarEnabled: boolean;
}

class FakeSettings {
  private readonly emitter = new Emitter<ExtensionSettingsSnapshot>();
  readonly onDidChange = this.emitter.event;
  value: Inputs = { useOfficialExtensionBinary: true, statusBarEnabled: true };

  change(next: Partial<Inputs>): void {
    this.value = { ...this.value, ...next };
    this.emitter.fire(this.value as unknown as ExtensionSettingsSnapshot);
  }
}

class CountingOfficialPort extends FakeOfficialExtensionPort {
  refreshes = 0;
  failRefresh = false;
  readonly order: string[];

  constructor(order: string[]) {
    super({ bundledBinaryPath: BUNDLED });
    this.order = order;
  }

  override async refresh() {
    this.refreshes++;
    this.order.push('official.refresh');
    if (this.failRefresh) throw new Error('extension state unavailable');
    return super.refresh();
  }
}

class RecordingRuntime extends FakeClaudeRuntime {
  readonly order: string[];
  currents = 0;
  failRefresh = false;

  constructor(order: string[]) {
    super();
    this.order = order;
  }

  override async current() {
    this.currents++;
    this.order.push('runtime.current');
    return super.current();
  }

  override async refresh() {
    this.order.push('runtime.refresh');
    if (this.failRefresh) throw new Error('probe folder unavailable');
    return super.refresh();
  }
}

function harness() {
  const order: string[] = [];
  const settings = new FakeSettings();
  const official = new CountingOfficialPort(order);
  const inner = new RecordingRuntime(order);
  const sink = new MemoryLogSink();
  const inputs = (): DiscoveryOptions => discoveryOptions(settings.value, official.detect(), ENV);
  const runtime = new DiscoveryRuntime({
    runtime: inner,
    settings,
    official,
    inputs,
    logger: createLogger(sink),
  });
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return { order, settings, official, inner, sink, runtime, flush };
}

describe('discoveryOptions', () => {
  it('passes the configured executable, the bundled binary and the environment', () => {
    const official = new FakeOfficialExtensionPort({ bundledBinaryPath: BUNDLED }).detect();
    expect(
      discoveryOptions(
        { claudeExecutablePath: '/opt/claude/bin/claude', useOfficialExtensionBinary: true },
        official,
        ENV,
      ),
    ).toEqual({
      configuredPath: '/opt/claude/bin/claude',
      officialExtensionBinary: BUNDLED,
      env: ENV,
    });
  });

  it('leaves the bundled binary out when the setting forbids it or there is none', () => {
    const withBinary = new FakeOfficialExtensionPort({ bundledBinaryPath: BUNDLED }).detect();
    const without = new FakeOfficialExtensionPort({ installed: false }).detect();
    expect(discoveryOptions({ useOfficialExtensionBinary: false }, withBinary, ENV)).toEqual({
      env: ENV,
    });
    expect(discoveryOptions({ useOfficialExtensionBinary: true }, without, ENV)).toEqual({
      env: ENV,
    });
  });
});

describe('DiscoveryRuntime', () => {
  it('refreshes the official extension once, before the first discovery', async () => {
    const h = harness();
    await h.runtime.current();
    await h.runtime.capabilities();
    await h.runtime.refresh();
    expect(h.order).toEqual(['official.refresh', 'runtime.current', 'runtime.refresh']);
    expect(h.official.refreshes).toBe(1);
  });

  it('starts nothing when the inputs change before any discovery', async () => {
    const h = harness();
    h.settings.change({ claudeExecutablePath: '/opt/claude/bin/claude' });
    h.official.change({ version: '2.1.340', bundledBinaryPath: `${BUNDLED}-new` });
    await h.flush();
    expect(h.order).toEqual([]);
    expect(h.inner.refreshCount).toBe(0);
  });

  it('discovers again when the executable setting changes after a discovery', async () => {
    const h = harness();
    await h.runtime.current();
    h.settings.change({ claudeExecutablePath: '/opt/claude/bin/claude' });
    await h.flush();
    expect(h.inner.refreshCount).toBe(1);
    // The same value again changes nothing.
    h.settings.change({ claudeExecutablePath: '/opt/claude/bin/claude' });
    await h.flush();
    expect(h.inner.refreshCount).toBe(1);
  });

  it('discovers again when the bundled binary becomes allowed, appears or is updated', async () => {
    const h = harness();
    h.settings.change({ useOfficialExtensionBinary: false });
    await h.runtime.current();
    h.settings.change({ useOfficialExtensionBinary: true });
    await h.flush();
    expect(h.inner.refreshCount).toBe(1);
    h.official.change({ bundledBinaryPath: `${BUNDLED}-2.1.340` });
    await h.flush();
    expect(h.inner.refreshCount).toBe(2);
    h.official.change({ version: '2.1.341' });
    await h.flush();
    expect(h.inner.refreshCount).toBe(3);
  });

  it('ignores changes discovery does not depend on', async () => {
    const h = harness();
    await h.runtime.current();
    h.settings.change({ statusBarEnabled: false });
    h.official.change({ active: true });
    await h.flush();
    expect(h.inner.refreshCount).toBe(0);
    // The official version matters only while its binary is used.
    h.settings.change({ useOfficialExtensionBinary: false });
    await h.flush();
    expect(h.inner.refreshCount).toBe(1);
    h.official.change({ version: '2.1.399' });
    await h.flush();
    expect(h.inner.refreshCount).toBe(1);
  });

  it('still discovers when the official extension cannot be checked, and logs it', async () => {
    const h = harness();
    h.official.failRefresh = true;
    await expect(h.runtime.current()).resolves.toBeDefined();
    expect(h.inner.currents).toBe(1);
    expect(h.sink.lines.some((entry) => entry.level === 'warn')).toBe(true);
    await h.runtime.current();
    expect(h.official.refreshes).toBe(1);
  });

  it('logs a failed re-discovery instead of rejecting', async () => {
    const h = harness();
    await h.runtime.current();
    h.inner.failRefresh = true;
    h.settings.change({ claudeExecutablePath: '/opt/claude/bin/claude' });
    await h.flush();
    await h.flush();
    expect(h.sink.lines.some((entry) => entry.line.includes('could not be discovered again'))).toBe(
      true,
    );
  });

  it('forwards the installation events of the cached runtime', async () => {
    const h = harness();
    const seen: unknown[] = [];
    h.runtime.onDidChange((installation) => seen.push(installation));
    await h.runtime.refresh();
    expect(seen).toEqual([h.inner.installationValue]);
  });

  it('stops following the inputs once disposed', async () => {
    const h = harness();
    await h.runtime.current();
    h.runtime.dispose();
    h.settings.change({ claudeExecutablePath: '/opt/claude/bin/claude' });
    await h.flush();
    expect(h.inner.refreshCount).toBe(0);
  });
});
