# Architecture — Agent Workspace Manager

Status: v1 design (2026-12-02). Decisions are recorded as ADRs in `docs/decisions/`; research evidence in
`docs/research/`. This document is the map: read it before changing module boundaries.

## 1. Context

```text
 ┌──────────────────────────── VS Code window (one extension host per window) ───────────────────────────┐
 │  Agent Workspace Manager (this extension)            Official Claude Code extension (never modified)   │
 │   views · status bar · commands · walkthrough         panel (webview) ── spawns ──► claude (bundled)  │
 │        │                                                      ▲ reads claudeCode.environmentVariables   │
 │        │ settings transaction (explicit, profile-wide) ───────┘                                         │
 │        │ environmentVariableCollection (this window's terminals) ─────► integrated terminals           │
 │        │ dedicated terminals (CLI runs directly, no shell) ───────────► claude auth login / --resume    │
 └────────┼────────────────────────────────────────────────────────────────────────────────────────────────┘
          │ spawn (no shell, timeouts, caps)                 local files only (no network code)
          ▼
   claude --version | claude auth status --json        ~/.agent-workspace-manager/  (registry, windows/,
   (probe dir / account dir, never killed)              backups/, journals/, quarantine/, probe/)
                                                        ~/.claude-clients/<account>/  (account config dirs)
                                                        <config>/projects/<enc>/<id>.jsonl (read-only head/tail)
```

The extension is a **launcher and organizer**: all authentication and all network traffic happen inside
the unmodified Claude Code CLI/extension that the user installed (LEGAL_COMPLIANCE.md §2).

## 2. Layers and dependency rules

```text
src/extension.ts            composition root (only place that wires concrete classes)
src/ui/**                   VS Code UI: views, status bar, commands, quick picks, messages (l10n)
src/modules/**              application services (use cases); talk to VS Code only through ports
src/adapters/vscode/**      port implementations over the vscode API (+ ports.ts, vscode-free)
src/adapters/claude/**      Claude Code compatibility adapter (cli/, storage/, types.ts)
src/adapters/platforms/**   OS differences (paths, case, executables, links)
src/infrastructure/**       fs, process, storage (registry/presence) — Node built-ins only
src/domain/**               pure model + state machines (no I/O)
src/core/**, src/shared/**  errors, logger, redaction, events, ids, clock, constants
```

Rules (enforced by review; ESLint enforces the security subset):

- Imports point downwards only. `vscode` may be imported only by `extension.ts`, `ui/**`, `adapters/vscode/**`.
- Modules receive dependencies through constructors (interfaces from `*/types.ts`); no singletons.
- Every user-visible string goes through `vscode.l10n.t` in `ui/**` (or `%key%` in the manifest).
- Every failure is an `AwmError` with a code from `core/errors.ts`; the UI maps codes to localized text.

## 3. Module map

| Module                  | Responsibility                                                                                              | Contract                  | Key implementation                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------ |
| infrastructure/fs       | atomic writes, bounded/no-follow reads, owned-root deletion, links, hashing, locks                          | `fs/types.ts`             | `NodeFileSystem`, `NodeFileLock`                                         |
| infrastructure/process  | spawn without shell, env overlay, timeouts (kill/abandon), caps, PATH lookup, cmd.exe shim rules            | `process/types.ts`        | `NodeProcessRunner`, `findOnPath`, `validateExecutable`                  |
| infrastructure/storage  | machine-wide registry (lock + revision + polling), window presence                                          | `storage/types.ts`        | `FileRegistryStore`, `FilePresenceStore`                                 |
| adapters/platforms      | home, canonical keys, case sensitivity, install candidates, link capabilities                               | `platforms/types.ts`      | `createPlatformAdapter`                                                  |
| adapters/claude/cli     | version gates, discovery/runtime, `auth status` runner + tolerant parser, environment builder, launch specs | `claude/types.ts`         | `CachedClaudeRuntime`, `CliAuthStatusRunner`, `DefaultLaunchSpecBuilder` |
| adapters/claude/storage | project-dir encoder, layout, retention key, bounded transcript reader                                       | `claude/types.ts`         | `ClaudeLayoutService`, `BoundedTranscriptReader`                         |
| adapters/vscode         | settings, terminals, workspace, official-extension detection, memento, environment info, log sink           | `vscode/ports.ts`         | Batch 3                                                                  |
| modules/accounts        | add/import/discover/edit/remove, verification + outcome mapping, per-account auth state                     | `accounts/types.ts`       | `RegistryAccountService`                                                 |
| modules/authentication  | official login flow in a visible terminal                                                                   | `authentication/types.ts` | `TerminalLoginService`                                                   |
| modules/switching       | window account (state machine, terminal env, conflicts, presence), panel account (settings transaction)     | `switching/types.ts`      | Batch 2b                                                                 |
| modules/workspaces      | canonical workspace identity, bindings, worktrees, moved folders                                            | `workspaces/types.ts`     | `RegistryWorkspaceBindingService`, `FileGitFingerprintReader`            |
| modules/sessions        | catalog (discovery, filters, history map), resume, explicit import (fork/copy)                              | `sessions/types.ts`       | Batch 2b                                                                 |
| modules/history         | isolated / per-project / global policy, grants, retention info                                              | `history/types.ts`        | Batch 2b                                                                 |
| modules/backup          | manifests + SHA-256, verify, restore (quarantine first), retention                                          | `backup/types.ts`         | `FileBackupService`                                                      |
| modules/recovery        | data-driven journals, step handlers, rollback, quarantine                                                   | `recovery/types.ts`       | `JournalTransactionManager`                                              |
| modules/diagnostics     | checks, report export with redaction                                                                        | `diagnostics/types.ts`    | Batch 2b                                                                 |
| modules/compatibility   | environment support (local/remote/web/fork)                                                                 | —                         | Batch 2b                                                                 |
| modules/security        | validators, trust guard                                                                                     | functions/classes         | `validators.ts`, `TrustGuard`                                            |
| modules/settings        | typed settings (User/Profile layer only)                                                                    | `settings/types.ts`       | `ConfigurationExtensionSettings`                                         |

### Provider extension point (spec §07)

v1 ships exactly one provider (Claude Code). Everything provider-specific lives in `src/adapters/claude/**`
behind interfaces (runtime, auth status, launch specs, layout, transcripts). A future provider (Codex, Gemini
CLI) adds a sibling adapter folder implementing the same interfaces plus a provider descriptor
(`id`, `displayName`, config-dir variable name, executable names) and is selected per account. No empty
provider modules are shipped (no speculative abstraction).

## 4. Activation sequence (`onStartupFinished`)

1. Build infrastructure (fs, process, platform, logger with redaction, registry/presence stores).
2. Read settings, environment info (remote/web/fork → limited mode), workspace trust.
3. Construct adapters and modules; register commands, views, status bar (no CLI calls yet).
4. `WindowAccountService.initialize()`: resolve the workspace binding (never silent fallback), apply the
   terminal environment for this window, detect conflicts and the panel source. Verification runs only if
   `verification.verifyOnWindowOpen` is enabled, or a recent successful verification is reused (max age).
5. Look for incomplete journals → offer recovery (never automatic).
6. Publish presence (heartbeat 60 s); start registry polling (2 s).

Heavy work (CLI discovery, transcript scans) is lazy and cancellable.

## 5. Data stores

| Store         | Location                                          | Scope                          | Content                                                           | Written by                            |
| ------------- | ------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------- | ------------------------------------- |
| Registry      | `~/.agent-workspace-manager/registry.json` (0600) | machine (all windows/profiles) | accounts, bindings, share grants, import records, preferences     | `FileRegistryStore` (lock + revision) |
| Presence      | `~/.agent-workspace-manager/windows/<id>.json`    | machine                        | live windows: workspace key, selected account                     | `FilePresenceStore`                   |
| Backups       | `~/.agent-workspace-manager/backups/<id>/`        | machine                        | manifest + files + settings snapshots                             | `FileBackupService`                   |
| Journals      | `~/.agent-workspace-manager/journals/<id>.json`   | machine                        | transaction steps and status                                      | `JournalTransactionManager`           |
| Quarantine    | `~/.agent-workspace-manager/quarantine/`          | machine                        | anything "removed" by undo/restore                                | recovery                              |
| Probe dir     | `~/.agent-workspace-manager/probe/`               | machine                        | empty config dir for `--version` probes                           | runtime                               |
| Profile state | `ExtensionContext.globalState`                    | per VS Code profile            | panel-account marker and baseline backup id                       | panel service                         |
| Window state  | `ExtensionContext.workspaceState`                 | per workspace                  | manual selection, UI filters                                      | UI                                    |
| Terminal env  | `environmentVariableCollection`                   | per workspace                  | `CLAUDE_CONFIG_DIR` for this window's terminals                   | switching                             |
| Account dirs  | `~/.claude-clients/<slug>` or imported paths      | —                              | Claude Code's own data (read-only for us except explicit imports) | Claude Code                           |

Nothing personal is ever written into the workspace (`.vscode/`) or synced through Settings Sync.

## 6. Key flows

- **Add account:** validate label → create `~/.claude-clients/<slug>` (0700) → registry → (optional) sign in:
  visible terminal runs `claude auth login` → on exit `auth status` → outcome (signed-in / mismatch /
  cancelled / failed) → user confirms identity (stored only with consent).
- **Switch window account:** trust check → registry → terminal env collection replaced → verify (single
  flight) → state machine → status bar. Panel untouched unless the user runs the panel command.
- **Panel account:** preflight (official ext ≥ 2.1.284) → modal confirmation (profile-wide) → baseline backup
  (first time) → merge `CLAUDE_CONFIG_DIR` entry → write → read-back → rollback on failure → reload prompt.
- **Resume:** session of the window account → terminal `claude --resume <uuid>` in the recorded cwd.
- **Continue in another account:** policy grant check → blockers (restricted, duplicate, cwd, unsupported
  CLI) → consent dialog naming both accounts/organizations → fork terminal
  `claude --resume <abs path> --fork-session` as the target (preferred) or journaled copy import.
- **Recovery:** incomplete journal (dead owner pid) → user chooses rollback → handlers undo in reverse →
  quarantine instead of deletion.

## 7. Security boundaries

- Trust boundary 1 — **workspace content**: never used to build commands or choose executables; all
  execution-relevant settings are machine-scoped; Restricted Mode blocks execution and data movement.
- Trust boundary 2 — **Claude Code files**: read with bounds and O_NOFOLLOW; parsed tolerantly; strings
  length-limited and treated as data; credential files never opened.
- Trust boundary 3 — **CLI output**: parsed as untrusted (ANSI stripped, first balanced JSON object, typed
  validation, no prototype pollution), never logged raw.
- Trust boundary 4 — **user input**: validated (labels, paths, ids) before use; no shell anywhere.
- See `docs/security/SECURITY_MODEL.md` and `docs/security/THREAT_MODEL.md`.

## 8. Error handling and logging

`AwmError(code, {params, details, cause})` everywhere; the UI shows a localized message, likely cause,
resolution and a recovery action (from the error definition). Logs go to a `LogOutputChannel` through the
redacting logger (e-mails, home paths, token shapes removed); raw CLI output and transcript content are never
logged.
