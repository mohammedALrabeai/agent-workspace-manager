import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAwmError } from '../../../../src/core/errors';
import { NodeProcessRunner } from '../../../../src/infrastructure/process';
import { createTempDir, type TempDir } from '../../../support/fakes';

/**
 * ADR-0012: `claude auth status` must never be interrupted. With onTimeout 'abandon' the runner stops
 * waiting but the child keeps running to completion (here: it writes a marker file after the timeout).
 */
describe('NodeProcessRunner onTimeout: abandon', () => {
  let tmp: TempDir;
  const runner = new NodeProcessRunner();

  beforeEach(async () => {
    tmp = await createTempDir();
  });
  afterEach(async () => {
    await tmp.cleanup();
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
    const marker = join(tmp.path, 'finished.txt');
    const script = `process.stdout.write('started'); setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok'); }, 400);`;
    const result = await runner.run({
      executable: process.execPath,
      args: ['-e', script],
      cwd: tmp.path,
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
    const marker = join(tmp.path, 'chatty-finished.txt');
    const script = `let i=0; const t=setInterval(()=>{ process.stdout.write('x'.repeat(65536)); if(++i===40){ clearInterval(t); require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok'); } }, 5);`;
    const result = await runner.run({
      executable: process.execPath,
      args: ['-e', script],
      cwd: tmp.path,
      timeoutMs: 50,
      onTimeout: 'abandon',
      maxOutputBytes: 1024,
    });
    expect(result.abandoned).toBe(true);
    expect(result.outputTruncated).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(1024);
    expect(await waitFor(() => existsSync(marker), 8000)).toBe(true);
  });

  it('with the kill policy an output-cap overflow still kills the process', async () => {
    const marker = join(tmp.path, 'killed-before.txt');
    const script = `process.stdout.write('y'.repeat(200000)); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 500);`;
    const result = await runner.run({ executable: process.execPath, args: ['-e', script], cwd: tmp.path, timeoutMs: 5000, maxOutputBytes: 1024 });
    expect(result.outputTruncated).toBe(true);
    expect(result.timedOut).toBe(false);
    await new Promise((r) => setTimeout(r, 800));
    expect(existsSync(marker)).toBe(false);
  });

  it('the default policy still kills on timeout', async () => {
    const marker = join(tmp.path, 'never.txt');
    const script = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 600);`;
    const result = await runner.run({ executable: process.execPath, args: ['-e', script], cwd: tmp.path, timeoutMs: 100 });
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
        cwd: tmp.path,
        timeoutMs: 100,
        onTimeout: 'detach' as unknown as 'kill',
      }),
    ).rejects.toSatisfy((e: unknown) => isAwmError(e) && e.code === 'AWM-VAL-001');
  });
});
