# Account Isolation Specification

Version 1.0 · 2026-12-02 · Normative. Evidence: CLAUDE_CODE_INTEGRATION.md §2–§3, COMPATIBILITY_LIMITATIONS.md
§1, §4.1–§4.2, §7; ADR-0006, ADR-0009, ADR-0010, ADR-0012.

## 1. Isolation unit

An account = one Claude Code configuration folder. Claude Code isolates, per folder: sign-in (macOS Keychain
item keyed by the folder string; `.credentials.json` elsewhere), `.claude.json`, settings, transcripts,
prompt history, retention and auto memory. The extension adds nothing to the folder and never reads
credential files.

## 2. Rules

- **R1 Default account** = variable removed from the environment. Never `~/.claude`, never `''` (an empty
  value mixes cwd-relative files with the default sign-in).
- **R2 Exact strings.** A custom account's `CLAUDE_CONFIG_DIR` value is stored once and passed verbatim.
  Created folders: realpath + NFC at creation. Imported folders: the exact value found (absolute, NFC).
  Comparisons use canonical keys; launches never use them.
- **R3 Validation before every launch:** absolute, non-empty, no `~`, no NUL; the folder exists (otherwise
  `missing-directory`, and the CLI is not started because it would create the folder).
- **R4 Environment hygiene** for every process/terminal the extension starts: set or remove
  `CLAUDE_CONFIG_DIR` per R1/R2; remove nested-session markers (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`,
  `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SSE_PORT`, …) and, for sign-in, OAuth
  refresh variables; never set `CLAUDE_SECURESTORAGE_CONFIG_DIR`.
- **R5 Environment credentials win** over folder sign-ins (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`,
  `CLAUDE_CODE_OAUTH_TOKEN`, `apiKeyHelper`, `ANTHROPIC_PROFILE`, federation variables, provider flags). The
  extension detects them by **name**, reports `env-override`, and never claims the folder decides billing.
- **R6 Verification** uses only `claude auth status --json` (CLI ≥ 2.1.317), on demand, single-flight,
  ≥ 60 s, never killed. `configDirectory` (≥ 2.1.268) must match the folder; `loginExpiresAt` (≥ 2.1.318)
  marks expiry. Identity is persisted only with consent and labelled "last known".
- **R7 Per-window scope.** Terminals of a window get the window account through the window's
  environment-variable collection; dedicated terminals for other accounts use a strict environment.
- **R8 Panel scope.** The official panel follows `claudeCode.environmentVariables` (machine-scoped → every
  window of the VS Code profile). Changed only by explicit, confirmed command (ADR-0010).
- **R9 No sign-out, no credential deletion, no automatic switching** for any reason (limits, errors, time).
- **R10 Removal** from the manager leaves folder, sessions and sign-in untouched.

## 3. Known gaps (documented to users)

Default-folder `CLAUDE.md`/rules may still load in other accounts; some Claude Code features write to
`~/.claude`; Claude Desktop shares the default account; concurrent use of one account in several places can
cause token-refresh races (COMPATIBILITY_LIMITATIONS.md §7).
