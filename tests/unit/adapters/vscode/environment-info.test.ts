import { beforeEach, describe, expect, it } from 'vitest';
import { createEnvironmentInfo } from '../../../../src/adapters/vscode/environment-info';
import { fake, UIKind } from '../../../support/vscode-fake';

beforeEach(() => {
  fake.reset();
});

describe('createEnvironmentInfo', () => {
  it('describes a local desktop window', () => {
    expect(createEnvironmentInfo()).toEqual({
      appName: 'Visual Studio Code',
      appHost: 'desktop',
      uiKind: 'desktop',
      vscodeVersion: '1.94.0',
      language: 'en',
    });
  });

  it('describes a remote web window of another host application', () => {
    fake.state.appName = 'Cursor';
    fake.state.appHost = 'codespaces';
    fake.state.uiKind = UIKind.Web;
    fake.state.remoteName = 'codespaces';
    fake.state.language = 'ar';
    fake.setVersion('1.148.0');
    expect(createEnvironmentInfo()).toEqual({
      appName: 'Cursor',
      appHost: 'codespaces',
      uiKind: 'web',
      remoteName: 'codespaces',
      vscodeVersion: '1.148.0',
      language: 'ar',
    });
  });

  it('omits an empty remote name', () => {
    fake.state.remoteName = '';
    expect(Object.hasOwn(createEnvironmentInfo(), 'remoteName')).toBe(false);
  });
});
