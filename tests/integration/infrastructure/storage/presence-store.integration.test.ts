/**
 * Integration: two FilePresenceStore instances ("windows") sharing one real data root under
 * os.tmpdir(), with the real signal-0 liveness probe. Nothing here touches the home folder.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { NodeFileSystem } from '../../../../src/infrastructure/fs';
import {
  FilePresenceStore,
  PRESENCE_STALE_AFTER_MS,
  WINDOWS_DIRECTORY_NAME,
  type WindowPresence,
} from '../../../../src/infrastructure/storage';
import { fixedClock, type FakeClock } from '../../../support/fakes';
import {
  T0,
  memoryLog,
  useTempDir,
} from '../../../unit/infrastructure/storage/storage-test-support';

const tmp = useTempDir('awm-int-presence-');

const WINDOW_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WINDOW_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CRASHED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
/** Far above every platform's pid range, so signal 0 reports ESRCH. */
const NONEXISTENT_PID = 2_147_483_646;

function openWindow(dataRoot: string, windowId: string, clock: FakeClock): FilePresenceStore {
  return new FilePresenceStore({
    fs: new NodeFileSystem(),
    clock,
    dataRoot,
    logger: memoryLog().logger,
    windowId,
  });
}

function heartbeat(windowId: string, workspaceKey: string): WindowPresence {
  return { windowId, pid: process.pid, workspaceKey, appliedTargets: [], updatedAt: T0 };
}

describe('FilePresenceStore across windows', () => {
  it('lets two windows see each other until one withdraws', async () => {
    const dataRoot = path.join(tmp(), 'data');
    const clock = fixedClock(T0);
    const a = openWindow(dataRoot, WINDOW_A, clock);
    const b = openWindow(dataRoot, WINDOW_B, clock);

    await a.publish(heartbeat(WINDOW_A, '/awm-fixtures/repos/app'));
    await b.publish(heartbeat(WINDOW_B, '/awm-fixtures/repos/app'));
    expect(await a.others()).toStrictEqual([heartbeat(WINDOW_B, '/awm-fixtures/repos/app')]);
    expect(await b.others()).toStrictEqual([heartbeat(WINDOW_A, '/awm-fixtures/repos/app')]);

    await a.withdraw(WINDOW_A);
    expect(await b.others()).toEqual([]);
    expect(fs.readdirSync(path.join(dataRoot, WINDOWS_DIRECTORY_NAME))).toEqual([
      `${WINDOW_B}.json`,
    ]);
  });

  it('ignores the record of a crashed window and removes it once its heartbeat expired', async () => {
    const dataRoot = path.join(tmp(), 'data');
    const clock = fixedClock(T0);
    const crashed = openWindow(dataRoot, CRASHED, clock);
    await crashed.publish({
      ...heartbeat(CRASHED, '/awm-fixtures/repos/app'),
      pid: NONEXISTENT_PID,
    });
    const a = openWindow(dataRoot, WINDOW_A, clock);
    const record = path.join(dataRoot, WINDOWS_DIRECTORY_NAME, `${CRASHED}.json`);

    expect(await a.others()).toEqual([]);
    expect(fs.existsSync(record)).toBe(true);

    clock.advance(PRESENCE_STALE_AFTER_MS + 1);
    expect(await a.others()).toEqual([]);
    expect(fs.existsSync(record)).toBe(false);
  });
});
