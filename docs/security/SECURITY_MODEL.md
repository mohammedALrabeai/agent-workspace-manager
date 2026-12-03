# Security Model — Agent Workspace Manager

Version 1.0 · 2026-12-02. Companion documents: `THREAT_MODEL.md` (STRIDE), `../../SECURITY.md` (reporting),
`../../PRIVACY.md`, ADRs 0001, 0004, 0006, 0009–0012.

## 1. Security principles (non-negotiable)

1. **Zero credential handling.** No passwords, OAuth codes, tokens, verification codes, Keychain or Credential
   Manager access, ever. Sign-in happens only inside the official Claude Code CLI, driven by the user in a
   visible terminal.
2. **No network code.** The extension has no HTTP client, no telemetry, no update checks. Network traffic
   comes only from Claude Code itself.
3. **No shell.** Processes are spawned with argument arrays; ESLint forbids `exec`, `execSync` and
   `shell: true`. Windows `.cmd` shims are allowed only through a strict cmd.exe path that rejects unsafe
   characters.
4. **No silent changes.** Every settings change and data movement is explicit, previewed, backed up,
   journaled and reversible. Nothing is deleted: undo/restore moves data to a quarantine folder.
5. **Least privilege on disk.** Own data lives in `~/.agent-workspace-manager` (0700/0600). Claude Code
   folders are read with bounded, no-follow reads; the only writes are explicit imports into a target
   account's `projects/` folder.
6. **Workspace content is untrusted.** All execution-relevant settings are machine-scoped and read from the
   User layer only. Restricted Mode allows browsing only.

## 2. Controls by area

| Area               | Controls                                                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Process execution  | `NodeProcessRunner`: no shell, absolute executable + cwd, env overlay with deletion, timeouts (`kill` or `abandon`), output caps, `validateExecutable`, PATH lookup ignores relative entries |
| Claude CLI use     | Allowed commands: `--version`, `auth status --json` (≥ 2.1.317, never killed), `auth login [--console                                                                                        | --sso]`(visible terminal), interactive session,`--resume <uuid>`, `--continue`, `--resume <abs path> --fork-session`. Labels never appear in arguments. Nested-session markers and OAuth refresh variables are removed from child environments. |
| File system        | `NodeFileSystem`: atomic writes (temp + fsync + rename), bounded reads, O_NOFOLLOW for transcripts, `removeOwned` restricted to owned roots, copy never follows links                        |
| Sensitive files    | Denylist (`src/shared/sensitive-files.ts`): `.credentials.json`, `.claude.json`, credential/oauth/token/keychain/secret names; never backed up, copied, imported or shared                   |
| Registry           | Lock + revision + atomic replace; schema validation; corrupt file preserved; newer schema read-only; identity stored only with consent                                                       |
| Settings           | Only `claudeCode.environmentVariables` is ever written (explicit command), merge-only, read-back verified, baseline + restore                                                                |
| Logging            | Redacting logger (e-mails, home paths, token shapes, long secrets); no raw CLI output; no transcript content                                                                                 |
| Diagnostics export | Redacted by default; preview in an untitled editor before the user saves or shares it                                                                                                        |
| Trust              | `TrustGuard.assert()` at every execution point; `untrustedWorkspaces: limited` with restricted configurations                                                                                |
| Supply chain       | Zero runtime deps; pinned dev deps; audit gate; actions pinned by SHA; secret + bidi/control-character scan; VSIX allow-list and content verification                                        |

## 3. Data handled

| Data                                                | Source                      | Stored?                       | Where                           |
| --------------------------------------------------- | --------------------------- | ----------------------------- | ------------------------------- |
| Account labels, colours, folder paths               | user                        | yes                           | registry                        |
| E-mail / organization of an account                 | `claude auth status`        | only with consent per account | registry                        |
| Workspace paths and bindings                        | VS Code                     | yes                           | registry (never in the project) |
| Session metadata (title, cwd, timestamps, previews) | transcripts (bounded reads) | in memory (cache)             | —                               |
| Session copies                                      | explicit import             | yes                           | target account folder + backup  |
| Settings snapshots                                  | VS Code settings            | yes                           | backups                         |

## 4. Security testing

`tests/security/**` (vitest project `security`) covers injection, traversal, symlink escapes, credential
exclusion, log leakage, hostile CLI output, hostile transcripts, trust gating and concurrency. The e2e suite
runs inside a real extension host with a fake CLI and an isolated HOME (`--force-disable-user-env`).

## 5. Reporting vulnerabilities

See `SECURITY.md` at the repository root.
