# ADR-0009 — Default account = variable unset; config-dir values are exact strings

- Status: Accepted
- Date: 2026-12-02
- Evidence: docs/research/COMPATIBILITY_LIMITATIONS.md §1.2, §4.2 (#92252, #79223), §8 V5/V6;
  docs/research/SESSION_STORAGE_RESEARCH.md §2.1

## Context

Claude Code uses the raw `CLAUDE_CONFIG_DIR` value (NFC only; no `~` expansion, no realpath, no
trailing-slash removal). On macOS the Keychain item is `Claude Code-credentials-<sha256(value)[0..8]>`,
with no suffix when the variable is unset or empty. An explicit `~/.claude` is therefore a _different_,
empty login, and re-spelling an account folder (symlink path, trailing slash, moved folder) signs it out.

## Decision

- The default account is modelled as `configDir: { kind: 'default' }` and launched with
  `CLAUDE_CONFIG_DIR` **removed** from the environment — never with `~/.claude`, never with `''`.
- A custom account stores **one exact string** that is passed verbatim on every launch:
  - accounts created by the extension: absolute, NFC, realpath'd once at creation, no trailing separator;
  - imported accounts: the exact value found in the user's configuration (validated absolute, NFC), not
    re-canonicalized, because the user's existing sign-in is keyed to that spelling.
- Canonical keys (realpath + case folding) are used only for duplicate detection and comparisons.
- Empty, relative or `~`-prefixed values are rejected before any launch.
- Folders are never moved or renamed by the extension; "move" is offered as "create a new account and sign
  in again".

## Consequences

- Duplicate detection must compare canonical keys while launches keep the stored spelling.
- Diagnostics flag inherited `CLAUDE_CONFIG_DIR` (from the VS Code process, shell rc files or containers)
  because it silently changes which login the default account uses.
