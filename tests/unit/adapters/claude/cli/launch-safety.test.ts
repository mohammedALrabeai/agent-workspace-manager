import { describe, expect, it } from 'vitest';
import {
  assertBatchLaunchSafe,
  mapLaunchFailure,
} from '../../../../../src/adapters/claude/cli/launch-safety';
import { AwmError } from '../../../../../src/core/errors';
import { thrownAwmError } from './support';

describe('mapLaunchFailure', () => {
  it("turns the runner's cmd.exe refusal into AWM-CMP-007 and keeps the cause", () => {
    const refusal = new AwmError('AWM-VAL-001', {
      details: { field: 'argument', index: 0, reason: 'cmd-metacharacter', codePoint: 'U+0025' },
    });
    const mapped = mapLaunchFailure(refusal);
    expect(mapped.code).toBe('AWM-CMP-007');
    expect(mapped.details).toEqual(refusal.details);
    expect(mapped.cause).toBe(refusal);
  });

  it('keeps other AwmErrors and normalizes anything else', () => {
    const invalid = new AwmError('AWM-VAL-001', { details: { reason: 'not-absolute' } });
    expect(mapLaunchFailure(invalid)).toBe(invalid);
    expect(mapLaunchFailure(Object.assign(new Error('x'), { code: 'EACCES' })).code).toBe(
      'AWM-PERM-001',
    );
    expect(mapLaunchFailure('weird').code).toBe('AWM-INT-001');
  });
});

describe('assertBatchLaunchSafe', () => {
  it('ignores non-Windows platforms and real executables', () => {
    expect(() => assertBatchLaunchSafe('/opt/claude.cmd', ['a&b'], 'linux')).not.toThrow();
    expect(() =>
      assertBatchLaunchSafe('C:\\Tools\\claude.exe', ['a&b', '%PATH%'], 'win32'),
    ).not.toThrow();
  });

  it('accepts fixed protocol tokens for .cmd/.bat launchers', () => {
    const args = [
      '--resume',
      'C:\\Users\\dev\\.claude-clients\\a\\projects\\p\\0f8fad5b-d9cb-469f-a165-70867728950e.jsonl',
      '--fork-session',
    ];
    expect(() => assertBatchLaunchSafe('C:\\npm\\claude.cmd', args, 'win32')).not.toThrow();
    expect(() =>
      assertBatchLaunchSafe('C:\\npm\\CLAUDE.BAT', ['auth', 'login', '--sso'], 'win32'),
    ).not.toThrow();
  });

  it.each([
    ['"', 'U+0022'],
    ['%', 'U+0025'],
    ['!', 'U+0021'],
    ['^', 'U+005E'],
    ['|', 'U+007C'],
    ['<', 'U+003C'],
    ['>', 'U+003E'],
    ['(', 'U+0028'],
    ['\n', 'U+000A'],
  ])('refuses %j in an argument', (character, codePoint) => {
    const error = thrownAwmError(() =>
      assertBatchLaunchSafe(
        'C:\\npm\\claude.cmd',
        ['--resume', `C:\\a${character}b.jsonl`],
        'win32',
      ),
    );
    expect(error.code).toBe('AWM-CMP-007');
    expect(error.details).toEqual({
      field: 'argument',
      index: 1,
      reason: 'cmd-metacharacter',
      codePoint,
    });
  });
});
