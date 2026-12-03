import { describe, expect, it } from 'vitest';
import * as adapters from '../../../../src/adapters/vscode';

describe('VS Code adapters barrel', () => {
  it('exports every port implementation and helper', () => {
    expect(Object.keys(adapters).sort()).toEqual(
      [
        'OFFICIAL_EXTENSION_ID',
        'createEnvironmentInfo',
        'ProcessHostEnvironment',
        'OUTPUT_CHANNEL_NAME',
        'OutputChannelLogSink',
        'VscodeMementoPort',
        'bundledBinaryPath',
        'VscodeOfficialExtensionPort',
        'configurationTarget',
        'folderIdentifier',
        'splitSettingKey',
        'VscodeSettingsPort',
        'hasVariableSyntax',
        'mergeEnvironment',
        'strictEnvironmentReason',
        'strictTerminalEnvironment',
        'terminalBaseEnvironment',
        'TERMINAL_COLOR_SUPPORT',
        'TERMINAL_PROGRAM',
        'collectionDescription',
        'DEFAULT_TERMINAL_ICON_ID',
        'exitReasonOf',
        'VscodeTerminalPort',
        'WINDOW_ENVIRONMENT_OPTIONS',
        'describeWorkspace',
        'VscodeWorkspacePort',
      ].sort(),
    );
    for (const value of Object.values(adapters)) expect(value).toBeDefined();
    expect(adapters.OFFICIAL_EXTENSION_ID).toBe('anthropic.claude-code');
  });
});
