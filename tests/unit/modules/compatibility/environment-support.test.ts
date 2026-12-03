import { describe, expect, it } from 'vitest';

import type { WorkspaceDescriptor } from '../../../../src/domain/workspace';
import { evaluateEnvironment, VSCODE_APP_NAME_PREFIX } from '../../../../src/modules/compatibility';
import { environmentInfo } from '../../../support/fakes';

function descriptor(overrides: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return {
    kind: 'folder',
    folders: ['/home/tester/project'],
    trusted: true,
    hasNonFileFolders: false,
    ...overrides,
  };
}

describe('evaluateEnvironment', () => {
  it('supports local desktop VS Code windows (stable and Insiders)', () => {
    expect(evaluateEnvironment(environmentInfo(), descriptor())).toEqual({
      supported: true,
      appName: 'Visual Studio Code',
    });
    expect(
      evaluateEnvironment(environmentInfo({ appName: 'Visual Studio Code - Insiders' })),
    ).toEqual({ supported: true, appName: 'Visual Studio Code - Insiders' });
    expect(VSCODE_APP_NAME_PREFIX).toBe('Visual Studio Code');
  });

  it('flags VS Code forks as supported but untested', () => {
    for (const appName of ['Cursor', 'VSCodium', 'Devin Desktop', 'visual studio code']) {
      expect(evaluateEnvironment(environmentInfo({ appName }))).toEqual({
        supported: true,
        reason: 'fork-untested',
        appName,
      });
    }
  });

  it('does not support VS Code for the Web', () => {
    expect(
      evaluateEnvironment(environmentInfo({ uiKind: 'web', appHost: 'vscode.dev' }), descriptor()),
    ).toEqual({ supported: false, reason: 'web', appName: 'Visual Studio Code' });
  });

  it('keeps the remote kind of a web window that is also remote', () => {
    expect(
      evaluateEnvironment(environmentInfo({ uiKind: 'web', remoteName: 'codespaces' })),
    ).toEqual({
      supported: false,
      reason: 'web',
      remoteName: 'codespaces',
      appName: 'Visual Studio Code',
    });
  });

  it.each(['ssh-remote', 'wsl', 'dev-container', 'codespaces', ' tunnel '])(
    'does not support remote windows (%s)',
    (remoteName) => {
      expect(evaluateEnvironment(environmentInfo({ remoteName }), descriptor())).toEqual({
        supported: false,
        reason: 'remote',
        remoteName: remoteName.trim(),
        appName: 'Visual Studio Code',
      });
    },
  );

  it('treats an empty remote name as a local window', () => {
    expect(evaluateEnvironment(environmentInfo({ remoteName: '  ' }))).toEqual({
      supported: true,
      appName: 'Visual Studio Code',
    });
  });

  it('does not support workspaces with non-file folders', () => {
    expect(evaluateEnvironment(environmentInfo(), descriptor({ hasNonFileFolders: true }))).toEqual(
      { supported: false, reason: 'non-file-workspace', appName: 'Visual Studio Code' },
    );
  });

  it('reports the most limiting reason first (web, remote, non-file, fork)', () => {
    const virtual = descriptor({ hasNonFileFolders: true });
    expect(
      evaluateEnvironment(environmentInfo({ appName: 'Cursor', remoteName: 'wsl' }), virtual)
        .reason,
    ).toBe('remote');
    expect(evaluateEnvironment(environmentInfo({ appName: 'Cursor' }), virtual).reason).toBe(
      'non-file-workspace',
    );
  });

  it('works without a workspace descriptor', () => {
    expect(evaluateEnvironment(environmentInfo({ appName: 'Cursor' }))).toEqual({
      supported: true,
      reason: 'fork-untested',
      appName: 'Cursor',
    });
  });
});
