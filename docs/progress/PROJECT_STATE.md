# PROJECT_STATE — Agent Workspace Manager

> Single source of truth for the current state of the project. Update after every batch.
> Last update: 2026-12-03 (release-candidate preparation).

## Status at a glance

| Phase                            | Status                           | Notes                                                                                                                                                              |
| -------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 00 Discovery & Validation        | Done                             | `docs/research/*.md`; `VSCODE_API_CAPABILITIES.md` was not independently re-verified (its claims are exercised by the end-to-end suite instead)                    |
| 01 Project Foundation            | Done                             | toolchain, lint guardrails, CI and release workflows, ADR-0001…0015, contracts                                                                                     |
| 02 Core Infrastructure           | Done                             | fs, process, platform, registry and presence storage, backup, transactions                                                                                         |
| 03–09 Modules                    | Done                             | accounts, authentication, switching and panel, workspaces, sessions, history, backup and recovery, diagnostics                                                     |
| 10 User Experience               | Done                             | 55 commands, 5 views, status bar, walkthrough, English and Arabic (manifest and runtime)                                                                           |
| 11 Security Hardening            | Done for the release candidate   | threat model T01–T23, security test project, static invariant tests, adversarial reviews with fixes; no external audit                                             |
| 12 Cross-platform Compatibility  | Automated: macOS, Windows, Linux | CI matrix green on all three (run 47109656783), end-to-end tests included; nothing validated by hand on Windows or Linux (`docs/releases/COMPATIBILITY_REPORT.md`) |
| 13 Automated QA                  | Done                             | unit, integration, security, compatibility and end-to-end suites; see `TEST_REPORT.md`                                                                             |
| 14 User Documentation            | Done, without screenshots        | `docs/user-guide/**` (English), `docs/user-guide/ar/USER_GUIDE.md` (Arabic), `docs/marketplace/**`                                                                 |
| 15 Release Candidate             | See `docs/releases/`             | VSIX `agent-workspace-manager-1.0.0-rc.1.vsix`, verification and reports                                                                                           |
| 16 Final Delivery (stable 1.0.0) | **Blocked on the owner**         | manual validation MV-01…MV-12 with real accounts, owner decisions, CI matrix                                                                                       |

The build is a **release candidate**. It must not be called stable 1.0.0 and must not be published until
the items under "Open items needing the owner" are closed (`docs/releases/RELEASE_CRITERIA.md`).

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
4. **Bundle size** is about 508 KiB; the internal target was raised from 400 KiB to 600 KiB because about
   105 KiB are the interface strings (NFR-PERF-03; the build fails above the budget).
5. **Task registry** holds fewer than 200 tasks: tasks are listed as they were really planned and done,
   not padded to reach a number.

## Environment facts (development machine)

- macOS 26.5 arm64, Node 24.11.1, npm 11.6.2, VS Code 1.148.0, Claude Code CLI on PATH 2.1.221
  (too old for safe `auth status`; the official extension bundles 2.1.334).
- The developer's own Claude Code session exports a real `CLAUDE_CONFIG_DIR`: never use it in tests.
- End-to-end tests download their own VS Code builds into `.vscode-test/` (stable and 1.94.0) and run them
  with an isolated home, user-data and extensions folder and the fake Claude Code CLI.

## Open items needing the owner

**Decisions**

On 2026-12-03 the owner asked engineering to choose the naming and the listing details. Applied, and
still the owner's to overrule before publication:

| Topic                                               | Choice                                                              | Reason                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Publisher name in every notice (English and Arabic) | "Intshar Marketing Agency", in Latin script                         | One legal name everywhere; no unverified Arabic trade name in legal texts    |
| Product name                                        | Agent Workspace Manager (unchanged)                                 | Descriptive, free of third-party trademarks                                  |
| Licence                                             | MIT (unchanged)                                                     | Usual for free VS Code extensions; allows the later move to the organization |
| Product icon                                        | The original mark in `resources/icons/` (unchanged)                 | Legible at 16 px; the agency logo belongs on the publisher profile           |
| Status bar label                                    | Account name with an account icon (unchanged)                       | ADR-0014                                                                     |
| Support channel                                     | Issue tracker of the repository                                     | No mailbox to maintain; public answers help other users                      |
| Security reports                                    | GitHub private vulnerability reporting; fallback: publisher website | No personal address published                                                |
| Marketplace keywords and Q&A                        | 13 keywords; Q&A points to the issue tracker                        | Discoverability                                                              |

Still open for the owner:

- Repository: `github.com/mohammedALrabeai/agent-workspace-manager` (private for now); it will be
  transferred to the Intshar organization and made public before publication — update `package.json`
  (`repository`, `bugs`, `qna`) then, and enable "Private vulnerability reporting" in the repository
  settings.
- Publisher account `intshar` on the Marketplace, and the legal sign-offs listed in
  `docs/research/LEGAL_COMPLIANCE.md` §10 (these cannot be given by engineering).

**Actions**

- Manual validation MV-01…MV-12 with real, authorized accounts (`docs/research/TECHNICAL_FEASIBILITY.md` §5,
  checklist in `docs/marketplace/PUBLISHING_CHECKLIST.md`). Automated tests never use real accounts.
- Manual check on Windows and Linux (MV-12) before announcing those platforms; CI covers them only
  with automated tests.
- Real screenshots for the README and the Marketplace page (`docs/marketplace/MARKETPLACE_LISTING.md`).
- Approval to publish. Nothing has been published.

## Where to look

| Question                             | Document                                   |
| ------------------------------------ | ------------------------------------------ |
| What was tested, with which results? | `docs/progress/TEST_REPORT.md`             |
| Which acceptance criteria are met?   | `docs/releases/ACCEPTANCE_CRITERIA.md`     |
| What is known to be limited or open? | `docs/progress/KNOWN_ISSUES.md`            |
| What blocks a stable release?        | `docs/releases/RELEASE_CRITERIA.md`        |
| Every task and its status            | `docs/progress/TASK_REGISTRY.md`           |
| How to publish, once approved        | `docs/marketplace/PUBLISHING_CHECKLIST.md` |
