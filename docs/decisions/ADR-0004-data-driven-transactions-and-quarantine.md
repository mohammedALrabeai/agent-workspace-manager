# ADR-0004 — Data-driven transactions with quarantine-based undo

- Status: Accepted
- Date: 2026-12-02

## Context

Settings changes, history sharing, session import and restores must be reversible, survive crashes and
reloads, and never lose data silently (§03 principles 6, 13, 14; §15 steps 1-14; §20).
Closures cannot be persisted, so a crash between steps would leave an operation half-applied with no way
to undo it.

## Decision

- A transaction is persisted data: `{ operation, backupId, steps: [{ action, params, status }] }` in
  `~/.agent-workspace-manager/journals/<id>.json`, written before execution and after every step.
- Behaviour lives in registered `StepHandler`s (`execute`/`undo`) keyed by `action`, so recovery after a
  restart can undo completed steps from the journal alone.
- Undo never deletes user data. Anything that has to be "removed" is moved into
  `~/.agent-workspace-manager/quarantine/<label>/` with metadata about its origin.
- Every sensitive operation takes a pre-operation backup (manifest + SHA-256 per file); credential files
  are never part of a backup.
- On activation the extension looks for incomplete journals whose owner process is gone and offers
  recovery (rollback) to the user — never automatically.

## Consequences

- Same-volume renames are required for moves; cross-device moves fail clearly instead of copying+deleting.
- Quarantine and automatic backups need retention management (manual backups are never auto-deleted).
