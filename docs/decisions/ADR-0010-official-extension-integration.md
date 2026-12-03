# ADR-0010 — Integration with the official Claude Code extension

- Status: Accepted
- Date: 2026-12-02
- Evidence: docs/research/COMPATIBILITY_LIMITATIONS.md §1.6, §4.4 (#71620, #30538, #98209, #112381),
  §10.8; docs/research/COMPETITOR_ANALYSIS.md §0.6; local manifest inspection (2.1.334)

## Context

The official extension reads `claudeCode.environmentVariables`, which is **machine-scoped** (workspace
scope removed in 2.1.193, closed "not planned"). It builds its child-process environment from the
extension host's `process.env` plus that setting, and it refreshes all of its Claude hosts when
`CLAUDE_CONFIG_DIR` in the setting changes. A `CLAUDE_CONFIG_DIR` entry is honoured only when absolute
(≥ 2.1.284); host-side features follow the CLI's `configDirectory` from 2.1.269/2.1.284, with known gaps.

Options considered:

1. Write `claudeCode.environmentVariables` (User/Profile settings) — documented; affects every window of
   the profile.
2. Mutate the extension host's `process.env` before the official extension spawns (what one competitor
   does) — per window, but undocumented, order-dependent (needs `*` activation), and a hidden side effect on
   every other extension in the window.
3. `claudeCode.claudeProcessWrapper` pointing at a resolver script — machine-scoped, intercepts every
   launch, left behind on uninstall it stopped Claude Code from starting (competitor review).
4. One VS Code profile per account — documented, per-window via profiles, but profiles cannot be created or
   switched through a stable extension API.

## Decision

- **Per-window / per-workspace binding is guaranteed only for terminals** launched by this extension
  (explicit process environment) and for terminals the user opens in that window
  (`environmentVariableCollection`).
- **The official panel's account** is changed only on an explicit, confirmed request through option 1:
  a settings transaction (baseline backup → merge only the `CLAUDE_CONFIG_DIR` entry, preserving every
  other variable → write → verify written value → rollback on failure), followed by a reload prompt. The
  confirmation states that it applies to every window using the current VS Code profile.
- The panel target is shown as "applied (not verified)" and never as verified (ADR-0007).
- Options 2 and 3 are **rejected** for v1 (hidden side effects / uninstall breakage). Option 4 is documented
  as the recommended pattern for users who need different panel accounts in parallel windows; the extension
  stores its registry outside profile storage so it works in every profile (ADR-0003).
- Feature gate: the panel switch is offered only when the official extension is ≥ 2.1.284.
- The extension never edits the official extension's files, never sets `CLAUDE_CODE_ENTRYPOINT`, never
  sets `claudeProcessWrapper`, and offers "Restore original settings" (baseline) before uninstall.

## Consequences

- Parallel windows with different accounts in the official panel require separate VS Code profiles; this
  is documented honestly instead of claimed.
- Terminal mode is the primary, fully verifiable mode.
