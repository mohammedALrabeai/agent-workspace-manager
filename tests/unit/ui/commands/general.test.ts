import { describe, expect, it } from 'vitest';
import { COMMANDS } from '../../../../src/shared/ids';
import { OUTPUT_VIEW_FOCUS_COMMAND } from '../../../../src/ui/commands/general';
import { createHarness, spyDocuments } from './support/harness';

describe('general commands', () => {
  it('shows the log channel through the hook of the composition root', async () => {
    const h = createHarness();
    await h.run(COMMANDS.showLogs);
    expect(h.showLogs).toHaveBeenCalledTimes(1);
    expect(h.executed(OUTPUT_VIEW_FOCUS_COMMAND)).toHaveLength(0);
  });

  it('falls back to the Output view without a hook', async () => {
    const h = createHarness({ withLogHook: false });
    await h.run(COMMANDS.showLogs);
    expect(h.executed(OUTPUT_VIEW_FOCUS_COMMAND)).toHaveLength(1);
  });

  it('opens the extension settings, or one named setting', async () => {
    const h = createHarness();
    await h.run(COMMANDS.openSettings);
    await h.run(COMMANDS.openSettings, { setting: 'claude.executablePath' });
    await h.run(COMMANDS.openSettings, { setting: 'terminal.integrated.shell.osx' });
    expect(h.executed('workbench.action.openSettings').map((entry) => entry.args)).toEqual([
      ['@ext:intshar.agent-workspace-manager'],
      ['agentWorkspaceManager.claude.executablePath'],
      ['@ext:intshar.agent-workspace-manager'],
    ]);
  });

  it('opens the walkthrough', async () => {
    const h = createHarness();
    await h.run(COMMANDS.getStarted);
    expect(h.executed('workbench.action.openWalkthrough')[0]?.args).toEqual([
      'intshar.agent-workspace-manager#gettingStarted',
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
