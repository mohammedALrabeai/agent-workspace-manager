# Development Rules

The binding rules for humans and coding agents are in `AGENTS.md` (loaded by `CLAUDE.md`). This page adds
the review checklist used before merging.

## Review checklist

- [ ] Layering respected (`vscode` only in `extension.ts`, `ui/**`, `adapters/vscode/**`).
- [ ] No shell, no `exec`, no raw `rm` outside the fs safe helpers (ESLint clean).
- [ ] Every new failure path throws `AwmError` with a fitting code; no raw messages to users.
- [ ] New user-visible strings go through `vscode.l10n.t` / `%key%` and have Arabic translations.
- [ ] Paths: absolute + validated; canonical keys for comparisons; exact strings for `CLAUDE_CONFIG_DIR`.
- [ ] Claude Code files: bounded, no-follow reads; no writes outside explicit imports.
- [ ] Sensitive operations: preview → backup → consent → journal → verify → rollback.
- [ ] Workspace Trust asserted at execution points.
- [ ] Tests: behaviour asserted; temp dirs only; shared fakes used; coverage targets met.
- [ ] Docs: PROJECT_STATE, TASK_REGISTRY, TEST_REPORT, KNOWN_ISSUES, CHANGELOG, ADRs updated.

## Commit conventions

Conventional commit prefixes (`feat`, `fix`, `docs`, `test`, `chore`, `refactor`, `security`). Commits by
coding agents end with the attribution line required by the environment.
