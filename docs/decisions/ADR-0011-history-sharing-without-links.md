# ADR-0011 — History sharing without links: shared view + explicit import

- Status: Accepted
- Date: 2026-12-02
- Evidence: docs/research/SESSION_STORAGE_RESEARCH.md §1, §4, §6, §7, §8;
  docs/research/COMPATIBILITY_LIMITATIONS.md §1.10, §4.6, §10.13; docs/research/LEGAL_COMPLIANCE.md §4

## Context

The specification (§15) asks us to study symbolic links, junctions, controlled copies, read-only
discovery, explicit import and project-level shared directories, and to choose the safest mechanism.
Current Claude Code (2.1.33x) actively refuses or ignores links below `<config>/projects`: tool-result
saves are refused, `/resume` and listings skip linked folders, transcript readers use `O_NOFOLLOW`,
auto-memory writes are refused when `projects/` is a link, the retention sweep skips links, and Windows
junctions caused data loss. Transcripts may contain `session-owner` records (account/organization) and a
`restricted: ["ldr"]` marker for limited-retention organizations; Claude Code itself refuses some
cross-sign-in resumes. Resuming by absolute transcript path works across config dirs, but without
`--fork-session` the process keeps appending to the source account's file.

## Decision

- **No symlinks, junctions or hard links anywhere** in history handling. No shared live folders.
- **Isolated** (default): each account sees only its own sessions.
- **Per-Project sharing** (opt-in, per workspace, explicit list of accounts): the Sessions view shows
  sessions from all participating accounts (read-only metadata); continuing a session from another account
  is an **explicit import**:
  1. Preferred: run `claude --resume <absolute source transcript> --fork-session` as the target account
     in a dedicated terminal (Claude Code writes a new session into the target account and applies its own
     organization guards). `--fork-session` is mandatory for any transcript outside the target config dir
     (enforced in code and tested).
  2. Fallback: checked file copy of the transcript and its `subagents/` and `tool-results/` sidecars into
     the target account (same project path only; refuse duplicate IDs; refuse `restricted` sessions;
     warn on organization mismatch; atomic writes, mode 0600/0700, mtime = now; backup + journal +
     rollback; provenance kept in the extension's storage, never inside the transcript).
- **Global sharing**: the same read-only cross-account index and explicit import for all projects; behind
  an advanced, off-by-default setting with a data-mixing warning.
- Never shared: credentials, `.claude.json`, settings, hooks, plugins, skills, agents, commands, MCP,
  `history.jsonl`, auto memory, caches; sessions with a non-empty `restricted` marker.
- Every cross-account action shows a consent dialog naming both accounts/organizations and stating that
  the content becomes the target account's data and is sent to Anthropic under that account when resumed.

## Consequences

- Imports duplicate data (by design, explicit); histories can diverge afterwards.
- No shared store whose retention can be emptied by another account's sweep.
- The specification's symlink-based shared directory is intentionally not implemented; this deviation is
  documented in the history-sharing specification and user guide.
