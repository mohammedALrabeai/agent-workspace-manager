import { describe, expect, it } from 'vitest';
import { COMMANDS } from '../../../../src/shared/ids';
import { fake } from '../../../support/vscode-fake';
import { createHarness, spyDocuments } from './support/harness';

describe('general commands', () => {
  it('reveals the log output channel through AppServices.showLogs', async () => {
    const h = createHarness();
    await h.run(COMMANDS.showLogs);
    expect(h.services.showLogs).toHaveBeenCalledTimes(1);
    expect(fake.state.executedCommands).toEqual([]);
    expect(h.messages()).toEqual([]);
  });

  it('opens the logs from the "Show Details" button of an error notification', async () => {
    const h = createHarness();
    h.services.accounts.list.mockRejectedValueOnce(new Error('boom'));
    fake.queueAnswers('Show Details');
    await h.run(COMMANDS.accountsVerifyAll);
    expect(h.lastMessage()?.level).toBe('error');
    expect(h.executed(COMMANDS.showLogs)).toHaveLength(1);
    expect(h.services.showLogs).toHaveBeenCalledTimes(1);
  });

  it('opens the extension settings, or one named setting', async () => {
    const h = createHarness();
    await h.run(COMMANDS.openSettings);
    await h.run(COMMANDS.openSettings, { setting: 'claude.executablePath' });
    await h.run(COMMANDS.openSettings, { setting: 'terminal.integrated.shell.osx' });
    expect(h.executed('workbench.action.openSettings').map((entry) => entry.args)).toEqual([
      ['@ext:Intshar.agent-workspace-manager'],
      ['agentWorkspaceManager.claude.executablePath'],
      ['@ext:Intshar.agent-workspace-manager'],
    ]);
  });

  it('opens the walkthrough', async () => {
    const h = createHarness();
    await h.run(COMMANDS.getStarted);
    expect(h.executed('workbench.action.openWalkthrough')[0]?.args).toEqual([
      'Intshar.agent-workspace-manager#gettingStarted',
      false,
    ]);
  });

  it('shows the English legal notice with the version', async () => {
    const h = createHarness();
    const documents = spyDocuments();
    await h.run(COMMANDS.about);
    const text = documents.last();
    expect(text).toContain('# About Agent Workspace Manager');
    expect(text).toContain(
      'Agent Workspace Manager `0.1.0`. Independent extension by Intshar Marketing Agency',
    );
    expect(text).toContain('**Independence.**');
    expect(text).toContain('**Trademarks.**');
    expect(text).not.toContain('dir="rtl"');
  });

  it('shows the Arabic legal notice when the display language is Arabic', async () => {
    const h = createHarness();
    (h.services as { environment: { language: string } }).environment = {
      ...h.services.environment,
      language: 'ar-SA',
    };
    const documents = spyDocuments();
    await h.run(COMMANDS.about);
    const text = documents.last();
    expect(text).toContain('<div dir="rtl" lang="ar">');
    expect(text).toContain('الإشعار القانوني');
    expect(text).toContain('الإصدار `0.1.0`');
    expect(text).toContain('**الاستقلالية.**');
  });
});
