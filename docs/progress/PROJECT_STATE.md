# PROJECT_STATE — Agent Workspace Manager

> Single source of truth for the current state of the project. Update after every batch.
> Last update: 2026-12-02 (Phase 00 research + Phase 01 foundation + contracts; Batch 1a running).

## Status at a glance

| Phase                     | Status                                                                              | Notes                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 00 Discovery & Validation | Research docs written; adversarial verification + feasibility synthesis in progress | `docs/research/*.md` (7 areas)                                             |
| 01 Project Foundation     | Done                                                                                | repo, toolchain, lint guardrails, CI/release workflows, ADRs, contracts    |
| 02 Core Infrastructure    | In progress (Batch 1a)                                                              | fs, process, platform, registry/presence storage, backup + transactions    |
| 03–09 Modules             | Contracts written; implementation = Batch 2                                         | accounts/auth, switching/panel, workspaces, sessions, history, diagnostics |
| 10 UX                     | Manifest contract done (55 commands, 5 views, walkthrough, EN + AR NLS)             | UI implementation = Batch 3                                                |
| 11–16                     | Not started                                                                         | hardening, compatibility, QA, docs, RC, delivery                           |

## Key decisions (see `docs/decisions/`)

- ADR-0001 zero runtime dependencies · ADR-0002 toolchain (TS 6.0.3, vitest 4.1, Node 20 types) ·
  ADR-0003 machine-wide registry file `~/.agent-workspace-manager/registry.json` ·
  ADR-0004 data-driven transactions, quarantine instead of deletion · ADR-0005 native UI only ·
  ADR-0006 Claude terminals run the CLI directly (no shell) · ADR-0007 selected vs verified ·
  ADR-0008 accounts under `~/.claude-clients` · ADR-0009 default account = variable unset, exact path strings ·
  ADR-0010 per-window binding for terminals; panel account only by explicit, profile-wide request ·
  ADR-0011 **no links**: shared read-only view + explicit fork/copy import ·
  ADR-0012 verification on demand, single-flight, never killed, CLI ≥ 2.1.317 ·
  ADR-0013 CLI discovery order + version gates · ADR-0014 trademark-safe labels (no "Claude:" prefix) ·
  ADR-0015 `onStartupFinished` activation, no `*`.

## Deviations from the master specification (with reasons)

1. **History sharing uses no symlinks/junctions** (spec §15 suggested studying them): current Claude Code
   refuses/ignores links under `projects/` (evidence: `SESSION_STORAGE_RESEARCH.md` §6, ADR-0011).
2. **Status bar label** is `$(account) <label>` instead of "Claude: <label>" (trademark guidance, ADR-0014;
   owner sign-off pending).
3. **Per-window GUI isolation** is not claimed: the official panel follows one account per VS Code profile
   (machine-scoped setting; ADR-0010). Terminals are isolated per window.

## Environment facts (development machine)

- macOS 26.5 arm64, Node 24.11.1, npm 11.6.2, VS Code 1.148.0, Claude Code CLI on PATH 2.1.221
  (too old for safe `auth status`; the official extension bundles 2.1.334).
- The developer's own Claude Code session exports a real `CLAUDE_CONFIG_DIR`: never use it in tests.

## Open items needing the owner

- Final licence approval (MIT proposed), product icon approval (`resources/icons/icon.png`), official
  Intshar logo asset, real repository URL (package.json uses a placeholder), publisher identity/signatory,
  privacy/support contacts, legal review of Arabic texts, trademark plan (LEGAL_COMPLIANCE.md §10).
- Manual acceptance tests with real, authorized accounts (two windows, panel switch, login flows).

## Next steps

1. Finish Batch 1a (infrastructure) and Phase 00 synthesis; review results; first commit.
2. Contract follow-ups: `ProcessSpec.onTimeout = 'abandon'` (never kill `auth status`),
   `FileSystem.readRange(..., { noFollow })`, `FileSystem.setTimes`.
3. Batch 2: Claude CLI adapter, Claude storage/transcript reader, accounts+auth, switching+panel,
   workspaces, sessions (catalog/resume/import), history policy, diagnostics — each with an adversarial review.
4. Batch 3: VS Code adapters, composition root, views, status bar, commands, l10n bundle, e2e tests.
5. Batch 4: multi-lens security/correctness review; Batch 5: documentation, packaging, RC, reports.
