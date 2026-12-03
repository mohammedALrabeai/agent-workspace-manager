import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AwmError } from '../../../../src/core/errors';
import type { VerificationRecord } from '../../../../src/domain/account';
import type {
  DefaultWindowAccountService,
  SelectionSource,
  WindowAccountState,
} from '../../../../src/modules/switching';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ACCOUNT_DEFAULT,
  accountRecord,
  binding,
  createHarness,
  deferred,
  flush,
  folderOf,
  signedOut,
  T0,
  verified,
  type HarnessOptions,
  type SwitchingHarness,
} from './support/switching-harness';

const A_DIR = folderOf('linux', 'client-a');
const B_DIR = folderOf('linux', 'client-b');
const UNKNOWN = '00000000-0000-4000-8000-00000000dead';

let h: SwitchingHarness;
let service: DefaultWindowAccountService;

function setup(options: HarnessOptions = {}): void {
  h = createHarness({
    accounts: [
      accountRecord(ACCOUNT_A, 'Client A', { kind: 'custom', path: A_DIR }),
      accountRecord(ACCOUNT_B, 'Client B', { kind: 'custom', path: B_DIR }),
      accountRecord(ACCOUNT_DEFAULT, 'Personal', { kind: 'default' }),
    ],
    ...options,
  });
  service = h.windowService();
}

beforeEach(() => setup());

afterEach(() => service.dispose());

async function rejection(promise: Promise<unknown>): Promise<AwmError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AwmError);
  return error as AwmError;
}

/** Selects A (manual) and verifies it successfully. */
async function activeOnA(): Promise<WindowAccountState> {
  await service.initialize();
  h.accounts.script(ACCOUNT_A, verified(T0));
  return service.select(ACCOUNT_A, 'manual');
}

describe('select', () => {
  it('applies the terminal environment, verifies (reason switch) and becomes active', async () => {
    await service.initialize();
    h.accounts.script(ACCOUNT_A, verified(T0));
    const phases: string[] = [];
    service.onDidChange((state) => phases.push(state.phase));
    const state = await service.select(ACCOUNT_A, 'manual');
    expect(phases).toEqual(['verification-required', 'active']);
    expect(state).toMatchObject({
      phase: 'active',
      selectedAccountId: ACCOUNT_A,
      source: 'manual',
      selectedLabel: 'Client A',
      verifiedAt: T0,
    });
    expect(state.targets[0]).toEqual({ target: 'terminal', verification: 'verified', at: T0 });
    expect(h.accounts.verifyCalls).toEqual([{ id: ACCOUNT_A, reason: 'switch' }]);
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: A_DIR });
  });

  it('shows a failed verification with its error code', async () => {
    await service.initialize();
    h.accounts.script(ACCOUNT_A, signedOut(T0));
    const state = await service.select(ACCOUNT_A, 'manual');
    expect(state.phase).toBe('error');
    expect(state.targets[0]).toEqual({
      target: 'terminal',
      verification: 'failed',
      at: T0,
      errorCode: 'AWM-AUTH-001',
    });
    expect(state.verifiedAt).toBeUndefined();
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: A_DIR });
  });

  it.each([
    ['expired', 'AWM-AUTH-009'],
    ['mismatch', 'AWM-AUTH-002'],
    ['unsupported-auth', 'AWM-AUTH-006'],
    ['env-override', 'AWM-AUTH-007'],
    ['missing-directory', 'AWM-CFG-001'],
    ['error', 'AWM-INT-001'],
  ] as const)('maps an outcome %s recorded without a code to %s', async (outcome, code) => {
    await service.initialize();
    h.accounts.script(ACCOUNT_A, { at: T0, outcome } satisfies VerificationRecord);
    const state = await service.select(ACCOUNT_A, 'manual');
    expect(state.targets[0]?.errorCode).toBe(code);
  });

  it('shows a verification that could not run as an error', async () => {
    await service.initialize();
    h.accounts.script(ACCOUNT_A, new AwmError('AWM-PROC-002'));
    const state = await service.select(ACCOUNT_A, 'manual');
    expect(state.phase).toBe('error');
    expect(state.targets[0]).toMatchObject({ verification: 'failed', errorCode: 'AWM-PROC-002' });
    expect(h.logText()).toContain('could not be verified');
  });

  it('is refused in Restricted Mode without touching anything', async () => {
    await service.initialize();
    h.trusted = false;
    expect((await rejection(service.select(ACCOUNT_A, 'manual'))).code).toBe('AWM-PERM-002');
    expect(service.state().phase).toBe('no-account');
    expect(h.terminal.windowEnvironment).toBeUndefined();
    expect(h.accounts.verifyCalls).toEqual([]);
  });

  it('is refused in remote and web windows (AWM-CMP-005)', async () => {
    setup({ environment: { remoteName: 'dev-container' } });
    expect((await rejection(service.select(ACCOUNT_A, 'manual'))).code).toBe('AWM-CMP-005');
  });

  it('validates the source and the account before changing state', async () => {
    await service.initialize();
    const source = 'automatic' as unknown as SelectionSource;
    expect((await rejection(service.select(ACCOUNT_A, source))).code).toBe('AWM-VAL-001');
    expect((await rejection(service.select(UNKNOWN, 'manual'))).code).toBe('AWM-CFG-006');
    await h.registry.update((doc) => ({
      ...doc,
      accounts: [
        ...doc.accounts,
        accountRecord('00000000-0000-4000-8000-0000000000c3', 'Bad', { kind: 'custom', path: '' }),
      ],
    }));
    expect(
      await rejection(service.select('00000000-0000-4000-8000-0000000000c3', 'manual')),
    ).toMatchObject({
      code: 'AWM-CFG-002',
      details: { reason: 'empty' },
    });
    h.accounts.getFailure = new Error('registry exploded');
    expect((await rejection(service.select(ACCOUNT_A, 'manual'))).code).toBe('AWM-INT-001');
    expect(service.state().phase).toBe('no-account');
    expect(h.accounts.verifyCalls).toEqual([]);
  });

  it('rolls back the terminal environment when it cannot be applied (APPLY_FAILED)', async () => {
    await activeOnA();
    const original = h.terminal.setWindowTerminalEnvironment.bind(h.terminal);
    let calls = 0;
    h.terminal.setWindowTerminalEnvironment = (vars, description) => {
      calls++;
      if (calls === 1) throw new Error('collection unavailable');
      original(vars, description);
    };
    const error = await rejection(service.select(ACCOUNT_B, 'manual'));
    expect(error.code).toBe('AWM-INT-001');
    const state = service.state();
    expect(state.phase).toBe('error');
    expect(state).toMatchObject({ selectedAccountId: ACCOUNT_A, source: 'manual' });
    expect(state.targets[0]).toEqual({
      target: 'terminal',
      verification: 'unverified',
      errorCode: 'AWM-INT-001',
    });
    expect(h.terminal.windowEnvironment?.vars).toEqual({ CLAUDE_CONFIG_DIR: A_DIR });
    expect(h.accounts.verifyCalls.map((call) => call.id)).toEqual([ACCOUNT_A]);
    // The next refresh restores the previous, still verified, state.
    expect((await service.refresh()).phase).toBe('active');
  });

  it('logs a rollback that fails as well and leaves nothing selected when nothing was', async () => {
    await service.initialize();
    h.terminal.setWindowTerminalEnvironment = () => {
      throw new Error('collection unavailable');
    };
    h.terminal.clearWindowTerminalEnvironment = () => {
      throw new Error('collection unavailable');
    };
    expect((await rejection(service.select(ACCOUNT_A, 'manual'))).code).toBe('AWM-INT-001');
    expect(service.state()).toMatchObject({ phase: 'error' });
    expect(service.state().selectedAccountId).toBeUndefined();
    expect(service.state().targets[0]).toEqual({
      target: 'terminal',
      verification: 'not-applied',
      errorCode: 'AWM-INT-001',
    });
    expect(h.logText()).toContain('The previous terminal environment could not be restored');
  });

  it('does not verify while a conflict blocks the terminal target', async () => {
    setup({ hostEnv: { CLAUDE_CONFIG_DIR: '' } });
    await service.initialize();
    const state = await service.select(ACCOUNT_DEFAULT, 'manual');
    expect(state.phase).toBe('conflict');
    expect(state.targets[0]).toEqual({
      target: 'terminal',
      verification: 'not-applied',
      errorCode: 'AWM-CFG-003',
    });
    expect(state.conflicts).toContainEqual({
      kind: 'default-not-representable',
      subject: 'CLAUDE_CONFIG_DIR',
    });
    expect(h.accounts.verifyCalls).toEqual([]);
    expect(h.terminal.windowEnvironment).toBeUndefined();
  });

  it('selects the default account by clearing the terminal environment', async () => {
    await activeOnA();
    h.accounts.script(ACCOUNT_DEFAULT, verified(T0));
    const state = await service.select(ACCOUNT_DEFAULT, 'manual');
    expect(state.phase).toBe('active');
    expect(h.terminal.windowEnvironment).toBeUndefined();
    expect(state.targets[1]).toEqual({ target: 'gui-profile', verification: 'unverifiable' });
    expect(state.conflicts).toEqual([]);
  });

  it('discards the result of a verification that a newer selection superseded', async () => {
    await service.initialize();
    const held = deferred<VerificationRecord>();
    h.accounts.script(ACCOUNT_A, () => held.promise);
    h.accounts.script(ACCOUNT_B, verified(T0));
    const first = service.select(ACCOUNT_A, 'manual');
    await flush();
    const second = await service.select(ACCOUNT_B, 'manual');
    expect(second).toMatchObject({ phase: 'active', selectedAccountId: ACCOUNT_B });
    held.resolve(signedOut(T0));
    const late = await first;
    expect(late).toMatchObject({ phase: 'active', selectedAccountId: ACCOUNT_B });
    expect(service.state()).toBe(late);
  });

  it('keeps a manual selection pinned, while workspace-binding selections follow the binding', async () => {
    await activeOnA();
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_B), via: 'exact' };
    expect((await service.refresh()).selectedAccountId).toBe(ACCOUNT_A);
    h.accounts.script(ACCOUNT_A, verified(T0));
    await service.select(ACCOUNT_A, 'workspace-binding');
    const followed = await service.refresh();
    expect(followed).toMatchObject({ selectedAccountId: ACCOUNT_B, source: 'workspace-binding' });
  });
});

describe('verify', () => {
  it('does nothing without a selection', async () => {
    await service.initialize();
    const state = await service.verify();
    expect(state.phase).toBe('no-account');
    expect(h.accounts.verifyCalls).toEqual([]);
  });

  it('is refused in Restricted Mode', async () => {
    await activeOnA();
    h.trusted = false;
    expect((await rejection(service.verify())).code).toBe('AWM-PERM-002');
  });

  it('re-verifies after an error (reason user) and becomes active again', async () => {
    await service.initialize();
    h.accounts.script(ACCOUNT_A, signedOut(T0));
    expect((await service.select(ACCOUNT_A, 'manual')).phase).toBe('error');
    h.clock.advance(60_000);
    h.accounts.script(ACCOUNT_A, verified(h.clock.now().toISOString()));
    const state = await service.verify();
    expect(state.phase).toBe('active');
    expect(h.accounts.verifyCalls.at(-1)).toEqual({ id: ACCOUNT_A, reason: 'user' });
  });

  it('turns an active window into an error when the account signed out', async () => {
    await activeOnA();
    h.accounts.script(ACCOUNT_A, signedOut(T0));
    const state = await service.verify();
    expect(state.phase).toBe('error');
    expect(state.targets[0]?.verification).toBe('failed');
  });

  it('runs the CLI but cannot unblock a conflict', async () => {
    setup({ hostEnv: { CLAUDE_SECURESTORAGE_CONFIG_DIR: '/shared' } });
    await service.initialize();
    expect((await service.select(ACCOUNT_A, 'manual')).phase).toBe('conflict');
    h.accounts.script(ACCOUNT_A, verified(T0));
    const state = await service.verify();
    expect(h.accounts.verifyCalls).toEqual([{ id: ACCOUNT_A, reason: 'user' }]);
    expect(state.phase).toBe('conflict');
    expect(state.targets[0]?.errorCode).toBe('AWM-CFG-003');
  });
});

describe('verification results while a conflict blocks the terminal target', () => {
  it.each([
    ['a failure', () => signedOut(T0)],
    ['a stale success', () => verified('2026-11-01T00:00:00.000Z')],
  ])(
    'ignores %s (the machine rejects the event; the target stays blocked)',
    async (_label, result) => {
      setup({ hostEnv: { CLAUDE_SECURESTORAGE_CONFIG_DIR: '' } });
      await service.initialize();
      await service.select(ACCOUNT_A, 'manual');
      h.accounts.script(ACCOUNT_A, result());
      const state = await service.verify();
      expect(state.phase).toBe('conflict');
      expect(state.targets[0]).toEqual({
        target: 'terminal',
        verification: 'not-applied',
        errorCode: 'AWM-CFG-003',
      });
    },
  );

  it('logs the rejected transition', async () => {
    setup({ hostEnv: { CLAUDE_SECURESTORAGE_CONFIG_DIR: '/shared' } });
    await service.initialize();
    await service.select(ACCOUNT_A, 'manual');
    h.accounts.script(ACCOUNT_A, verified(T0));
    await service.verify();
    expect(h.logText()).toContain(
      'Ignored a window account event that is not valid in the current state',
    );
    expect(h.logText()).toContain('event=VERIFIED');
  });
});

describe('clear', () => {
  it('removes the selection and the terminal environment, and stays cleared on refresh', async () => {
    h.bindings.resolution = { status: 'bound', binding: binding(ACCOUNT_A), via: 'exact' };
    await service.initialize();
    expect(service.state().selectedAccountId).toBe(ACCOUNT_A);
    const state = await service.clear();
    expect(state).toMatchObject({ phase: 'no-account' });
    expect(state.selectedAccountId).toBeUndefined();
    expect(h.terminal.windowEnvironment).toBeUndefined();
    expect((await service.refresh()).phase).toBe('no-account');
    // An explicit selection afterwards is honoured again.
    h.accounts.script(ACCOUNT_B, verified(T0));
    expect((await service.select(ACCOUNT_B, 'manual')).selectedAccountId).toBe(ACCOUNT_B);
  });

  it('keeps the state when the terminal environment cannot be cleared', async () => {
    await activeOnA();
    h.terminal.clearWindowTerminalEnvironment = () => {
      throw Object.assign(new Error('denied'), { code: 'EPERM' });
    };
    expect((await rejection(service.clear())).code).toBe('AWM-PERM-001');
    expect(service.state()).toMatchObject({ phase: 'active', selectedAccountId: ACCOUNT_A });
  });

  it('works without a selection (idempotent)', async () => {
    await service.initialize();
    expect((await service.clear()).phase).toBe('no-account');
    expect((await service.clear()).phase).toBe('no-account');
  });
});
