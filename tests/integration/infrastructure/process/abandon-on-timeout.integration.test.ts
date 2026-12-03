import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAwmError } from '../../../../src/core/errors';
import { NodeProcessRunner } from '../../../../src/infrastructure/process';

/**
 * ADR-0012: `claude auth status` must never be interrupted. With onTimeout 'abandon' the runner stops
 * waiting but the child keeps running to completion (here: it writes a marker file after the timeout).
 *
 * Abandoned children run in the system temp dir (not in `tmp`): on Windows a directory that is the
 * current directory of a running process cannot be removed, and these children may outlive the test by
 * a few milliseconds. The cleanup retries for the same reason.
 */
describe('NodeProcessRunner onTimeout: abandon', () => {
  let tmp: string;
  const runner = new NodeProcessRunner();
  const neutralCwd = os.tmpdir();

  beforeEach(async () => {
    tmp = await realpath(await mkdtemp(join(os.tmpdir(), 'awm-abandon-')));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  async function waitFor(predicate: () => boolean, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return predicate();
  }

  it('resolves on timeout without killing the process, which finishes its work', async () => {
    const marker = join(tmp, 'finished.txt');
    const script = `process.stdout.write('started'); setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok'); }, 400);`;
    const result = await runner.run({
      executable: process.execPath,
      args: ['-e', script],
      cwd: neutralCwd,
      timeoutMs: 100,
      onTimeout: 'abandon',
    });
    expect(result.timedOut).toBe(true);
    expect(result.abandoned).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBeNull();
    expect(existsSync(marker)).toBe(false);
    expect(await waitFor(() => existsSync(marker), 5000)).toBe(true);
  });

  it('keeps consuming output after abandoning (a chatty child is neither blocked nor killed)', async () => {
    // Most of the 2.5 MiB is written after the runner stopped waiting. How much arrived BEFORE the 50 ms
    // timeout depends on how fast the host starts Node (slow on Windows CI), so outputTruncated is not
    // asserted here; the deterministic cap behaviour is covered by the next test.
    const marker = join(tmp, 'chatty-finished.txt');
    const script = `let i=0; const t=setInterval(()=>{ process.stdout.write('x'.repeat(65536)); if(++i===40){ clearInterval(t); require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok'); } }, 5);`;
    const result = await runner.run({
      executable: process.execPath,
      args: ['-e', script],
      cwd: neutralCwd,
      timeoutMs: 50,
      onTimeout: 'abandon',
      maxOutputBytes: 1024,
    });
    expect(result).toMatchObject({ timedOut: true, abandoned: true, exitCode: null });
    expect(result.stdout.length).toBeLessThanOrEqual(1024);
    expect(await waitFor(() => existsSync(marker), 8000)).toBe(true);
  });

  it('never kills on an output-cap overflow that happens before the timeout', async () => {
    const script = `process.stdout.write('y'.repeat(200000)); setTimeout(() => { process.exitCode = 7; }, 300);`;
    const result = await runner.run({
      executable: process.execPath,
      args: ['-e', script],
      cwd: neutralCwd,
      timeoutMs: 15_000,
      onTimeout: 'abandon',
      maxOutputBytes: 1024,
    });
    expect(result).toMatchObject({
      exitCode: 7,
      signal: null,
      timedOut: false,
      outputTruncated: true,
      stdout: 'y'.repeat(1024),
    });
    expect(result.abandoned).toBeUndefined();
  });

  it('with the kill policy an output-cap overflow still kills the process', async () => {
    const marker = join(tmp, 'killed-before.txt');
    const script = `process.stdout.write('y'.repeat(200000)); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 500);`;
    const result = await runner.run({
      executable: process.execPath,
      args: ['-e', script],
      cwd: tmp,
      timeoutMs: 5000,
      maxOutputBytes: 1024,
    });
    expect(result.outputTruncated).toBe(true);
    expect(result.timedOut).toBe(false);
    await new Promise((r) => setTimeout(r, 800));
    expect(existsSync(marker)).toBe(false);
  });

  it('the default policy still kills on timeout', async () => {
    const marker = join(tmp, 'never.txt');
    const script = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 600);`;
    const result = await runner.run({
      executable: process.execPath,
      args: ['-e', script],
      cwd: tmp,
      timeoutMs: 100,
    });
    expect(result.timedOut).toBe(true);
    expect(result.abandoned).toBeUndefined();
    await new Promise((r) => setTimeout(r, 900));
    expect(existsSync(marker)).toBe(false);
  });

  it('rejects unknown timeout policies', async () => {
    await expect(
      runner.run({
        executable: process.execPath,
        args: ['-e', ''],
        cwd: tmp,
        timeoutMs: 100,
        onTimeout: 'detach' as unknown as 'kill',
      }),
    ).rejects.toSatisfy((e: unknown) => isAwmError(e) && e.code === 'AWM-VAL-001');
  });
});
