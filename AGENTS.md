# AGENTS.md — Agent Workspace Manager

Instructions for any coding agent (Claude Code, Codex, Gemini CLI, …) working in this repository.
The repository is the single source of truth: read `docs/progress/PROJECT_STATE.md` and
`docs/progress/TASK_REGISTRY.md` before starting work, and update them when you finish.

## Product in one paragraph

Agent Workspace Manager (`intshar.agent-workspace-manager`) is a free, local-first VS Code extension by
Intshar Marketing Agency. It manages several Claude Code accounts on one machine by giving each account
its own `CLAUDE_CONFIG_DIR`, binds workspaces to accounts, switches accounts only on explicit user intent,
and lets users browse/resume local conversations under explicit history-sharing policies (Isolated by
default). It is not affiliated with Anthropic or Microsoft and never touches credentials.

## Non-negotiable safety rules

1. **Never touch real user data while developing or testing.** Do not read, list, copy, modify or delete
   anything in `~/.claude`, `~/.claude.json`, `~/.claude-clients/**`, `~/.claude-profiles/**`, any real
   Claude config dir, or the OS credential store (macOS Keychain, Windows Credential Manager, libsecret).
2. **The developer's shell may export a real `CLAUDE_CONFIG_DIR`.** Never run the real `claude` binary
   unless `CLAUDE_CONFIG_DIR` is explicitly set to a fresh temp dir and `CLAUDECODE` is unset; only
   `--version`, `--help` and `auth status` are allowed. Never run `claude auth login|logout`,
   `setup-token`, `-p/--print` or interactive sessions. Tests use the fake CLI in `tests/fixtures/fake-claude/`.
3. **Product code must never** collect/store/log passwords, tokens, OAuth codes or verification codes;
   read or copy credential files (`.credentials.json`), `.claude.json` contents beyond what the official
   CLI reports, or Keychain entries; intercept OAuth; log out; switch accounts silently or automatically
   on usage limits; send any data off the machine; modify the official Claude Code extension, its files,
   or the Claude binary; mutate global OS environment variables.
4. **No shell execution.** Spawn processes only through `src/infrastructure/process` with argument arrays
   (`execFile`/`spawn`, never `exec`, never `shell: true`). Validate executable paths. ESLint enforces this.
5. **No silent deletion.** Deleting files only through `src/infrastructure/fs` safe-remove helpers, which
   refuse paths outside directories owned by the extension. Never `rm -rf`-style cleanup of user data.
6. **Every sensitive file operation** (settings changes, history sharing, session import, restore) goes
   through a transaction: plan → preview → backup → user consent → execute → verify → journal → rollback.
7. **Untrusted workspaces** must not be able to switch accounts, run Claude commands, or share/import data.
   Workspace content is never used to build commands or pick executables.

## Engineering rules

- TypeScript strict mode; no `any` (use `unknown` + validation); no non-null assertions on external data.
- Zero runtime dependencies: Node built-ins + the `vscode` API only. Adding a dependency needs an ADR.
- Layering (imports only point downwards):
  `ui` → `modules` → `adapters` / `infrastructure` → `domain` → `core` / `shared`.
  Only `src/extension.ts`, `src/ui/**` and `src/adapters/vscode/**` may import `vscode`.
  `src/modules/**` talk to VS Code through ports (interfaces) implemented in `src/adapters/vscode`.
- Errors: throw `AwmError` (`src/core/errors.ts`) with an `ErrorCode`; never show stack traces to users.
- Logging: use the `Logger` from `src/core/logger.ts`; it redacts e-mails, home paths and token shapes.
  Never log full environments, raw CLI auth output, or file contents of conversations.
- UI strings: only through `src/ui/messages.ts` (`vscode.l10n.t`) and `package.nls*.json`; every new
  string needs an Arabic translation in `l10n/bundle.l10n.ar.json` / `package.nls.ar.json`.
- File writes are atomic (temp file + rename) via `src/infrastructure/fs`.
- Paths: always canonicalize through the platform/path services; never compare raw strings for identity.
- Keep functions small and testable; inject clocks, file systems and process runners.
- No dead code, no empty placeholder modules, no fake implementations presented as real.

## Commands

```bash
npm ci                 # install exact locked dev dependencies
npm run typecheck      # tsc --noEmit (strict)
npm run lint           # eslint (type-aware) incl. security guardrails
npm test               # unit tests (vitest)
npm run test:integration
npm run test:security
npm run test:compat
npm run test:all       # every vitest project
npm run test:coverage  # coverage with thresholds (85% overall, 90% critical modules)
npm run test:e2e       # real VS Code extension host via @vscode/test-cli (downloads VS Code)
npm run build          # production bundle (esbuild) -> dist/extension.js
npm run package        # vsce package -> .vsix
npm run secrets:scan   # credential / personal-data scan
```

## Working in parallel with other agents

- Only edit the files and folders your task assigns to you. Shared contracts (`src/core/**`,
  `src/domain/**`, `src/shared/**`, `package.json`, configs) are owned by the integrator: if you need a
  change there, describe it in your final report instead of editing.
- When `npm run typecheck` shows errors in files you do not own, ignore them (another agent is mid-edit);
  your own files must be error-free.
- Tests for `src/<area>/<file>.ts` live in `tests/<project>/<area>/<file>.test.ts`.
- Never claim a test passed unless you ran it and saw it pass. Never delete or skip failing tests to get green.
- Before finishing, run `npm run secrets:scan`. Write control and bidirectional characters (U+0000–U+001F,
  U+200E/F, U+202A–E, U+2066–9) ONLY as `\u` escapes in source and tests — editing tools may otherwise turn
  your escapes into invisible literal characters ("Trojan Source"). Mark synthetic secrets in test fixtures
  with a `secret-scan:allow (<reason>)` comment on the same line.

## Documentation duties

After a batch of work, update `docs/progress/PROJECT_STATE.md`, `docs/progress/TASK_REGISTRY.md`,
`docs/progress/TEST_REPORT.md`, `docs/progress/KNOWN_ISSUES.md`, `CHANGELOG.md` and, when relevant,
`docs/specifications/COMPATIBILITY_MATRIX.md` and the ADRs in `docs/decisions/`.
