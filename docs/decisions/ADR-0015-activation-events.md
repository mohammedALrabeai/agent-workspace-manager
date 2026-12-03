# ADR-0015 — Activation events

- Status: Accepted
- Date: 2026-12-02

## Context

Wildcard activation (`*`) slows VS Code start-up and is only justified when an extension must run before
everything else (e.g. to mutate the shared extension-host environment, rejected in ADR-0010).

## Decision

- `onStartupFinished` (to restore workspace bindings and the status bar after start-up), plus implicit
  `onCommand`/`onView` activation for the extension's commands and views, and `onWalkthrough`.
- Activation does no CLI calls and no transcript scans; heavy work is lazy (first view render, explicit
  command) and cancellable.

## Consequences

- The extension never races the official extension at start-up and has no effect on start-up time.
