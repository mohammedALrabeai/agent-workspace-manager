import { describe, expect, it } from 'vitest';

import { OFFICIAL_EXTENSION_ID } from '../../../../src/adapters/vscode/ports';
import {
  evaluateOfficialExtension,
  OFFICIAL_EXTENSION_MAX_TESTED,
  OFFICIAL_PANEL_SWITCH_MINIMUM,
} from '../../../../src/modules/compatibility';

function info(version: string | undefined, installed = true) {
  return {
    installed,
    id: OFFICIAL_EXTENSION_ID,
    active: true,
    ...(version === undefined ? {} : { version }),
  };
}

describe('evaluateOfficialExtension', () => {
  it('exposes the gates', () => {
    expect(OFFICIAL_PANEL_SWITCH_MINIMUM).toBe('2.1.284');
    expect(OFFICIAL_EXTENSION_MAX_TESTED).toBe('2.1.334');
  });

  it('reports a missing extension', () => {
    expect(evaluateOfficialExtension(info('2.1.334', false))).toEqual({
      installed: false,
      versionStatus: 'not-installed',
      panelSwitchSupported: false,
    });
  });

  it.each([undefined, '', 'latest', '2.1', '2.1.334-beta', 'v2.1.334'])(
    'treats version %j as unknown',
    (version) => {
      expect(evaluateOfficialExtension(info(version))).toEqual({
        installed: true,
        versionStatus: 'unknown',
        panelSwitchSupported: false,
      });
    },
  );

  it('refuses the panel switch below 2.1.284', () => {
    expect(evaluateOfficialExtension(info('2.1.283'))).toEqual({
      installed: true,
      version: '2.1.283',
      versionStatus: 'too-old',
      panelSwitchSupported: false,
    });
  });

  it.each([
    ['2.1.284', 'supported'],
    ['2.1.300', 'supported'],
    [' 2.1.334 ', 'supported'],
    ['2.1.335', 'untested-newer'],
    ['3.0.0', 'untested-newer'],
  ] as const)('version %j is %s and allows the panel switch', (version, versionStatus) => {
    expect(evaluateOfficialExtension(info(version))).toEqual({
      installed: true,
      version: version.trim(),
      versionStatus,
      panelSwitchSupported: true,
    });
  });
});
