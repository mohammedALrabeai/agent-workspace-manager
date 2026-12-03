import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_AUTH_MACHINE,
  WINDOW_ACCOUNT_MACHINE,
  canBeActive,
  reachableStates,
  transition,
  type AccountAuthEvent,
  type AccountAuthState,
  type WindowAccountEvent,
  type WindowAccountPhase,
} from '../../../src/domain/state-machines';

const AUTH_EVENTS: AccountAuthEvent[] = [
  { type: 'VERIFY_STARTED' },
  { type: 'VERIFIED_AUTHENTICATED' },
  { type: 'VERIFIED_UNAUTHENTICATED' },
  { type: 'VERIFIED_MISMATCH' },
  { type: 'VERIFY_FAILED' },
  { type: 'LOGIN_STARTED' },
  { type: 'LOGIN_FINISHED' },
  { type: 'LOGIN_CANCELLED' },
  { type: 'LOGIN_FAILED' },
  { type: 'EXPIRY_DETECTED' },
  { type: 'RESET' },
];

const WINDOW_EVENTS: WindowAccountEvent[] = [
  { type: 'SELECT' },
  { type: 'CLEAR' },
  { type: 'APPLIED', needsReload: true },
  { type: 'APPLIED', needsReload: false },
  { type: 'APPLY_FAILED' },
  { type: 'RELOADED' },
  { type: 'VERIFIED' },
  { type: 'VERIFICATION_FAILED' },
  { type: 'CONFLICT_DETECTED' },
  { type: 'CONFLICT_RESOLVED' },
  { type: 'ACCOUNT_CHANGED' },
];

function run<S extends string, E extends { type: string }>(
  def: { initial: S } & Parameters<typeof transition<S, E>>[0],
  events: E[],
): S {
  let state = def.initial;
  for (const e of events) {
    const r = transition(def, state, e);
    if (!r.ok) throw new Error(`illegal ${e.type} from ${state}`);
    state = r.to;
  }
  return state;
}

describe('account authentication machine', () => {
  it('follows the happy login path to connected', () => {
    const end = run<AccountAuthState, AccountAuthEvent>(ACCOUNT_AUTH_MACHINE, [
      { type: 'VERIFY_STARTED' },
      { type: 'VERIFIED_UNAUTHENTICATED' },
      { type: 'LOGIN_STARTED' },
      { type: 'LOGIN_FINISHED' },
      { type: 'VERIFIED_AUTHENTICATED' },
    ]);
    expect(end).toBe('connected');
  });

  it('a finished login is never treated as success without verification', () => {
    const r = transition(ACCOUNT_AUTH_MACHINE, 'authenticating', { type: 'LOGIN_FINISHED' });
    expect(r).toMatchObject({ ok: true, to: 'verifying' });
  });

  it('cancelled login returns to disconnected and failed login to error', () => {
    expect(
      transition(ACCOUNT_AUTH_MACHINE, 'authenticating', { type: 'LOGIN_CANCELLED' }),
    ).toMatchObject({ to: 'disconnected' });
    expect(
      transition(ACCOUNT_AUTH_MACHINE, 'authenticating', { type: 'LOGIN_FAILED' }),
    ).toMatchObject({ to: 'error' });
  });

  it('detects mismatch and expiry', () => {
    expect(
      transition(ACCOUNT_AUTH_MACHINE, 'verifying', { type: 'VERIFIED_MISMATCH' }),
    ).toMatchObject({ to: 'mismatch' });
    expect(
      transition(ACCOUNT_AUTH_MACHINE, 'connected', { type: 'EXPIRY_DETECTED' }),
    ).toMatchObject({ to: 'expired' });
  });

  it('reports (does not throw on) illegal transitions', () => {
    const r = transition(ACCOUNT_AUTH_MACHINE, 'disconnected', { type: 'VERIFIED_AUTHENTICATED' });
    expect(r).toEqual({ ok: false, from: 'disconnected', event: 'VERIFIED_AUTHENTICATED' });
  });

  it('every state can be re-verified, can start a login and can be reset (no dead ends)', () => {
    const states = Object.keys(ACCOUNT_AUTH_MACHINE.transitions) as AccountAuthState[];
    for (const s of states) {
      expect(transition(ACCOUNT_AUTH_MACHINE, s, { type: 'VERIFY_STARTED' })).toMatchObject({
        ok: true,
        to: 'verifying',
      });
      expect(transition(ACCOUNT_AUTH_MACHINE, s, { type: 'LOGIN_STARTED' })).toMatchObject({
        ok: true,
        to: 'authenticating',
      });
      expect(transition(ACCOUNT_AUTH_MACHINE, s, { type: 'RESET' })).toMatchObject({
        ok: true,
        to: 'unknown',
      });
      expect(reachableStates(ACCOUNT_AUTH_MACHINE, s, AUTH_EVENTS).size).toBe(states.length);
    }
  });
});

describe('window account machine', () => {
  it('requires verification before becoming active', () => {
    const end = run<WindowAccountPhase, WindowAccountEvent>(WINDOW_ACCOUNT_MACHINE, [
      { type: 'SELECT' },
      { type: 'APPLIED', needsReload: false },
    ]);
    expect(end).toBe('verification-required');
    expect(transition(WINDOW_ACCOUNT_MACHINE, end, { type: 'VERIFIED' })).toMatchObject({
      to: 'active',
    });
  });

  it('routes through reload-required when the target needs a reload', () => {
    const end = run<WindowAccountPhase, WindowAccountEvent>(WINDOW_ACCOUNT_MACHINE, [
      { type: 'SELECT' },
      { type: 'APPLIED', needsReload: true },
      { type: 'RELOADED' },
      { type: 'VERIFIED' },
    ]);
    expect(end).toBe('active');
  });

  it('cannot jump from switching straight to active', () => {
    expect(transition(WINDOW_ACCOUNT_MACHINE, 'switching', { type: 'VERIFIED' }).ok).toBe(false);
    expect(transition(WINDOW_ACCOUNT_MACHINE, 'no-account', { type: 'VERIFIED' }).ok).toBe(false);
    expect(transition(WINDOW_ACCOUNT_MACHINE, 'reload-required', { type: 'VERIFIED' }).ok).toBe(
      false,
    );
  });

  it('failed apply ends in error and conflicts need explicit resolution', () => {
    expect(transition(WINDOW_ACCOUNT_MACHINE, 'switching', { type: 'APPLY_FAILED' })).toMatchObject(
      { to: 'error' },
    );
    expect(
      transition(WINDOW_ACCOUNT_MACHINE, 'active', { type: 'CONFLICT_DETECTED' }),
    ).toMatchObject({ to: 'conflict' });
    expect(transition(WINDOW_ACCOUNT_MACHINE, 'conflict', { type: 'VERIFIED' }).ok).toBe(false);
    expect(
      transition(WINDOW_ACCOUNT_MACHINE, 'conflict', { type: 'CONFLICT_RESOLVED' }),
    ).toMatchObject({ to: 'verification-required' });
  });

  it('an account change on an active window demands re-verification', () => {
    expect(transition(WINDOW_ACCOUNT_MACHINE, 'active', { type: 'ACCOUNT_CHANGED' })).toMatchObject(
      { to: 'verification-required' },
    );
  });

  it('every phase can select, clear and detect conflicts (no dead ends)', () => {
    const phases = Object.keys(WINDOW_ACCOUNT_MACHINE.transitions) as WindowAccountPhase[];
    for (const p of phases) {
      expect(transition(WINDOW_ACCOUNT_MACHINE, p, { type: 'SELECT' })).toMatchObject({
        to: 'switching',
      });
      expect(transition(WINDOW_ACCOUNT_MACHINE, p, { type: 'CLEAR' })).toMatchObject({
        to: 'no-account',
      });
      expect(reachableStates(WINDOW_ACCOUNT_MACHINE, p, WINDOW_EVENTS).size).toBe(phases.length);
    }
  });
});

describe('canBeActive (selected vs verified)', () => {
  it('requires a verified terminal target', () => {
    expect(canBeActive([{ target: 'terminal', verification: 'verified' }])).toBe(true);
    expect(canBeActive([{ target: 'terminal', verification: 'unverified' }])).toBe(false);
  });

  it('never treats GUI targets as verification evidence', () => {
    expect(canBeActive([{ target: 'gui-profile', verification: 'verified' }])).toBe(false);
  });
});
