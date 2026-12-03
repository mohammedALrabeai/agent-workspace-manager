/**
 * Activation in a real VS Code extension host: the extension loads from the repository, returns its
 * test API, registers every command and view, and runs completely isolated from the developer's Claude
 * Code data (temporary home, temporary CLAUDE_CONFIG_DIR, fake CLI).
 */
import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

import {
  CONFIG_DIR_VARIABLE,
  CREDENTIAL_OVERRIDE_VARIABLES,
  NESTED_SESSION_MARKERS,
  PROVIDER_OVERRIDE_VARIABLES,
  SECURE_STORAGE_VARIABLE,
} from '../../src/adapters/claude/cli/environment';
import { COMMANDS, EXTENSION_ID, VIEW_CONTAINER, VIEWS } from '../../src/shared/ids';
import {
  activateExtension,
  canonical,
  isInside,
  testEnvironment,
  type ExtensionTestApi,
  type TestEnvironment,
} from './support/harness';

const OFFICIAL_EXTENSION_ID = 'anthropic.claude-code';

interface ContributedCommand {
  readonly command: string;
}

function contributedCommands(manifest: unknown): readonly string[] {
  const contributes = (manifest as { contributes?: { commands?: readonly ContributedCommand[] } })
    .contributes;
  return (contributes?.commands ?? []).map((entry) => entry.command);
}

describe('activation', () => {
  let api: ExtensionTestApi;
  let env: TestEnvironment;

  before(async () => {
    env = testEnvironment();
    api = await activateExtension();
    console.log(`[e2e] VS Code ${vscode.version} on ${process.platform} ${process.arch}`);
  });

  it('loads the extension from the repository and returns the test API', () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, 'the extension is present');
    assert.equal(extension.isActive, true);
    assert.equal(extension.exports, api, 'activate() resolves to the exported test API');
    assert.equal(
      api.services.extensionVersion,
      (extension.packageJSON as { version: string }).version,
    );
    assert.equal(api.services.environment.vscodeVersion, vscode.version);
    assert.equal(typeof api.views.getDiagnosticsReport, 'function');
    assert.equal(typeof api.services.accounts.list, 'function');
  });

  it('runs in a trusted local desktop window on the fixture workspace', () => {
    assert.equal(vscode.env.remoteName, undefined);
    assert.equal(vscode.env.uiKind, vscode.UIKind.Desktop);
    assert.equal(vscode.workspace.isTrusted, true);
    const folders = vscode.workspace.workspaceFolders ?? [];
    assert.equal(folders.length, 1);
    assert.equal(canonical(folders[0]?.uri.fsPath ?? ''), env.workspace);
    assert.ok(isInside(env.workspace, env.root));
  });

  it('is isolated from the real home folder and the real Claude Code configuration', () => {
    assert.ok(isInside(env.root, os.tmpdir()), 'the test root lies inside the temp folder');
    assert.equal(canonical(os.homedir()), env.home, 'HOME is the temporary home');
    assert.ok(isInside(env.home, env.root));
    assert.equal(canonical(api.services.platform.paths.homeDir()), env.home);
    assert.equal(
      canonical(api.services.dataRoot),
      path.join(env.home, '.agent-workspace-manager'),
      'the registry and the backups live in the temporary home',
    );
    assert.equal(
      canonical(api.services.platform.defaultAccountsRoot()),
      path.join(env.home, '.claude-clients'),
    );
    assert.equal(
      canonical(api.services.platform.defaultClaudeConfigDir()),
      path.join(env.home, '.claude'),
    );

    const inherited = process.env[CONFIG_DIR_VARIABLE];
    assert.ok(
      inherited !== undefined && inherited !== '',
      'CLAUDE_CONFIG_DIR is set for the instance',
    );
    assert.ok(isInside(inherited, env.root), 'CLAUDE_CONFIG_DIR is a folder of the test root');
  });

  it('inherited no session marker, credential or provider variable', () => {
    const forbidden = [
      ...NESTED_SESSION_MARKERS,
      ...CREDENTIAL_OVERRIDE_VARIABLES,
      ...PROVIDER_OVERRIDE_VARIABLES,
      SECURE_STORAGE_VARIABLE,
    ];
    const present = forbidden.filter((name) => process.env[name] !== undefined);
    assert.deepEqual(present, []);
    const unexpected = Object.keys(process.env).filter(
      (name) => /^(CLAUDE|ANTHROPIC)/i.test(name) && name !== CONFIG_DIR_VARIABLE,
    );
    assert.deepEqual(unexpected, [], 'only CLAUDE_CONFIG_DIR (a temporary folder) is inherited');
  });

  it('never runs next to the official Claude Code extension', () => {
    assert.equal(vscode.extensions.getExtension(OFFICIAL_EXTENSION_ID), undefined);
    assert.equal(api.services.windowAccount.state().panel.source, 'unavailable');
  });

  it('uses the fake Claude Code CLI named by the machine-scoped setting', async () => {
    const configured = api.services.settings.current().claudeExecutablePath;
    assert.ok(configured, 'claude.executablePath is set in the user settings');
    assert.equal(canonical(configured), env.fakeClaude);

    const installation = await api.services.runtime.current();
    assert.equal(installation.selectionReason, 'setting');
    assert.ok(installation.selected, 'an executable is selected');
    assert.equal(canonical(installation.selected.path), env.fakeClaude);
    assert.equal(installation.selected.errorCode, undefined);
    assert.equal(installation.selected.version?.raw, '2.1.334 (Claude Code)');

    const allowed = new Set([env.fakeClaude, ...env.reachableClaude]);
    const others = installation.candidates
      .map((candidate) => canonical(candidate.path))
      .filter((candidate) => !allowed.has(candidate));
    assert.deepEqual(others, [], 'no executable outside the fixture was discovered');

    const capabilities = await api.services.runtime.capabilities();
    assert.equal(capabilities?.authSubcommands, true);
    assert.equal(capabilities?.safeAuthStatus, true);
  });

  it('registers every command id', async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = Object.values(COMMANDS).filter((id) => !registered.has(id));
    assert.deepEqual(missing, []);
  });

  it('registers exactly the commands the manifest contributes', () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    const contributed = [...contributedCommands(extension?.packageJSON)].sort();
    assert.ok(contributed.length > 0);
    assert.deepEqual(contributed, [...Object.values(COMMANDS)].sort());
  });

  it('opens the view container and focuses each of its views', async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    const openContainer = `workbench.view.extension.${VIEW_CONTAINER}`;
    assert.ok(registered.has(openContainer), `${openContainer} exists`);
    await vscode.commands.executeCommand(openContainer);
    for (const view of Object.values(VIEWS)) {
      const focus = `${view}.focus`;
      assert.ok(registered.has(focus), `${focus} exists`);
      await vscode.commands.executeCommand(focus);
    }
  });
});
