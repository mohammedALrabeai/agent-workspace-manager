# Functional Requirements

Version 1.0 · 2026-12-02. Priorities: **P0** = required for 1.0, **P1** = should ship in 1.0, **P2** =
later. Status: **Done** (implemented + tested), **Partial**, **Planned**, **Not supported** (documented
limitation). Test references point to `tests/**` (vitest projects) and `tests/e2e/**`. Spec = master
specification section; AC = acceptance criterion from the specification (§30).

## Accounts (spec §09)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-ACC-01 | Add account: create an isolated managed folder and register it | P0 | Folder `~/.claude-clients/<slug>` created with 0700; unique slug; duplicate canonical folder refused (AWM-CFG-005); exact path stored | FR-SEC-02 | No credentials; ASCII slug | tests/*/modules/accounts | Planned (Batch 2a) |
| FR-ACC-02 | Import the default account without signing out (AC-003) | P0 | Registered as `{kind:'default'}`; launched without `CLAUDE_CONFIG_DIR`; no file changed | ADR-0009 | Never writes `~/.claude*` | accounts tests, MV-01 | Planned |
| FR-ACC-03 | Import an existing folder by exact path | P0 | Exact string kept; must exist; duplicates refused; never moved | FR-SEC-02 | Path validation | accounts tests | Planned |
| FR-ACC-04 | Discover candidate folders | P1 | Default, `~/.claude-clients/*`, `~/.claude-profiles/*`, panel setting, terminal settings, inherited env; stat/lstat only | — | Never reads contents, never runs CLI | accounts security tests | Planned |
| FR-ACC-05 | Rename / edit label / change colour | P0 | Label validated (no control/bidi chars, ≤ 48 chars); colour from fixed palette | FR-SEC-02 | Spoofing prevention | validators tests | Partial (validators done) |
| FR-ACC-06 | Verify account through the official CLI (AC-005, AC-009) | P0 | `auth status --json` single-flight, ≥ 60 s, never killed, CLI ≥ 2.1.317; outcome recorded with timestamp | FR-CLI-02 | No raw output logged | accounts tests | Planned |
| FR-ACC-07 | Detect unauthenticated / expired / mismatch / org change | P0 | Outcomes `unauthenticated`, `expired` (loginExpiresAt), `mismatch` (identity or configDirectory), AWM-AUTH-008 org change (AC-018) | FR-ACC-06 | — | accounts tests | Planned |
| FR-ACC-08 | Detect unsupported auth / environment override | P0 | `third_party` → unsupported-auth; env/helper credentials → env-override with variable names | FR-CLI-03 | Names only, never values | accounts + cli tests | Planned |
| FR-ACC-09 | Detect missing / invalid configuration folder | P0 | Missing folder → `missing-directory` without running the CLI | — | CLI would create the folder | accounts tests | Planned |
| FR-ACC-10 | Detect duplicate accounts | P1 | Same canonical folder or same verified identity flagged | FR-ACC-06 | — | accounts tests | Planned |
| FR-ACC-11 | Select default account for unbound windows | P1 | Explicit choice only; cleared when the account is removed | — | No silent defaults | accounts tests | Planned |
| FR-ACC-12 | Remove from manager without deleting data (AC-020) | P0 | Registry entry removed; folder, sessions, sign-in untouched; orphaned bindings reported | — | No deletion | accounts security tests | Planned |
| FR-ACC-13 | Archive an account folder (guided) | P2 | User signs out first; folder moved to quarantine/archive, never deleted | FR-BAK-05 | Quarantine only | — | Planned |
| FR-ACC-14 | Remember identity only with consent | P0 | Per-account opt-in; turning it off erases persisted identity | — | Privacy | accounts tests | Planned |

## Authentication (spec §10)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-AUTH-01 | Official sign-in in a visible terminal (AC-004) | P0 | Terminal runs `claude auth login [--console|--sso]` directly (no shell) with the account env | FR-CLI-04 | No email pre-fill, no code capture | authentication tests | Planned |
| FR-AUTH-02 | Wait for completion and verify | P0 | On terminal exit a fresh verification decides: signed-in / mismatch / cancelled / failed / still-signed-out | FR-ACC-06 | — | authentication tests | Planned |
| FR-AUTH-03 | Handle cancel, failure, wrong account, wrong organization, CLI missing/unsupported, unexpected output | P0 | Each maps to a distinct outcome/error code with a recovery action | — | — | authentication tests | Planned |
| FR-AUTH-04 | Never log out, never auto-switch on limits (AC-008, AC-044) | P0 | No code path calls `auth logout`; no switching triggered by errors/limits | — | Terms compliance | security review | Planned |
| FR-AUTH-05 | One login per account at a time | P1 | Second request → AWM-CONC-003 | — | Avoid refresh races | authentication tests | Planned |

## Claude CLI adapter (spec §04, §12)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-CLI-01 | Detect Claude Code (AC-002) | P0 | Setting → PATH → install locations → official extension binary; highest version; all candidates in diagnostics | infra/process | Executable validation | claude-cli tests | Planned |
| FR-CLI-02 | Version gates | P0 | Single table of minimum versions; unsupported versions never run `auth` commands | — | Prompt-mode hazard | claude-cli tests | Planned |
| FR-CLI-03 | Environment builder | P0 | Exact `CLAUDE_CONFIG_DIR` or removal; nested-session markers removed; findings by name | — | No secrets read | claude-cli security tests | Planned |
| FR-CLI-04 | Launch specs | P0 | interactive / login / resume / continue / fork; `--fork-session` always present for foreign transcripts | — | No labels in args | claude-cli security tests | Planned |

## Switching and integration (spec §11, §12, §16)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-SW-01 | Switch the window account from sidebar, status bar, palette, quick pick (AC-006) | P0 | Explicit action; trust required; state machine transitions; status updated | FR-ACC-06 | TrustGuard | switching tests, e2e | Planned |
| FR-SW-02 | Terminal environment per window | P0 | `environmentVariableCollection` replaces `CLAUDE_CONFIG_DIR` (process creation + shell integration) | — | No settings files written | switching tests | Planned |
| FR-SW-03 | Dedicated Claude terminal with a chosen account | P0 | Terminal named after the account; other accounts use `strictEnv`; transient | FR-CLI-04 | — | switching tests | Planned |
| FR-SW-04 | Selected vs verified (AC-041) | P0 | Window `active` only after terminal-target verification within max age | ADR-0007 | — | state machine tests | Done (domain) |
| FR-SW-05 | Panel account on explicit request (AC-029) | P1 | Preflight (≥ 2.1.284), modal confirmation (profile-wide), baseline backup, merge, read-back, rollback, reload prompt | FR-BAK-01 | Settings integrity | switching tests | Planned |
| FR-SW-06 | Panel account shown as applied, never verified (AC-042) | P0 | UI label "applied (not verified)" | — | — | UI tests | Planned |
| FR-SW-07 | Restore previous panel account | P1 | From per-profile marker/baseline | FR-SW-05 | — | switching tests | Planned |
| FR-SW-08 | Conflict detection | P0 | Inherited variable, terminal settings, credential env, secure-storage redirect, process wrapper, panel mismatch | — | Names only | switching tests | Planned |
| FR-SW-09 | No change to other windows (AC-012) | P0 | Terminal env scoped to the window; panel change only after explicit profile-wide confirmation | — | — | e2e, MV-04 | Planned |
| FR-SW-10 | Rollback on failed switch (AC-019) | P0 | Failed apply restores previous state; error state shown | FR-BAK-03 | — | switching tests | Planned |

## Workspaces (spec §13)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-WS-01 | Assign / change / remove account for the workspace (AC-010) | P0 | Stored in registry by canonical key; never in project files | FR-ACC | No personal data in repo | workspaces tests | Planned |
| FR-WS-02 | Restore binding on reopen (AC-011) | P0 | Same key → bound account applied at start-up | FR-SW-02 | — | workspaces + e2e | Planned |
| FR-WS-03 | Unavailable bound account → no silent fallback | P0 | `account-unavailable` → error state + choose-account action | — | — | workspaces tests | Planned |
| FR-WS-04 | Multi-root (`.code-workspace`), empty window, untitled multi-root | P1 | Workspace file keyed; empty/untitled not bindable (explained) | — | — | workspaces tests | Planned |
| FR-WS-05 | Git worktrees | P1 | Linked worktrees may inherit a binding (opt-in) via common git dir | — | Bounded reads, no git process | workspaces tests | Planned |
| FR-WS-06 | Moved / renamed / deleted workspace detection | P1 | Missing path + matching fingerprint → relink suggestion | — | Remote URL stored as hash only | workspaces tests | Planned |
| FR-WS-07 | Same workspace in several windows | P2 | Presence records counted and shown | infra/storage | — | workspaces tests | Planned |
| FR-WS-08 | View all assignments | P1 | Quick pick / tree with status (missing path, missing account) | — | — | UI | Planned |

## Sessions (spec §14)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-SES-01 | List local sessions of the workspace (AC-013) | P0 | Matched by recorded cwd; title/created/modified; bounded reads | adapters/claude/storage | O_NOFOLLOW, no content logged | sessions tests | Planned |
| FR-SES-02 | Filter by account / workspace, search metadata | P0 | Filters + text search over title/preview/branch/id | — | Local only | sessions tests | Planned |
| FR-SES-03 | Resume and continue latest (AC-014) | P0 | `--resume <uuid>` / `--continue` in the recorded cwd with the session's account | FR-CLI-04 | — | sessions tests, e2e | Planned |
| FR-SES-04 | Detect missing / duplicate / corrupted / unsupported sessions | P1 | Health flags; duplicates across accounts marked | — | — | transcript reader tests | Planned |
| FR-SES-05 | Distinguish local / archived / running / background / cloud | P2 | Only local conversations managed; others explained in docs | — | — | docs | Planned |
| FR-SES-06 | History map per account (why sessions "vanish") | P1 | Counts per account for the workspace | — | — | sessions tests | Planned |

## History sharing (spec §15)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-HIS-01 | Isolated by default | P0 | No cross-account rows without a grant | — | Privacy by default | history tests | Planned |
| FR-HIS-02 | Per-project sharing for selected accounts (AC-015, AC-030) | P0 | Grant per workspace, ≥ 2 accounts, consent; revocable | — | No links (ADR-0011) | history tests | Planned |
| FR-HIS-03 | Continue a foreign session in this account (fork) | P0 | `--resume <abs> --fork-session` as target; blockers (restricted, duplicate, cwd, CLI); consent naming both accounts | FR-CLI-04 | Data-governance consent | sessions tests | Planned |
| FR-HIS-04 | Import a copy (fallback) (AC-016) | P1 | Transcript + subagents/ + tool-results/; journaled; backup; mtime = now; provenance | FR-BAK | Sensitive files never copied | sessions tests | Planned |
| FR-HIS-05 | Global sharing (advanced) | P2 | Off by default; advanced setting; warning | — | Mixing client data | history tests | Planned |
| FR-HIS-06 | Retention display | P1 | Account `cleanupPeriodDays` (allow-listed key) with override caveat; short-retention warning | — | Reads one key only | history tests | Planned |

## Backup and recovery (spec §20)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-BAK-01 | Automatic pre-operation backup | P0 | Manifest + SHA-256; sensitive files excluded | infra/fs | — | backup tests | Planned (Batch 1a) |
| FR-BAK-02 | Manual backup, list, verify, restore (AC-021) | P0 | Restore quarantines differing current files | — | No overwrite without copy | backup tests | Planned |
| FR-BAK-03 | Transaction journal + rollback + crash recovery (AC-039) | P0 | Journal before each step; reverse undo; incomplete journals offered for recovery | — | No deletion | recovery tests | Planned |
| FR-BAK-04 | Retention for automatic backups only | P1 | Manual backups never auto-deleted | — | — | backup tests | Planned |
| FR-BAK-05 | Restore original VS Code settings before uninstall | P0 | Baseline restored per profile | FR-SW-05 | — | switching tests | Planned |

## Diagnostics (spec §23)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-DIA-01 | Run diagnostics (installation, versions, accounts, settings, environment, workspace, history, backups, recovery) | P0 | Stable check ids with severity and recovery actions | all | Names only for env | diagnostics tests | Planned |
| FR-DIA-02 | Export redacted report with preview | P0 | Markdown/JSON; redaction on by default; untitled editor preview | — | No secrets/paths | diagnostics tests | Planned |
| FR-DIA-03 | Error presentation | P0 | Code, message, likely cause, resolution, recovery action, sanitized details; no stack traces | core/errors | — | UI tests | Planned |
| FR-DIA-04 | Restore safe configuration | P1 | Clears terminal env, restores panel baseline, offers recovery | FR-BAK | — | — | Planned |

## UX, onboarding, localization (spec §17–§19)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-UX-01 | Activity Bar container with Accounts, Workspaces, Sessions, Settings & Tools, Diagnostics (AC-031) | P0 | Native tree views with welcome content and context menus | — | — | e2e | Partial (manifest) |
| FR-UX-02 | Status bar `$(account) <label>` + state; click → switcher | P0 | Accessible name/label; not colour-only | — | Identity hidden by default | UI tests | Planned |
| FR-UX-03 | First-run walkthrough | P0 | 8 steps; completion events | — | — | e2e | Partial (manifest + media) |
| FR-UX-04 | English + Arabic (AC-032) | P0 | Manifest NLS (done) + runtime bundle `l10n/bundle.l10n.ar.json` | — | — | l10n parity test | Partial |
| FR-UX-05 | Confirmation dialogs for sensitive operations | P0 | Modal with details for switch-panel, import, restore, remove | — | — | UI tests | Planned |
| FR-UX-06 | Unsupported environments explained (remote/web/forks) | P1 | Welcome view + diagnostics | modules/compatibility | — | tests | Planned |

## Security and trust (spec §21)

| ID | Requirement | Pri | Acceptance criteria | Deps | Security | Tests | Status |
|---|---|---|---|---|---|---|---|
| FR-SEC-01 | Workspace Trust (AC-024) | P0 | TrustGuard at every execution point; restricted configurations | — | — | trust tests, e2e | Partial (guard done) |
| FR-SEC-02 | Input validation | P0 | Labels, paths, ids, env names validated | — | — | validators tests | Done |
| FR-SEC-03 | No shell / injection safety (AC-023) | P0 | Process runner + lint rules | — | — | process security tests | Done |
| FR-SEC-04 | Path and link safety (AC-023) | P0 | Owned roots, no-follow reads, traversal checks | — | — | fs security tests | Done |
| FR-SEC-05 | No data leaves the machine (AC-022) | P0 | No network code; no telemetry | — | — | code review, secret scan | Done (by design) |
| FR-SEC-06 | No credentials in package or repo (AC-037) | P0 | Secret scan on repo and VSIX | — | — | CI | Partial (repo scan done) |
