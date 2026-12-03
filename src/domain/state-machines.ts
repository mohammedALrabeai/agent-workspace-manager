/**
 * Explicit state machines (spec §11). Pure and deterministic: no I/O, no timers.
 *
 *  - Account authentication machine: lifecycle of ONE account's sign-in as observed through the
 *    official CLI (`claude auth status` / `claude auth login`).
 *  - Window account machine: lifecycle of the account SELECTED for ONE VS Code window and of the
 *    evidence that the selection is really in effect. "Selected" and "verified" are distinct:
 *    the window is only `active` after a successful verification of the terminal/CLI target.
 *    The official GUI target can at best be "applied" (never "verified") because we cannot observe
 *    which account the official extension really uses. Mutating the extension host's environment
 *    (a per-window GUI mechanism) was rejected in ADR-0010.
 */

// ------------------------------------------------------------------------------------------------
// Generic machinery
// ------------------------------------------------------------------------------------------------

export interface MachineEvent {
  readonly type: string;
}

export type TransitionTable<S extends string, E extends MachineEvent> = {
  readonly [State in S]: {
    readonly [Type in E['type']]?: S | ((event: Extract<E, { type: Type }>) => S);
  };
};

export interface MachineDefinition<S extends string, E extends MachineEvent> {
  readonly name: string;
  readonly initial: S;
  readonly transitions: TransitionTable<S, E>;
}

export type TransitionResult<S extends string> =
  | { readonly ok: true; readonly from: S; readonly to: S; readonly changed: boolean }
  | { readonly ok: false; readonly from: S; readonly event: string };

/** Computes the next state; illegal transitions are reported (never thrown) so callers can log them. */
export function transition<S extends string, E extends MachineEvent>(
  def: MachineDefinition<S, E>,
  from: S,
  event: E,
): TransitionResult<S> {
  const row = def.transitions[from] as Partial<Record<string, S | ((e: E) => S)>>;
  const target = row[event.type];
  if (target === undefined) return { ok: false, from, event: event.type };
  const to = typeof target === 'function' ? target(event) : target;
  return { ok: true, from, to, changed: to !== from };
}

/** Lists every state reachable from `from` (used by tests to prove there are no dead ends). */
export function reachableStates<S extends string, E extends MachineEvent>(
  def: MachineDefinition<S, E>,
  from: S,
  sampleEvents: readonly E[],
): ReadonlySet<S> {
  const seen = new Set<S>([from]);
  const queue: S[] = [from];
  while (queue.length) {
    const state = queue.shift() as S;
    for (const event of sampleEvents) {
      const result = transition(def, state, event);
      if (result.ok && !seen.has(result.to)) {
        seen.add(result.to);
        queue.push(result.to);
      }
    }
  }
  return seen;
}

// ------------------------------------------------------------------------------------------------
// Account authentication machine
// ------------------------------------------------------------------------------------------------

export type AccountAuthState =
  | 'unknown'
  | 'verifying'
  | 'disconnected'
  | 'authenticating'
  | 'connected'
  | 'expired'
  | 'mismatch'
  | 'error';

export type AccountAuthEvent =
  | { readonly type: 'VERIFY_STARTED' }
  | { readonly type: 'VERIFIED_AUTHENTICATED' }
  | { readonly type: 'VERIFIED_UNAUTHENTICATED' }
  | { readonly type: 'VERIFIED_MISMATCH' }
  | { readonly type: 'VERIFY_FAILED' }
  | { readonly type: 'LOGIN_STARTED' }
  | { readonly type: 'LOGIN_FINISHED' } // terminal closed; verification decides the outcome
  | { readonly type: 'LOGIN_CANCELLED' }
  | { readonly type: 'LOGIN_FAILED' }
  | { readonly type: 'EXPIRY_DETECTED' }
  | { readonly type: 'RESET' };

const fromAnyAuth = {
  VERIFY_STARTED: 'verifying',
  LOGIN_STARTED: 'authenticating',
  RESET: 'unknown',
} as const;

export const ACCOUNT_AUTH_MACHINE: MachineDefinition<AccountAuthState, AccountAuthEvent> = {
  name: 'account-auth',
  initial: 'unknown',
  transitions: {
    unknown: { ...fromAnyAuth },
    verifying: {
      ...fromAnyAuth,
      VERIFIED_AUTHENTICATED: 'connected',
      VERIFIED_UNAUTHENTICATED: 'disconnected',
      VERIFIED_MISMATCH: 'mismatch',
      VERIFY_FAILED: 'error',
    },
    disconnected: { ...fromAnyAuth },
    authenticating: {
      ...fromAnyAuth,
      LOGIN_FINISHED: 'verifying',
      LOGIN_CANCELLED: 'disconnected',
      LOGIN_FAILED: 'error',
    },
    connected: { ...fromAnyAuth, EXPIRY_DETECTED: 'expired' },
    expired: { ...fromAnyAuth },
    mismatch: { ...fromAnyAuth },
    error: { ...fromAnyAuth },
  },
};

// ------------------------------------------------------------------------------------------------
// Window account machine
// ------------------------------------------------------------------------------------------------

export type WindowAccountPhase =
  | 'no-account'
  | 'switching'
  | 'reload-required'
  | 'verification-required'
  | 'active'
  | 'conflict'
  | 'error';

export type WindowAccountEvent =
  | { readonly type: 'SELECT' }
  | { readonly type: 'CLEAR' }
  | { readonly type: 'APPLIED'; readonly needsReload: boolean }
  | { readonly type: 'APPLY_FAILED' } // rolled back
  | { readonly type: 'RELOADED' }
  | { readonly type: 'VERIFIED' }
  | { readonly type: 'VERIFICATION_FAILED' }
  | { readonly type: 'CONFLICT_DETECTED' }
  | { readonly type: 'CONFLICT_RESOLVED' }
  | { readonly type: 'ACCOUNT_CHANGED' }; // e.g. account expired/removed/edited elsewhere

const fromAnyWindow = {
  SELECT: 'switching',
  CLEAR: 'no-account',
  CONFLICT_DETECTED: 'conflict',
} as const;

export const WINDOW_ACCOUNT_MACHINE: MachineDefinition<WindowAccountPhase, WindowAccountEvent> = {
  name: 'window-account',
  initial: 'no-account',
  transitions: {
    'no-account': { ...fromAnyWindow },
    switching: {
      ...fromAnyWindow,
      APPLIED: (e) => (e.needsReload ? 'reload-required' : 'verification-required'),
      APPLY_FAILED: 'error',
    },
    'reload-required': { ...fromAnyWindow, RELOADED: 'verification-required' },
    'verification-required': {
      ...fromAnyWindow,
      VERIFIED: 'active',
      VERIFICATION_FAILED: 'error',
    },
    active: {
      ...fromAnyWindow,
      ACCOUNT_CHANGED: 'verification-required',
      VERIFICATION_FAILED: 'error',
      VERIFIED: 'active',
    },
    conflict: { ...fromAnyWindow, CONFLICT_RESOLVED: 'verification-required' },
    error: { ...fromAnyWindow, ACCOUNT_CHANGED: 'verification-required' },
  },
};

// ------------------------------------------------------------------------------------------------
// Selected vs verified (per integration target)
// ------------------------------------------------------------------------------------------------

/** Where an account selection can be applied. */
export type IntegrationTarget =
  /** Terminals of this window (window-scoped environment + dedicated Claude terminals). */
  | 'terminal'
  /** Official Claude Code extension through User/Profile settings (affects the whole profile; ADR-0010). */
  | 'gui-profile';

export type TargetVerification =
  /** Proven with the official CLI using exactly the environment this target uses. */
  | 'verified'
  /** Applied, but no proof yet. */
  | 'unverified'
  /** Applied, but there is no reliable way to prove which account the target really uses. */
  | 'unverifiable'
  /** Verification ran and contradicted the selection. */
  | 'failed'
  /** Not applied to this target. */
  | 'not-applied';

export interface TargetStatus {
  readonly target: IntegrationTarget;
  readonly verification: TargetVerification;
  /** ISO time of the last verification attempt. */
  readonly at?: string;
  /** Error code when verification failed or a conflict exists. */
  readonly errorCode?: string;
}

export interface WindowAccountSnapshot {
  readonly phase: WindowAccountPhase;
  /** Account the user (or an approved workspace binding) selected for this window. */
  readonly selectedAccountId?: string;
  /** How the selection was made. */
  readonly source?: 'manual' | 'workspace-binding' | 'default-account';
  readonly targets: readonly TargetStatus[];
}

/**
 * The window may only be labelled "active" when the terminal/CLI target is verified.
 * GUI targets never count as verification evidence (spec §12, AC-041, AC-042).
 */
export function canBeActive(targets: readonly TargetStatus[]): boolean {
  return targets.some((t) => t.target === 'terminal' && t.verification === 'verified');
}
