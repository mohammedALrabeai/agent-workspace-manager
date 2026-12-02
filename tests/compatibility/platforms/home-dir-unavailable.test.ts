/**
 * os.homedir() throws when no home folder can be determined (no HOME / USERPROFILE and no account
 * entry). That failure must surface as AWM-VAL-001, and display helpers must keep working.
 */
import type * as NodeOs from 'node:os';
import { describe, expect, it, vi } from 'vitest';

import { createPathService, createPlatformAdapter } from '../../../src/adapters/platforms';
import { thrownBy } from './fakes';

const HOME_FAILURE = Object.assign(new Error('uv_os_homedir returned ENOENT'), {
  code: 'ERR_SYSTEM_ERROR',
});

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>();
  return {
    ...actual,
    homedir: (): string => {
      throw HOME_FAILURE;
    },
  };
});

describe('when the home folder is unavailable', () => {
  it('reports AWM-VAL-001 and keeps the system error as cause', () => {
    const paths = createPathService({ platform: { id: 'linux', arch: 'x64', release: 'test' } });
    const error = thrownBy(() => paths.homeDir());
    expect(error).toMatchObject({ code: 'AWM-VAL-001', details: { reason: 'home-unavailable' } });
    expect(error.cause).toBe(HOME_FAILURE);
  });

  it('still displays paths unchanged instead of throwing', () => {
    const paths = createPathService({ platform: { id: 'linux', arch: 'x64', release: 'test' } });
    expect(paths.toDisplayPath('/home/someone/project')).toBe('/home/someone/project');
  });

  it('refuses to derive the data root or expand "~"', () => {
    const adapter = createPlatformAdapter({ platform: 'darwin' });
    expect(thrownBy(() => adapter.dataRoot()).code).toBe('AWM-VAL-001');
    expect(thrownBy(() => adapter.paths.expandUserPath('~/x')).details).toEqual({
      reason: 'home-unavailable',
    });
  });
});
