# Threat Model (STRIDE) — Agent Workspace Manager

Version 1.0 · 2026-12-02 · Scope: the VS Code extension, its local data root (`~/.agent-workspace-manager`),
the account folders it creates or registers, and its interaction with the Claude Code CLI and official
extension. Out of scope: the security of Claude Code itself, Anthropic's services, VS Code, and the OS.

## Assets

| ID | Asset | Why it matters |
|---|---|---|
| A1 | Claude sign-ins (Keychain items / `.credentials.json`) | Account takeover, billing |
| A2 | Conversation transcripts | Client confidential data, secrets in tool output |
| A3 | Registry (accounts, bindings, grants) | Which account a project uses; identity metadata |
| A4 | VS Code settings (`claudeCode.environmentVariables`) | Which account the panel uses for every window |
| A5 | Backups, journals, quarantine | Copies of A2/A4 data |
| A6 | The user's machine (code execution) | Any command execution primitive is critical |

## Trust boundaries

TB1 workspace content (untrusted repositories) · TB2 Claude Code files (format not under our control) ·
TB3 CLI output · TB4 user input · TB5 other processes/windows of the same user · TB6 other extensions in the
same extension host.

## STRIDE analysis

| ID | Threat | STRIDE | Boundary | Mitigations (implemented / required) | Tests |
|---|---|---|---|---|---|
| T01 | A malicious repository sets `agentWorkspaceManager.claude.executablePath` to run its own binary | E | TB1 | All execution-relevant settings are `machine`-scoped and read from the User layer only; restricted in untrusted workspaces | settings unit tests (workspace values ignored) |
| T02 | A repository injects shell syntax through names/paths that reach a command line | E | TB1/TB4 | No shell anywhere (ESLint bans exec/shell); argument arrays; cmd.exe route rejects metacharacters (AWM-CMP-007/VAL-001) | process security tests |
| T03 | User-controlled text becomes a CLI prompt (unknown first arg → prompt mode) | E/I | TB4 | Labels never appear in args; fixed argument tokens; `auth` only on CLI ≥ 2.1.41 (we require ≥ 2.1.317) | claude-cli security tests |
| T04 | Extension reads/copies credentials | I | — | Never opens `.credentials.json`, `.claude.json`, Keychain; sensitive-file denylist in backup/import/copy | backup/recovery security tests |
| T05 | Logs or diagnostic reports leak e-mails, tokens, home paths | I | — | Redacting logger; reports redacted by default with preview before saving; no raw CLI output logged | redaction + diagnostics tests |
| T06 | Cross-organization data leakage via history sharing | I | — | Isolated default; per-project grants; consent naming both accounts; `restricted` sessions refused; no links | sessions/history tests |
| T07 | Symlink/junction tricks make the extension read or delete outside its scope | T/I | TB2 | O_NOFOLLOW reads; lstat everywhere; removeOwned strictly inside owned roots (segment-aware, root-is-link refused); copy never follows links | fs security tests |
| T08 | Path traversal via session ids, account slugs, window ids | T | TB2/TB4 | UUID validation before path building; ASCII slugs; owned-root checks | validators, storage tests |
| T09 | Hostile transcript content (huge lines, prototype pollution, bidi) breaks the UI or the extension | D/T | TB2 | Bounded 64 KiB windows; tolerant parser; length limits; no `__proto__` merges; UI renders as text | transcript reader security tests |
| T10 | Hostile CLI output (ANSI, nested braces, gigabytes) | D/T | TB3 | Output caps; ANSI strip; first balanced JSON object; typed validation | parser tests |
| T11 | Interrupting `auth status` spends the refresh token (silent sign-out) | D | — | Never killed (abandon policy), single-flight, no polling, CLI ≥ 2.1.317 | abandon-on-timeout tests |
| T12 | Silent account switch (wrong client billed / data sent to wrong org) | S/R | — | Switching only by explicit action or an approved binding; never on limits; unavailable bound account → error, no fallback | switching tests |
| T13 | Spoofed account label (bidi override, look-alike names) | S | TB4 | Labels reject control/bidi characters; identity shown from the CLI next to labels | validators tests |
| T14 | Concurrent windows corrupt the registry | T/D | TB5 | File lock + revision re-read + atomic replace; corrupt file preserved; newer schema read-only | storage concurrency tests |
| T15 | Crash mid-operation leaves half-applied changes | T/D | — | Journals written before each step; rollback by handlers; quarantine instead of deletion | recovery crash tests |
| T16 | Settings write overwrites the user's other environment variables | T | — | Merge only the `CLAUDE_CONFIG_DIR` entry; read-back verification; baseline backup; restore command | panel/switching tests |
| T17 | Another extension mutates the shared extension-host environment | T | TB6 | We never mutate `process.env`; we only read it to report inherited values | design (ADR-0010) |
| T18 | Untrusted workspace triggers switching/import via command URIs or palette | E | TB1 | TrustGuard asserted at every execution point; Restricted Mode notice in views | trust guard tests, e2e |
| T19 | Exported test API abused by other extensions | E | TB6 | Test API returned only when the extension runs in the test harness (environment flag set by the test runner) | e2e |
| T20 | Supply-chain compromise of dependencies | T/E | — | Zero runtime dependencies; pinned dev deps; `npm audit` gate; actions pinned by SHA; secret scan; VSIX content allow-list | CI |
| T21 | Repudiation of data movement (who imported what) | R | — | Import provenance records in the registry; journals; backups with manifests | sessions tests |
| T22 | A hostile repository forges `.git` / `gitdir` / `commondir` pointers to pose as a linked worktree of a bound repository and inherit its account | S/E | TB1 | Worktree accepted only with `<common>/worktrees/<id>` layout and a valid back-reference to the folder; `core.worktree` check for separate git dirs; bounded reads; inheritance is opt-in per binding | workspaces security tests |
| T23 | Git metadata makes Windows resolve a UNC path on an attacker's server (SMB authentication / NTLM hash leak) | I | TB1 | Device paths and UNC paths outside the folder's own `\\server\share` are refused before any file-system access | workspaces security tests |

## Residual risks (accepted, documented)

- TOCTOU windows in path checks (Node has no `openat`); mitigated by private (0700) owned directories.
- Shell start-up files can override the terminal environment when shell integration is off.
- Claude Code may change file formats or authentication behaviour in any release (compatibility adapter).
- The panel account cannot be verified from outside the official extension.
