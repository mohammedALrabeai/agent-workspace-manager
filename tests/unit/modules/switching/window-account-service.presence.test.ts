import { afterEach, describe, expect, it, vi } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import {
  PRESENCE_HEARTBEAT_MS,
  type DefaultWindowAccountService,
} from '../../../../src/modules/switching';
import { sequentialIds } from '../../../support/fakes';
import {
  ACCOUNT_A,
  ACCOUNT_DEFAULT,
  accountRecord,
  binding,
  createHarness,
  flush,
  folderOf,
  T0,
  verified,
  WINDOW_ID,
  type SwitchingHarness,
} from './support/switching-harness';

const A_DIR = folderOf('linux', 'client-a');

let service: DefaultWindowAccountService | undefined;

afterEach(() => {
  service?.dispose();
  service = undefined;
  vi.useRealTimers();
});

function setup(): SwitchingHarness {
  const h = createHarness({
    accounts: [
      accountRecord(
        ACCOUNT_A,
        'Client A',
        { kind: 'custom', path: A_DIR },
        { lastVerification: verified('2026-12-02T11:00:00.000Z') },
      ),
      accountRecord(ACCOUNT_DEFAULT, 'Personal', { kind: 'default' }),
    ],
  });
  h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_A), via: 'exact' };
  return h;
}

describe('presence', () => {
  it('publishes this window on every change', async () => {
    const h = setup();
    service = h.windowService();
    await service.initialize();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)).toEqual({
      windowId: WINDOW_ID,
      pid: 4242,
      workspaceKey: 'folder:/work/app',
      selectedAccountId: ACCOUNT_A,
      appliedTargets: ['terminal'],
      updatedAt: T0,
    });
    await service.clear();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)).toEqual({
      windowId: WINDOW_ID,
      pid: 4242,
      workspaceKey: 'folder:/work/app',
      appliedTargets: [],
      updatedAt: T0,
    });
  });

  it('lists the panel as applied when it uses the selected account', async () => {
    const h = setup();
    h.setPanelSetting([{ name: 'CLAUDE_CONFIG_DIR', value: A_DIR }]);
    service = h.windowService();
    await service.initialize();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)?.appliedTargets).toEqual(['terminal', 'gui-profile']);
  });

  it('leaves out the workspace key when the window has no bindable workspace or it cannot be identified', async () => {
    const h = setup();
    h.bindings.identity = { bindable: false, reason: 'empty-window' };
    service = h.windowService();
    await service.initialize();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)?.workspaceKey).toBeUndefined();
    h.bindings.identity = new AwmError('AWM-FS-002');
    h.bindings.resolution = { status: 'unbound' };
    await service.refresh();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)).not.toHaveProperty('workspaceKey');
  });

  it('refreshes the record on every heartbeat', async () => {
    const h = setup();
    service = h.windowService();
    await service.initialize();
    expect(h.scheduler.timers.map((timer) => timer.intervalMs)).toEqual([PRESENCE_HEARTBEAT_MS]);
    h.clock.advance(PRESENCE_HEARTBEAT_MS);
    h.scheduler.tick();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)?.updatedAt).toBe('2026-12-02T12:01:00.000Z');
  });

  it('withdraws the record on dispose and publishes nothing afterwards', async () => {
    const h = setup();
    service = h.windowService();
    await service.initialize();
    service.dispose();
    h.scheduler.tick();
    await service.settled();
    expect(h.presence.records.has(WINDOW_ID)).toBe(false);
    expect(h.scheduler.timers.every((timer) => timer.disposed)).toBe(true);
    service.dispose();
    await service.settled();
    expect(h.presence.records.size).toBe(0);
  });

  it('skips a heartbeat that was queued right before dispose', async () => {
    const h = setup();
    service = h.windowService();
    await service.initialize();
    await service.settled();
    let published = 0;
    const publish = h.presence.publish.bind(h.presence);
    h.presence.publish = (record) => {
      published++;
      return publish(record);
    };
    h.scheduler.tick();
    service.dispose();
    await service.settled();
    expect(published).toBe(0);
    expect(h.presence.records.has(WINDOW_ID)).toBe(false);
  });

  it('emits nothing for a refresh that finishes after dispose', async () => {
    const h = setup();
    service = h.windowService();
    await service.initialize();
    let release!: () => void;
    const read = h.registry.read.bind(h.registry);
    // Only the first read (the start of the refresh) is held back.
    h.registry.read = () => {
      h.registry.read = read;
      return new Promise((resolve) => {
        release = () => resolve(read());
      });
    };
    const events: unknown[] = [];
    service.onDidChange((state) => events.push(state));
    h.bindings.resolution = { status: 'unbound' };
    const refreshing = service.refresh();
    await flush();
    service.dispose();
    release();
    const state = await refreshing;
    expect(state.phase).toBe('active');
    expect(events).toEqual([]);
  });

  it('logs presence failures without failing the window', async () => {
    const h = setup();
    h.presence.publish = () => Promise.reject(new AwmError('AWM-FS-003'));
    h.presence.withdraw = () => Promise.reject(new AwmError('AWM-FS-003'));
    service = h.windowService();
    expect((await service.initialize()).phase).toBe('active');
    service.dispose();
    await service.settled();
    expect(h.logText()).toContain('Window presence could not be published');
    expect(h.logText()).toContain('Window presence could not be withdrawn');
  });

  it('generates its window id once when none is given, and refuses an id that is not a uuid', async () => {
    const h = setup();
    service = h.windowService({ windowId: undefined, ids: sequentialIds(77) });
    expect(service.windowId).toBe('00000000-0000-4000-8000-000000000077');
    await service.initialize();
    await service.settled();
    expect([...h.presence.records.keys()]).toEqual(['00000000-0000-4000-8000-000000000077']);
    expect(() => h.windowService({ windowId: '../../windows/x' })).toThrow(AwmError);
  });

  it("uses the process id and an unref'd interval timer by default", async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const h = setup();
    service = h.windowService({ pid: undefined, scheduler: undefined });
    await service.initialize();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)?.pid).toBe(process.pid);
    h.clock.advance(PRESENCE_HEARTBEAT_MS);
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS);
    await flush();
    await service.settled();
    expect(h.presence.records.get(WINDOW_ID)?.updatedAt).toBe('2026-12-02T12:01:00.000Z');
    service.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
