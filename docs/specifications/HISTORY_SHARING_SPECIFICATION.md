# History Sharing Specification

Version 1.0 · 2026-12-02 · Normative. Evidence: SESSION_STORAGE_RESEARCH.md §6–§7, LEGAL_COMPLIANCE.md §4,
COMPATIBILITY_LIMITATIONS.md §4.6; decision ADR-0011.

## 1. Policies

| Mode           | Default                                            | Who sees what                                                     | How a conversation moves to another account |
| -------------- | -------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------- |
| A. Isolated    | **Yes**                                            | each account only its own sessions                                | never                                       |
| B. Per-project | no (recommended when needed)                       | selected accounts see each other's sessions **for one workspace** | explicit import per session                 |
| C. Global      | no; advanced setting `history.enableGlobalSharing` | selected accounts, all projects                                   | explicit import per session                 |

A grant (B or C) lists at least two accounts and is stored in the registry; it can be revoked at any time.
Revoking removes visibility; already imported copies stay in the target account (they are its data now).

## 2. Deviation from the original specification (documented)

The original specification asked to evaluate symbolic links, junctions and a project-level shared folder.
Research shows current Claude Code refuses or skips links below `projects/` (tool-results saves refused,
`/resume` and listings skip linked folders, O_NOFOLLOW readers, auto-memory writes refused, retention sweep
skips links, junction data-loss reports). Therefore **no links and no live shared folders are used**. The
safest mechanism on every OS and Claude Code version is a shared _view_ plus explicit, consented import.

## 3. Import methods

1. **Fork (preferred)** — dedicated terminal as the TARGET account:
   `claude --resume <absolute source transcript> --fork-session`. Claude Code writes a new session into the
   target account and applies its own organization guards. `--fork-session` is mandatory whenever the
   transcript is outside the target folder (enforced in code and tests). Requires CLI ≥ 2.1.317 (assumed gate).
2. **Copy (fallback)** — journaled transaction: backup → mkdir target project folder → copy transcript (no
   overwrite) → copy `subagents/` and `tool-results/` → set mtime to now → verify SHA-256 → provenance
   record. Rollback moves copies to quarantine.

## 4. Preconditions (blockers)

Same account; no grant; session `restricted` (e.g. `ldr`); session unhealthy; no recorded cwd; recorded cwd
does not match an open workspace folder (v1: same-path only); duplicate session id anywhere in the target
(copy); CLI too old (fork); untrusted workspace.

## 5. Warnings (shown in the consent dialog)

Organization differs; transcript modified in the last 60 s; target retention shorter than the session age;
transcript larger than 50 MB; checkpoints (`file-history`) not copied; target account signed out.

## 6. Consent dialog (must contain)

Source account + organization, target account + organization, the method, that the conversation becomes
the target account's data and will be sent to Anthropic under the target account when continued, that
transcripts can contain secrets from tool output, and how to undo (copy) / that the fork is a new session.

## 7. Never shared

Credentials, `.claude.json`, settings, hooks, plugins, skills, agents, commands, MCP configuration,
`history.jsonl`, auto memory, caches, plans/tasks; sessions with a non-empty `restricted` marker.
