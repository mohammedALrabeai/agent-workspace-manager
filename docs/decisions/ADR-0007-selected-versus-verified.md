# ADR-0007 — "Selected" versus "verified" account state

- Status: Accepted
- Date: 2026-12-02

## Context

§11, §12, AC-041 and AC-042 forbid claiming that an account is active, or that the official GUI uses it,
based only on a CLI result.

## Decision

- Each window tracks the selected account and, per integration target (`terminal`, `gui-profile`,
  `gui-window`), a verification value: `verified`, `unverified`, `unverifiable`, `failed`, `not-applied`.
- A window becomes `active` only when the terminal target is verified by the official CLI using the exact
  environment the terminal uses. GUI targets are at best `unverifiable` ("applied") and are labelled so in
  the status bar, tooltip and views.
- State transitions are implemented as pure state machines (`src/domain/state-machines.ts`).

## Consequences

- The UI must always show both facts (e.g. "Claude: Client A · GUI not verified").
