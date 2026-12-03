# ADR-0006 — Claude terminals run the CLI directly, without a shell

- Status: Accepted
- Date: 2026-12-02

## Context

Login (`claude auth login`), interactive sessions and resume (`claude --resume <id>`) must run with a
specific account's environment. Typing commands into a shell terminal (`sendText`) is fragile and unsafe:
shell start-up files may re-export `CLAUDE_CONFIG_DIR`, the user may have a different shell, and building
command strings invites injection.

## Decision

- Dedicated terminals are created with `shellPath` = the validated Claude executable and `shellArgs` = a
  fixed argument array, `cwd` = the workspace/session directory, and an explicit `env`
  (`CLAUDE_CONFIG_DIR` set for custom accounts, removed for the default account).
- No shell is involved, so no quoting, no rc files and no injection surface. The terminal closes with the
  CLI's exit code, which feeds the login/verification state machines.
- For terminals the user opens manually, the window-scoped `environmentVariableCollection` provides the
  selected account (documented limitation: shell start-up files can still override it; diagnostics detect
  the common cases).

## Consequences

- Verification through `claude auth status` with the same executable and environment is real evidence for
  the terminal target (see ADR-0007).
