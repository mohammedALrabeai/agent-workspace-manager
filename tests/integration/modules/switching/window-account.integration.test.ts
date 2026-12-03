/**
 * Window account end to end on the real file system: RegistryAccountService (account folders created
 * under the temp home), RegistryWorkspaceBindingService (canonical workspace keys), FileRegistryStore and
 * FilePresenceStore in the temp data root. The CLI is the shared ScriptedAuthStatusRunner.
 */
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createRealEnvironment,
  T0,
  WINDOW_ID,
  type RealEnvironment,
} from './support/real-environment';

let env: RealEnvironment;

beforeEach(async () => {
  env = await createRealEnvironment();
});

afterEach(async () => {
  await env.dispose();
});

function presenceFile(): string {
  return path.join(env.dataRoot, 'windows', `${WINDOW_ID}.json`);
}

describe('window account on the real file system', () => {
  it('applies the bound account, verifies it, publishes presence and withdraws it on dispose', async () => {
    const clientA = await env.accounts.add({ label: 'Client A', rememberIdentity: false });
    const app = env.folder('client-app');
    const binding = await env.bindings.assign(app, clientA.id);
    env.workspace.change(app);
    const service = env.windowService();

    const opened = await service.initialize();
    expect(opened).toMatchObject({
      phase: 'verification-required',
      selectedAccountId: clientA.id,
      source: 'workspace-binding',
    });
    if (clientA.configDir.kind !== 'custom') throw new Error('expected a managed folder');
    expect(env.terminal.windowEnvironment).toEqual({
      vars: { CLAUDE_CONFIG_DIR: clientA.configDir.path },
      description: "Agent Workspace Manager: account 'Client A' for this window",
    });

    await service.settled();
    const record = JSON.parse(readFileSync(presenceFile(), 'utf8')) as Record<string, unknown>;
    expect(record).toEqual({
      windowId: WINDOW_ID,
      pid: process.pid,
      workspaceKey: binding.workspaceKey,
      selectedAccountId: clientA.id,
      appliedTargets: ['terminal'],
      updatedAt: T0,
    });

    env.authStatus.signedIn(clientA.configDir.path, { email: 'client-a@example.com' });
    const verified = await service.verify();
    expect(verified.phase).toBe('active');
    expect(verified.verifiedAt).toBe(T0);
    expect(env.authStatus.calls.map((call) => call.account)).toEqual([clientA.configDir]);
    const stored = JSON.parse(readFileSync(env.registry.filePath, 'utf8')) as {
      accounts: Array<{ id: string; lastVerification?: { outcome: string } }>;
    };
    expect(
      stored.accounts.find((account) => account.id === clientA.id)?.lastVerification?.outcome,
    ).toBe('authenticated');

    service.dispose();
    await service.settled();
    expect(existsSync(presenceFile())).toBe(false);
  });

  it('reuses the recorded verification when the window is opened again (no CLI)', async () => {
    const clientA = await env.accounts.add({ label: 'Client A', rememberIdentity: false });
    if (clientA.configDir.kind !== 'custom') throw new Error('expected a managed folder');
    env.authStatus.signedIn(clientA.configDir.path, { email: 'client-a@example.com' });
    await env.accounts.verify(clientA.id, { reason: 'user' });
    const app = env.folder('client-app');
    await env.bindings.assign(app, clientA.id);
    env.workspace.change(app);
    const calls = env.authStatus.calls.length;
    const state = await env.windowService().initialize();
    expect(state.phase).toBe('active');
    expect(env.authStatus.calls).toHaveLength(calls);
  });

  it('follows a binding changed by another window once the registry file changes', async () => {
    const clientA = await env.accounts.add({ label: 'Client A', rememberIdentity: false });
    const clientB = await env.accounts.add({ label: 'Client B', rememberIdentity: false });
    const app = env.folder('client-app');
    const binding = await env.bindings.assign(app, clientA.id);
    env.workspace.change(app);
    const service = env.windowService();
    await service.initialize();

    const other = env.otherWindowRegistry();
    await other.update((doc) => ({
      ...doc,
      bindings: doc.bindings.map((b) =>
        b.id === binding.id ? { ...b, accountId: clientB.id } : b,
      ),
    }));
    await env.registry.checkForChanges();
    const state = await service.refresh();
    expect(state).toMatchObject({ selectedAccountId: clientB.id, source: 'workspace-binding' });
    if (clientB.configDir.kind !== 'custom') throw new Error('expected a managed folder');
    expect(env.terminal.windowEnvironment?.vars).toEqual({
      CLAUDE_CONFIG_DIR: clientB.configDir.path,
    });
  });

  it('never falls back when the bound account was removed in another window', async () => {
    const clientA = await env.accounts.add({ label: 'Client A', rememberIdentity: false });
    const personal = await env.accounts.import({
      label: 'Personal',
      configDir: { kind: 'default' },
      rememberIdentity: false,
    });
    await env.accounts.setDefault(personal.id);
    const app = env.folder('client-app');
    await env.bindings.assign(app, clientA.id);
    env.workspace.change(app);
    const service = env.windowService();
    await service.initialize();

    const other = env.otherWindowRegistry();
    await other.update((doc) => ({
      ...doc,
      accounts: doc.accounts.filter((account) => account.id !== clientA.id),
    }));
    await env.registry.checkForChanges();
    const state = await service.refresh();
    expect(state.phase).toBe('error');
    expect(state.selectedAccountId).toBeUndefined();
    expect(state.targets[0]?.errorCode).toBe('AWM-CFG-007');
    expect(env.terminal.windowEnvironment).toBeUndefined();
  });

  it('launches with the exact imported spelling (a linked folder is not re-spelled)', async () => {
    const real = path.join(env.home, 'real-account');
    await env.fs.mkdirp(real);
    const link = path.join(env.home, 'linked-account');
    symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    const linked = await env.accounts.import({
      label: 'Linked',
      configDir: { kind: 'custom', path: link },
      rememberIdentity: false,
    });
    const service = env.windowService();
    await service.initialize();
    env.authStatus.signedIn(link, { email: 'linked@example.com' });
    const state = await service.select(linked.id, 'manual');
    expect(state.phase).toBe('active');
    expect(env.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: link });
  });

  it('blocks the default account in terminals while the VS Code process inherited CLAUDE_CONFIG_DIR', async () => {
    await env.dispose();
    env = await createRealEnvironment({ CLAUDE_CONFIG_DIR: '/inherited/elsewhere' });
    const personal = await env.accounts.import({
      label: 'Personal',
      configDir: { kind: 'default' },
      rememberIdentity: false,
    });
    const service = env.windowService();
    await service.initialize();
    const state = await service.select(personal.id, 'manual');
    expect(state.phase).toBe('conflict');
    expect(state.conflicts).toContainEqual({
      kind: 'default-not-representable',
      subject: 'CLAUDE_CONFIG_DIR',
    });
    expect(env.authStatus.calls).toEqual([]);
    expect(env.terminal.windowEnvironment).toBeUndefined();
  });
});
