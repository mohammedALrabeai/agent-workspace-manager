/**
 * One ordered journey of a new user, driven through the extension's commands in a real VS Code window:
 * import the default account, add an account, verify it with the (fake) Claude Code CLI, assign it to
 * the workspace, select it for the window, open Claude Code in a terminal and run the diagnostics.
 *
 * Commands get the small automation arguments other extensions may pass; quick picks and input boxes
 * are answered like a user pressing Enter. Modal confirmations are never answered: VS Code refuses to
 * show them while tests run, so every flow that needs one must end without having changed anything.
 * The steps build on each other (mocha runs them in order; a failed step fails the later ones).
 */
import * as assert from 'node:assert/strict';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

import {
  CONFIG_DIR_VARIABLE,
  NESTED_SESSION_MARKERS,
} from '../../src/adapters/claude/cli/environment';
import type { AccountView } from '../../src/modules/accounts/types';
import { COMMANDS } from '../../src/shared/ids';
import {
  activateExtension,
  canonical,
  isInside,
  pressEnterOnPrompts,
  readFakeInvocations,
  readRegistryFile,
  recordMessages,
  runCommand,
  testEnvironment,
  waitFor,
  watchTerminals,
  type ExtensionTestApi,
  type TestEnvironment,
} from './support/harness';

const CLIENT_LABEL = 'Client A';
/** Identity the fake CLI reports for "Client A" once it is signed in (synthetic). */
const CLIENT_IDENTITY = {
  email: 'client-a@example.com',
  orgId: '00000000-0000-4000-8000-00000000000a',
  orgName: 'Client A Organization',
};

describe('journey: accounts, workspace and terminal', () => {
  let api: ExtensionTestApi;
  let env: TestEnvironment;
  let clientId: string;

  before(async () => {
    env = testEnvironment();
    api = await activateExtension();
  });

  async function accounts(): Promise<readonly AccountView[]> {
    return api.services.accounts.list();
  }

  async function client(): Promise<AccountView> {
    assert.ok(clientId, `the account "${CLIENT_LABEL}" was added by an earlier step`);
    return api.services.accounts.get(clientId);
  }

  it('starts without accounts, bindings or a window account', async () => {
    assert.deepEqual(await accounts(), []);
    assert.deepEqual(await api.services.bindings.list(api.services.workspace.describe()), []);
    const state = api.services.windowAccount.state();
    assert.equal(state.phase, 'no-account');
    assert.equal(state.selectedAccountId, undefined);
  });

  it('does not import a folder named by an argument without the confirmation', async () => {
    const messages = recordMessages();
    try {
      await runCommand(COMMANDS.accountsImport, {
        default: true,
        label: 'Unconfirmed import',
        rememberIdentity: false,
      });
    } finally {
      messages.dispose();
    }
    assert.ok(
      messages.shown.some((message) => message.modal),
      'the import asked for a modal confirmation',
    );
    assert.deepEqual(await accounts(), [], 'nothing was imported without the confirmation');
  });

  it('imports the default account through the import picker', async () => {
    const user = pressEnterOnPrompts();
    try {
      await runCommand(COMMANDS.accountsImport);
    } finally {
      user.dispose();
    }
    assert.deepEqual(
      user.prompts.map((prompt) => prompt.kind),
      ['pick', 'input', 'pick'],
      'folder picker, account name, identity question',
    );
    const [source, label, remember] = user.prompts;
    assert.deepEqual(
      (source?.result as { value?: unknown } | undefined)?.value,
      { kind: 'folder', configDir: { kind: 'default' } },
      'the default account is the first choice of the picker',
    );
    assert.equal(typeof label?.result, 'string');
    assert.equal(typeof (remember?.result as { value?: unknown } | undefined)?.value, 'boolean');

    const listed = await accounts();
    assert.equal(listed.length, 1);
    const imported = listed[0];
    assert.ok(imported);
    assert.deepEqual(imported.record.configDir, { kind: 'default' });
    assert.equal(imported.record.label, label?.result);
    assert.equal(imported.record.managedDirectory, false, 'an imported folder is never managed');
    assert.equal(canonical(imported.configDirPath), path.join(env.home, '.claude'));
    assert.equal(imported.health, 'unknown', 'importing does not run the CLI');
  });

  it(`adds the account "${CLIENT_LABEL}" with a managed folder in the temporary home`, async () => {
    await runCommand(COMMANDS.accountsAdd, {
      label: CLIENT_LABEL,
      color: 'blue',
      rememberIdentity: false,
      signIn: false,
    });

    const listed = await accounts();
    assert.deepEqual(
      listed.map((view) => view.record.label).sort(),
      [
        CLIENT_LABEL,
        listed.find((view) => view.record.configDir.kind === 'default')?.record.label,
      ].sort(),
    );
    const added = listed.find((view) => view.record.label === CLIENT_LABEL);
    assert.ok(added, `"${CLIENT_LABEL}" is listed`);
    clientId = added.record.id;

    assert.equal(added.record.color, 'blue');
    assert.equal(added.record.rememberIdentity, false);
    assert.equal(added.record.managedDirectory, true);
    assert.equal(added.record.configDir.kind, 'custom');
    assert.equal(added.directoryExists, true);
    const accountsRoot = path.join(env.home, '.claude-clients');
    assert.ok(
      isInside(added.configDirPath, accountsRoot),
      'the managed folder lies in ~/.claude-clients of the temporary home',
    );
    assert.ok(statSync(added.configDirPath).isDirectory());
    if (process.platform !== 'win32') {
      assert.equal(statSync(added.configDirPath).mode & 0o777, 0o700, 'owner-only folder');
    }
    assert.equal(added.health, 'unknown', 'adding does not run the CLI');
  });

  it('created nothing outside the test root', async () => {
    assert.equal(canonical(os.homedir()), env.home);
    for (const view of await accounts()) {
      assert.ok(
        isInside(view.configDirPath, env.root),
        `${view.record.label} lies in the test root`,
      );
    }
    assert.ok(isInside(api.services.dataRoot, env.home));
    const registry = readRegistryFile(env.home);
    assert.ok(registry, 'the registry file exists in the temporary home');
    assert.ok(isInside(registry.path, env.home));
    const stored = JSON.parse(registry.text) as { accounts: Array<{ id: string; label: string }> };
    assert.ok(stored.accounts.some((account) => account.id === clientId));
  });

  it('verifies the account through the CLI: signed out at first', async () => {
    const before = await client();
    const messages = recordMessages();
    try {
      await runCommand(COMMANDS.accountsVerify, { accountId: clientId });
    } finally {
      messages.dispose();
    }
    const view = await client();
    assert.equal(view.lastVerification?.outcome, 'unauthenticated');
    assert.equal(view.health, 'disconnected');
    assert.equal(view.identity, undefined);
    assert.deepEqual(
      messages.shown.map((message) => message.level),
      ['warning'],
      'one warning tells the user that the account is signed out',
    );

    const invocations = readFakeInvocations(before.configDirPath);
    const status = invocations.filter((invocation) => invocation.argv[0] === 'auth');
    assert.equal(status.length, 1, 'the CLI ran once for the verification');
    assert.deepEqual(status[0]?.argv.slice(0, 2), ['auth', 'status']);
    assert.equal(
      status[0]?.configDir,
      before.record.configDir.kind === 'custom' ? before.record.configDir.path : null,
    );
  });

  it('verifies the account through the CLI: authenticated with the expected identity', async () => {
    const view = await client();
    // What `claude auth login` would leave behind, in the fake CLI's format (see fake-claude.mjs).
    writeFileSync(
      path.join(view.configDirPath, 'fake-auth.json'),
      `${JSON.stringify({ loggedIn: true, ...CLIENT_IDENTITY, subscriptionType: 'max', authMethod: 'claude.ai' }, null, 2)}\n`,
      { mode: 0o600 },
    );

    const messages = recordMessages();
    try {
      await runCommand(COMMANDS.accountsVerify, { accountId: clientId });
    } finally {
      messages.dispose();
    }

    const verified = await client();
    assert.equal(verified.lastVerification?.outcome, 'authenticated');
    assert.equal(verified.health, 'connected');
    assert.deepEqual(verified.identity, CLIENT_IDENTITY);
    assert.equal(verified.lastVerification?.subscriptionType, 'max');
    assert.equal(verified.lastVerification?.cliVersion, '2.1.334');
    assert.deepEqual(
      messages.shown.map((message) => message.level),
      ['information'],
    );

    // The identity was not to be remembered: it is known in memory, never written to the registry.
    const registry = readRegistryFile(env.home);
    assert.ok(registry);
    assert.equal(registry.text.includes(CLIENT_IDENTITY.email), false);
    assert.equal(registry.text.includes(CLIENT_IDENTITY.orgName), false);
  });

  it('assigns the account to the workspace and persists the binding in the temporary home', async () => {
    await runCommand(COMMANDS.workspacesAssign, { accountId: clientId });

    const bindings = await api.services.bindings.list(api.services.workspace.describe());
    assert.equal(bindings.length, 1);
    const binding = bindings[0];
    assert.ok(binding);
    assert.equal(binding.record.accountId, clientId);
    assert.equal(binding.accountLabel, CLIENT_LABEL);
    assert.equal(binding.isCurrent, true);
    assert.equal(binding.pathExists, true);
    assert.equal(binding.record.kind, 'folder');
    assert.equal(canonical(binding.record.path), env.workspace);

    const registry = readRegistryFile(env.home);
    assert.ok(registry, 'registry.json exists');
    assert.equal(
      canonical(registry.path),
      path.join(env.home, '.agent-workspace-manager', 'registry.json'),
    );
    assert.ok(isInside(registry.path, env.home), 'the registry file lies in the temporary home');
    const stored = JSON.parse(registry.text) as {
      bindings: Array<{ id: string; accountId: string; path: string }>;
    };
    assert.deepEqual(
      stored.bindings.map((entry) => [entry.id, entry.accountId, canonical(entry.path)]),
      [[binding.record.id, clientId, env.workspace]],
    );
    // Bindings live in the local registry only: nothing is written into the project.
    assert.equal(existsSync(path.join(env.workspace, '.vscode')), false);

    const state = api.services.windowAccount.state();
    assert.equal(state.selectedAccountId, clientId);
    assert.equal(state.source, 'workspace-binding');
  });

  it('switches the window account on an explicit request', async () => {
    await runCommand(COMMANDS.switchAccount, { accountId: clientId });

    const state = api.services.windowAccount.state();
    assert.equal(state.selectedAccountId, clientId);
    assert.equal(state.selectedLabel, CLIENT_LABEL);
    assert.equal(state.source, 'manual');
    assert.equal(state.phase, 'active', 'the selection was verified with the CLI');
    const terminal = state.targets.find((target) => target.target === 'terminal');
    assert.equal(terminal?.verification, 'verified');
    assert.ok(state.verifiedAt, 'the time of the verification is known');
    // The official extension is not installed: its panel is never reported as switched.
    const panel = state.targets.find((target) => target.target === 'gui-profile');
    assert.equal(panel?.verification, 'not-applied');
  });

  it(`opens Claude Code in a terminal named "Claude Code · ${CLIENT_LABEL}"`, async () => {
    const view = await client();
    assert.equal(view.record.configDir.kind, 'custom');
    const configDir = view.record.configDir.kind === 'custom' ? view.record.configDir.path : '';
    const expectedName = `Claude Code · ${CLIENT_LABEL}`;
    const interactive = (): number =>
      readFakeInvocations(view.configDirPath).filter((invocation) => invocation.argv.length === 0)
        .length;
    const startsBefore = interactive();

    const terminals = watchTerminals();
    try {
      await runCommand(COMMANDS.openClaudeTerminal, { accountId: clientId });
      // The fake CLI ends at once, so the terminal may already be closed again: opened or still open.
      await waitFor(`the terminal "${expectedName}"`, () =>
        terminals.opened.includes(expectedName) ||
        vscode.window.terminals.some((terminal) => terminal.name === expectedName)
          ? true
          : undefined,
      );
    } finally {
      terminals.dispose();
    }

    assert.ok(existsSync(path.join(view.configDirPath, 'fake-invocations.log')));
    const started = await waitFor('the CLI to start in the terminal', () => {
      const runs = readFakeInvocations(view.configDirPath).filter(
        (invocation) => invocation.argv.length === 0,
      );
      return runs.length > startsBefore ? runs[runs.length - 1] : undefined;
    });
    assert.equal(started.configDir, configDir, 'the terminal runs with the account folder');
    assert.equal(canonical(started.cwd), env.workspace, 'the terminal starts in the workspace');
    assert.ok(started.claudeEnv.includes(CONFIG_DIR_VARIABLE));
    const markers = started.claudeEnv.filter((name) => NESTED_SESSION_MARKERS.includes(name));
    assert.deepEqual(markers, [], 'no marker of another Claude Code session reaches the terminal');
  });

  it('runs the diagnostics and shows the report', async () => {
    const statusRuns = async (): Promise<number> =>
      readFakeInvocations((await client()).configDirPath).filter(
        (invocation) => invocation.argv[0] === 'auth',
      ).length;
    const statusRunsBefore = await statusRuns();

    await runCommand(COMMANDS.diagnosticsRun);

    const report = api.views.getDiagnosticsReport();
    assert.ok(report, 'the Diagnostics view holds a report');
    assert.equal(report.extensionVersion, api.services.extensionVersion);
    assert.equal(report.vscodeVersion, vscode.version);
    assert.equal(report.platform.split(' ')[0], process.platform);
    assert.ok(report.checks.length > 0);
    const byId = new Map(report.checks.map((check) => [check.id, check]));
    assert.equal(byId.get('cli.found')?.severity, 'ok');
    assert.equal(byId.get('cli.selected')?.severity, 'ok');
    assert.equal(byId.get('cli.selected')?.params.selection, 'setting');
    // The instance inherits a (temporary) CLAUDE_CONFIG_DIR: the diagnostics must point that out.
    assert.equal(byId.get('env.inherited-config-dir')?.severity, 'warning');
    // Running the checks does not verify accounts (that is an explicit second step).
    assert.equal(await statusRuns(), statusRunsBefore, 'the diagnostics did not run `auth status`');
  });

  it('does not remove an account without the confirmation', async () => {
    const before = (await accounts()).map((view) => view.record.id).sort();
    const messages = recordMessages();
    try {
      await runCommand(COMMANDS.accountsRemove, { accountId: clientId });
    } finally {
      messages.dispose();
    }
    assert.ok(
      messages.shown.some((message) => message.modal),
      'removing an account asked for a modal confirmation',
    );
    assert.deepEqual((await accounts()).map((view) => view.record.id).sort(), before);
    const view = await client();
    assert.equal(view.directoryExists, true);
    const bindings = await api.services.bindings.list(api.services.workspace.describe());
    assert.deepEqual(
      bindings.map((binding) => binding.record.accountId),
      [clientId],
    );
    assert.equal(api.services.windowAccount.state().selectedAccountId, clientId);
  });

  it('ran the CLI only inside the test root', async () => {
    const folders = [
      ...(await accounts()).map((view) => view.configDirPath),
      path.join(api.services.dataRoot, 'probe'),
    ];
    for (const folder of folders) {
      for (const invocation of readFakeInvocations(folder)) {
        if (invocation.configDir !== null) {
          assert.ok(isInside(invocation.configDir, env.root), `config folder of ${folder}`);
        }
        assert.ok(isInside(invocation.cwd, env.root), `working folder of ${folder}`);
      }
    }
    const probes = readFakeInvocations(path.join(api.services.dataRoot, 'probe'));
    assert.ok(probes.length > 0, 'the version probe ran against the probe folder');
    assert.ok(probes.every((invocation) => invocation.argv.join(' ') === '--version'));
  });
});
