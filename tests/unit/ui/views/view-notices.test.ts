import { describe, expect, it } from 'vitest';

import { environmentSupport, viewNotice } from '../../../../src/ui/views/view-notices';
import { environmentInfo } from '../../../support/fakes';

describe('environmentSupport', () => {
  it('supports local desktop windows, including VS Code forks', () => {
    expect(environmentSupport(environmentInfo())).toEqual({ supported: true });
    expect(environmentSupport(environmentInfo({ appName: 'Cursor' }))).toEqual({ supported: true });
    expect(environmentSupport(environmentInfo({ remoteName: '  ' }))).toEqual({ supported: true });
  });

  it('does not support the web or remote windows', () => {
    expect(environmentSupport(environmentInfo({ uiKind: 'web', appHost: 'vscode.dev' }))).toEqual({
      supported: false,
      reason: 'web',
    });
    expect(environmentSupport(environmentInfo({ remoteName: 'ssh-remote' }))).toEqual({
      supported: false,
      reason: 'remote',
      remoteName: 'ssh-remote',
    });
  });
});

describe('viewNotice', () => {
  it('shows nothing in a trusted, supported window', () => {
    expect(viewNotice('accounts', true, { supported: true })).toBeUndefined();
  });

  it('explains Restricted Mode for the view', () => {
    expect(viewNotice('sessions', false, { supported: true })).toBe(
      'Restricted Mode: you can browse sessions, but resuming, continuing and importing them require a trusted workspace.',
    );
  });

  it('prefers the unsupported-environment notice', () => {
    expect(viewNotice('tools', false, { supported: false, reason: 'web' })).toBe(
      'VS Code for the Web is not supported. Agent Workspace Manager works in local desktop windows only.',
    );
    expect(
      viewNotice('accounts', true, { supported: false, reason: 'remote', remoteName: 'wsl' }),
    ).toBe(
      'Remote windows (wsl) are not supported in this version. Agent Workspace Manager works in local desktop windows only.',
    );
  });
});
