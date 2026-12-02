# Technical Feasibility — Agent Workspace Manager (Phase 00 synthesis)

Date: 2026-12-02 · Inputs: the seven research documents in this folder (each with its own sources and
verification log) and the ADRs in `docs/decisions/`. This synthesis was written by the integrator after the
automated synthesis step was interrupted by a usage limit; every statement below points to a verified section.

## 0. Verification status of the research

| Document | Critical claims verified | Result |
|---|---|---|
| CLAUDE_CODE_INTEGRATION.md | 14 | 11 confirmed, 3 partially correct (corrected in place) |
| SESSION_STORAGE_RESEARCH.md | 15 | 12 confirmed, 3 partially correct |
| MULTI_WINDOW_ISOLATION.md | 14 | 12 confirmed, 2 partially correct |
| COMPETITOR_ANALYSIS.md | 15 | 9 confirmed, 6 partially correct |
| LEGAL_COMPLIANCE.md | 14 | 9 confirmed, 5 partially correct |
| COMPATIBILITY_LIMITATIONS.md | 15 | 9 confirmed, 6 partially correct |
| VSCODE_API_CAPABILITIES.md | — | **Not independently verified** (verifier hit the usage limit). Its decision-relevant claims (setting scopes, environment collections, profiles, test-runner flags) were verified through MULTI_WINDOW_ISOLATION.md; the remaining items (Marketplace rules, l10n mechanics) are re-checked by `vsce package` and the e2e suite. |

No critical claim was refuted. All partial corrections are already merged into the documents.

## 1. Executive summary

- **Feasible for v1.0 (supported):** one isolated `CLAUDE_CONFIG_DIR` per account (the officially documented
  multi-account method), import of the default account and of existing folders, verification through
  `claude auth status --json`, sign-in through `claude auth login` in a visible terminal, workspace bindings,
  per-window terminal isolation, local session discovery and resume, explicit cross-account import, backups,
  journaled recovery, diagnostics, Workspace Trust, English + Arabic.
- **Feasible with caveats:** switching the **official Claude Code panel** (one account per VS Code profile,
  machine-scoped setting, reload/refresh behaviour), Windows/Linux (implemented and unit-tested through
  injected platforms; real-host validation needs the CI matrix), retention display (account setting may be
  overridden by project/managed settings).
- **Not feasible / rejected:** per-window panel isolation inside one profile (no documented mechanism; the
  extension-host environment hack loses the activation race in 42/42 observed restores), sharing history
  through symlinks/junctions (Claude Code refuses or skips links), automatic or limit-driven switching
  (prohibited by terms), reading credentials or Keychain items (prohibited).
- **Needs manual validation with real, authorized accounts:** see §5.

## 2. Feasibility matrix

| # | Capability | Status | Mechanism (ADR) | Evidence | Main risks |
|---|---|---|---|---|---|
| 1 | Account isolation | supported | One `CLAUDE_CONFIG_DIR` per account, folder created with 0700 (ADR-0008/0009) | INTEGRATION §2; COMPAT §1.1 | Gaps in Claude Code isolation (default CLAUDE.md/rules may load; some features write to `~/.claude`) — documented limitation |
| 2 | Default account | supported | Launched with the variable **removed**; never `~/.claude`, never `''` (ADR-0009) | INTEGRATION §3; COMPAT #92252, #104629 | Claude Desktop shares and can overwrite the default sign-in |
| 3 | Exact path strings | supported | Store the exact value; macOS Keychain slot = sha256(NFC(value))[0..8] (ADR-0009) | INTEGRATION §2.4, C2 correction | Re-spelled/moved folders appear signed out (documented) |
| 4 | Verification | supported (CLI ≥ 2.1.317) | `auth status --json`, single-flight, ≥ 60 s, never killed, tolerant parser (ADR-0012) | INTEGRATION §4; COMPAT #95822 | `loggedIn` is not validated; env credentials override the folder (reported as env-override) |
| 5 | Sign-in | supported | `claude auth login [--console|--sso]` in a visible terminal running the CLI directly (ADR-0006) | INTEGRATION §5 | Browser opens a different signed-in web account → mismatch detection |
| 6 | Login completion / cancel | supported | Terminal exit code + fresh verification | INTEGRATION §5.3 | Exit codes on Ctrl+C undocumented → verification decides |
| 7 | Mismatch / org change / expiry | supported | Expected identity, `configDirectory` NFC check (≥ 2.1.268), `loginExpiresAt` (≥ 2.1.318) | INTEGRATION §4.2 | Cached identity can be stale (#111467) → "last known" labels |
| 8 | Terminal account per window | supported | `environmentVariableCollection` replace (process creation + shell integration) + dedicated terminals (`strictEnv` for other accounts, `isTransient`) (ADR-0006/0010) | MULTI_WINDOW §5, §9 | Shell rc overrides without shell integration; revived terminals keep old env |
| 9 | Panel (GUI) account | supported with caveats | Explicit, confirmed settings transaction on `claudeCode.environmentVariables` (profile-wide), official ext ≥ 2.1.284 (ADR-0010) | MULTI_WINDOW §3, §8 (M4) | Affects every window of the profile; running sessions may keep the old account |
| 10 | Panel per window | not supported (documented alternative) | One VS Code profile per account (manual), status shows mismatch | MULTI_WINDOW §6.5, §7.1 | Profile UX; no profile API |
| 11 | GUI account verification | not possible | Shown as "applied (not verified)" (ADR-0007) | MULTI_WINDOW §8 | — |
| 12 | Workspace binding | supported | Canonical keys, multi-root via `.code-workspace`, worktrees via `.git` files, moved-folder hints (registry only) | VSCODE_API §8; SESSION §2.2 | Untitled multi-root / empty windows not bindable |
| 13 | Session discovery | supported | Head/tail 64 KiB reads with O_NOFOLLOW, match by recorded cwd, cache by inode/size/mtime | SESSION §3.2, §7.1 | Internal, version-dependent format; Arabic path collisions (shown explicitly) |
| 14 | Resume (same account) | supported | `claude --resume <uuid>` in the recorded cwd | SESSION §4 | Concurrent resume forks history (warning) |
| 15 | Cross-account continue | supported (explicit) | `claude --resume <abs path> --fork-session` as the target (ADR-0011) | SESSION §4, §7.2 | Gate assumed ≥ 2.1.317 (help text silent) — MV-06 |
| 16 | Copy import | supported (fallback) | Transcript + subagents/ + tool-results/, journaled, mtime = now, provenance in registry | SESSION §7.2 | Restricted (`ldr`) sessions refused; duplicates refused |
| 17 | Per-project sharing | supported | Shared read-only view for selected accounts + explicit import — **no links** (ADR-0011) | SESSION §6.2, §7.3; LEGAL §4 | Data-governance consent required per import |
| 18 | Global sharing | experimental (off) | Same as 17 for all projects behind an advanced setting | SESSION §7.4 | Mixing client data; legal sign-off SO-04 |
| 19 | Backup / restore / rollback | supported | Manifest + SHA-256, data-driven journals, quarantine instead of deletion (ADR-0004) | — | Cross-device moves refused |
| 20 | Multi-window consistency | supported | Machine-wide registry with lock + revision + polling; presence heartbeats (ADR-0003) | MULTI_WINDOW §4 (globalState is per profile) | Advisory locks; polling latency (2 s) |
| 21 | Windows / Linux | supported with caveats | Platform adapter; `claude.exe` preferred; `.cmd` only via strict cmd.exe path | COMPAT §5 | Needs real-host CI; OneDrive/UNC/RTL paths |
| 22 | Remote / WSL / Web / forks | not supported in v1 | Detected and explained; read-only | COMPAT §6; VSCODE_API §7 | Accounts belong to the remote host |

## 3. Decisions taken (ADR candidates → accepted ADRs)

| Topic | Decision | ADR |
|---|---|---|
| Default account | variable unset | 0009 |
| Integration modes | terminals per window (primary, verifiable); panel profile-wide on explicit request; window-env hack rejected | 0010 |
| Selected vs verified | only the terminal target can be verified | 0007 |
| History sharing | no links; shared view + explicit fork/copy import | 0011 |
| Registry location | machine-wide file, lock + revision + polling | 0003 |
| CLI discovery | setting → PATH → install locations → official extension binary; highest version wins | 0013 |
| Verification | on demand, single-flight, never killed, ≥ 2.1.317 | 0012 |
| Activation | `onStartupFinished` only | 0015 |
| Labels | trademark-safe (`$(account) <label>`) | 0014 |

## 4. Risk register

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R-01 | Claude Code changes storage/auth behaviour in a release | High | High | Compatibility adapter with version gates; tested range in COMPATIBILITY_MATRIX; changelog keyword watch |
| R-02 | `auth status` interrupted → token loss | Medium | High | Never kill (abandon policy), single-flight, CLI ≥ 2.1.317, no polling |
| R-03 | User confuses panel account with terminal account | High | Medium | Status bar shows both; mismatch warning; panel switch requires confirmation |
| R-04 | Environment credentials silently override folders | Medium | High | Diagnostics findings (names only), env-override outcome |
| R-05 | Cross-organization data leakage via import | Medium | High | Isolated default, per-project grants, consent dialogs naming both accounts, `restricted` sessions blocked |
| R-06 | Arabic/punctuation path collisions merge histories | High (target market) | Medium | Match by recorded cwd; collisions displayed; documented |
| R-07 | Retention sweep deletes imported copies | Medium | Medium | mtime = now on import; retention displayed with override caveat |
| R-08 | Concurrent writers fork a transcript | Medium | Medium | "possibly in use" warnings; prefer fork |
| R-09 | Registry corruption / concurrent writes | Low | High | Lock + revision + atomic writes; corrupt file preserved; read-only on newer schema |
| R-10 | Uninstall leaves settings behind | Medium | Medium | "Restore original settings" command; environment collection auto-dropped on uninstall |
| R-11 | Untrusted workspace abuses commands | Low | High | TrustGuard at every execution point; machine-scoped settings only |
| R-12 | Terms-of-service interpretation changes | Low | High | Launcher-only design; no tokens, no requests; owner sign-off; optional written confirmation |
| R-13 | Windows `.cmd` shim injection | Low | High | Reject unsafe characters (AWM-CMP-007), prefer `claude.exe` |
| R-14 | Version skew between PATH CLI and bundled binary | High | Medium | Highest-version selection, skew diagnostic |
| R-15 | Usage-limit interruptions during development | — | — | Resumable workflows (process risk, not product risk) |

## 5. Manual validation plan (owner, with real and authorized accounts)

Run on a machine where the owner is allowed to use both accounts. The extension never handles credentials;
each step is an observation.

| ID | Procedure | Expected |
|---|---|---|
| MV-01 | Import the default account; run Verify | Identity shown; no sign-out; `~/.claude.json` unchanged by the extension |
| MV-02 | Add "Client A"; complete `claude auth login` in the opened terminal | Account verified with the client identity; default account still signed in |
| MV-03 | Verify both accounts | Different identities; status labels "verified" |
| MV-04 | Bind project A → default, project B → Client A; open both in two windows | Each window's Claude terminal reports its own account (`/status` inside Claude) |
| MV-05 | "Use this account in the Claude Code panel" in window B, confirm, reload | Panel uses Client A in all windows of the profile; status bar shows mismatch in window A |
| MV-06 | Enable per-project sharing; "Continue in another account" on a session | New session appears under the target account; the source transcript is byte-identical afterwards |
| MV-07 | Import a copy of a session (fallback) | Copy listed under the target; resume works; rollback restores the previous state |
| MV-08 | Interrupt VS Code during a copy import (kill the window) | On next start "Recover interrupted operations" offers rollback; rollback succeeds |
| MV-09 | "Restore original VS Code settings" | `claudeCode.environmentVariables` back to the baseline |
| MV-10 | Remove "Client A" from the manager | Folder, sessions and sign-in untouched |
| MV-11 | Open an untrusted folder | Browsing works; switching/launching/importing blocked with a trust prompt |
| MV-12 | Repeat MV-02/MV-04 on Windows 11 and Linux | Same results; note any path or terminal differences |
