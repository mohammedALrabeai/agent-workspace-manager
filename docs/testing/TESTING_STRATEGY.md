# Testing Strategy

Version 1.0 · 2026-12-02.

## 1. Test levels

| Level             | Tool                     | Location                    | Runs                              | Purpose                                                                                                           |
| ----------------- | ------------------------ | --------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Unit              | vitest (`unit`)          | `tests/unit/**`             | every commit, all OS              | pure logic, state machines, parsers, validators, modules with port fakes                                          |
| Integration       | vitest (`integration`)   | `tests/integration/**`      | every commit, all OS              | real file system in temp dirs, real child processes, fake Claude CLI                                              |
| Security          | vitest (`security`)      | `tests/security/**`         | every commit                      | injection, traversal, symlink escape, credential exclusion, log leakage, hostile input, trust gating, concurrency |
| Compatibility     | vitest (`compatibility`) | `tests/compatibility/**`    | every commit                      | platform simulation (darwin/win32/linux), CLI output variants per version, encoder vectors                        |
| End-to-end        | @vscode/test-cli + Mocha | `tests/e2e/**`              | CI matrix (floor 1.94.0 + stable) | real extension host: activation, commands, views, status bar, terminals, onboarding flow with the fake CLI        |
| Manual acceptance | checklist                | TECHNICAL_FEASIBILITY.md §5 | before release                    | real, authorized accounts; two windows; panel switch                                                              |

## 2. Isolation rules (never touch real data)

- Tests never read the developer's `~/.claude*`, `~/.claude-clients`, Keychain, or real accounts.
- Every test that needs a home folder injects a temp home (`createPlatformAdapter({ homeDir })`) or sets
  `HOME`/`USERPROFILE` for the child process.
- The fake Claude CLI (`tests/fixtures/fake-claude/`) refuses to run outside `os.tmpdir()`.
- E2E: `--force-disable-user-env`, `--disable-extensions`, isolated `--user-data-dir`/`--extensions-dir`,
  `CLAUDE_CONFIG_DIR` set to a temp folder, fake CLI configured through the machine-scoped setting; the
  official Claude Code extension is never installed in test instances.
- Restricted Mode e2e needs a custom launcher (the stock runner forces `--disable-workspace-trust`).

## 3. Shared doubles

`tests/support/fakes.ts` (ports: registry, presence, settings, terminals, workspace, official extension,
memento, Claude runtime, scripted auth status, clock, ids, temp dirs) and `tests/support/vscode-fake.ts`
(the `vscode` module for vitest). Modules must use these instead of private copies.

## 4. Coverage gates (vitest thresholds)

Overall ≥ 85 % statements/lines/functions, ≥ 80 % branches. Critical modules ≥ 90 % (≥ 85 % branches):
`infrastructure/**`, `adapters/claude/**`, `adapters/platforms/**`, `modules/{history,backup,recovery,security,sessions,switching}/**`.
No tests that only execute code without asserting behaviour; failing tests are fixed, never deleted.

## 5. Quality gates (CI and release)

TypeScript strict (0 errors) · ESLint (0 errors, security rules) · all vitest projects · coverage thresholds ·
e2e matrix · `npm audit --audit-level=high` · secret/bidi/control-character scan of repo **and** VSIX ·
`vsce package` without warnings · VSIX content allow-list check.

## 6. Reporting

`docs/progress/TEST_REPORT.md` records, per batch: commands run, counts, coverage, skipped tests (with
reason, e.g. Windows-only tests on macOS), failures and fixes. Never report a pass that was not observed.
