# Test Report

All numbers below were observed in real runs (vitest 4.1.12, Node 24.11.1, macOS 26.5 arm64).
Windows/Linux-only tests are written but skipped on this host; they run in the CI matrix.

## Run 2026-12-03 16:20 — release candidate 1.0.0-rc.1, final package (commit fd70377)

This entry supersedes the 15:30 entry below for the delivered package: the code changed after it (Windows
portability work, manifest icon), so the package was rebuilt and every check repeated.

**Development machine (macOS 26.5 arm64, Node 24.11.1), run and read by the integrator**

| Gate                                                                               | Result                                                                                   |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `npm run verify` (type checks, lint, formatting, all vitest projects, secret scan) | passed: 193 files, **4693 passed**, 7 skipped, 0 failed; secret scan OK (531 files)      |
| Coverage                                                                           | statements 99.35 %, branches 98.10 %, functions 99.77 %, lines 99.55 %; thresholds met   |
| End-to-end, VS Code 1.149.0 and 1.94.0                                             | 22 passed each (run on commit 0999e6a; repeated in CI for the later commits)             |
| Package                                                                            | `agent-workspace-manager-1.0.0-rc.1.vsix`, 227,888 bytes, 23 entries, no `vsce` warnings |
| Package verification                                                               | `verify-vsix: OK`                                                                        |
| End-to-end against the content of that file                                        | 22 passed, 0 failed                                                                      |
| Install / list / uninstall in an isolated VS Code 1.149.0                          | installed as `intshar.agent-workspace-manager@1.0.0-rc.1`, uninstalled cleanly           |

SHA-256 of the delivered file: `203e59ff8ce4f442923a315956cbc9857b08a493b0ed2a33b6e089647ea17dd5`

**CI matrix (GitHub Actions run 47109656783, commit ac1daf3; totals read from the job logs)**

| Platform         | Unit, integration, security, compatibility | Coverage (statements) | End-to-end (stable + 1.94.0) | Other steps                                                   |
| ---------------- | ------------------------------------------ | --------------------- | ---------------------------- | ------------------------------------------------------------- |
| `macos-latest`   | 4693 passed, 7 skipped                     | 99.35 %               | 22 + 22 passed               | secret scan, audit, build: passed                             |
| `ubuntu-latest`  | 4691 passed, 9 skipped                     | 99.35 %               | 22 + 22 passed               | secret scan, audit, build, package, `verify-vsix: OK`: passed |
| `windows-latest` | 4615 passed, **85 skipped**                | 99.20 %               | 22 + 22 passed               | secret scan, audit, build: passed                             |

**CI on the release commit itself** (run 47111622087, commit ff97d59): all three platforms passed with the
same totals as in the table above, end-to-end tests and the package verification on Linux included.

The first run on Windows (47104859460) failed with 63 tests in 16 files. All were test-portability or
environment problems, none a product defect; see `docs/releases/COMPATIBILITY_REPORT.md`. The 85 tests
skipped on Windows are POSIX-only by their guards; the guards were not audited one by one.

One flaky test was found and fixed in this round: a new registry lock-ordering test raced with the writer
it meant to hold back (it failed once locally under load and once during the merge run). It now starts
the second writer only after the lock is held, and passed in repeated runs.

## Run 2026-12-03 15:30 — release candidate 1.0.0-rc.1 (commit 0999e6a)

Every command below was run on the development machine (macOS 26.5 arm64, Node 24.11.1) and its output
was read; nothing here is carried over from agent reports.

| Gate                                       | Command                                                                          | Result                                                                                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Type check                                 | `npm run typecheck`, `npm run typecheck:e2e`                                     | 0 errors                                                                                                                         |
| Lint (incl. security rules)                | `npm run lint`                                                                   | 0 errors                                                                                                                         |
| Formatting                                 | `npm run format:check`                                                           | clean                                                                                                                            |
| Unit, integration, security, compatibility | `npx vitest run`                                                                 | **193 files, 4692 passed, 7 skipped, 0 failed** (the 7 are Windows- or Linux-only)                                               |
| Coverage                                   | `npx vitest run --coverage`                                                      | statements 99.35 %, branches 98.11 %, functions 99.77 %, lines 99.55 %; all thresholds met (85 % overall, 90 % critical modules) |
| Secret scan                                | `npm run secrets:scan`                                                           | OK (529 files)                                                                                                                   |
| Dependency audit                           | `npm audit --audit-level=high`                                                   | 0 vulnerabilities                                                                                                                |
| End-to-end, VS Code stable (1.149.0)       | `npm run test:e2e`                                                               | 22 passed, 0 failed                                                                                                              |
| End-to-end, VS Code minimum (1.94.0)       | `npm run test:e2e`                                                               | 22 passed, 0 failed                                                                                                              |
| Production build                           | `npm run build`                                                                  | 508.4 KiB (budget 600 KiB)                                                                                                       |
| Package                                    | `npm run package`                                                                | `agent-workspace-manager-1.0.0-rc.1.vsix`, 227,688 bytes, 23 entries, no `vsce` warnings                                         |
| Package verification                       | `node scripts/verify-vsix.mjs <file>`                                            | OK (allow-list, secret rules, entry names)                                                                                       |
| End-to-end against the package content     | `npm run test:e2e:vsix -- <file>`                                                | 22 passed, 0 failed (extension loaded from the unpacked VSIX)                                                                    |
| Install / list / uninstall                 | VS Code 1.149.0 CLI with isolated `--user-data-dir`, `--extensions-dir` and home | installed as `intshar.agent-workspace-manager@1.0.0-rc.1`, uninstalled cleanly                                                   |

SHA-256 of the package: `b8681424f306b6533bf2963c71475d1f54dfd886a0dc9dca04596b5e88c281e5`

End-to-end tests run in VS Code instances with an isolated home folder, user-data and extensions
folders, a rebuilt `PATH`, no `CLAUDE*`/`ANTHROPIC*` variables, the fake Claude Code CLI and without the
official Claude Code extension. They cover activation, the test API, all 55 commands registered, the
views, importing the default account, adding an account, verification through the CLI (signed out, then
signed in), assigning the workspace, switching the window account, the Claude Code terminal, diagnostics,
and that confirmations are never answered automatically.

**Not executed:** anything with real Claude Code accounts (manual validation MV-01…MV-12); Restricted
Mode in a real extension host (the VS Code test runner always disables Workspace Trust).

### First CI run on GitHub (run 47104859460, commit 0999e6a)

The first run of the three-platform matrix, and the first time the code ran on Windows or Linux at all.

| Platform         | Result                                                                                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ubuntu-latest`  | **Passed**: type check, lint, formatting, all tests with coverage, secret scan, audit, build, end-to-end tests under xvfb, packaging and package verification                                                                                 |
| `macos-latest`   | **Passed**: type check, lint, all tests with coverage, secret scan, audit, build, end-to-end tests                                                                                                                                            |
| `windows-latest` | **Failed** in the test step: about 60 failing tests in 16 files; the later steps (end-to-end tests among them) did not run. Analysis and fixes: see the next entry of this report once it exists, and `docs/releases/COMPATIBILITY_REPORT.md` |

## Run 2026-12-03 10:22 (after Batches 1a, 2b and 3a; commit 2dd403d)

Command: `npx vitest run` — **178 files, 4408 passed, 7 skipped (Windows/Linux-only), 0 failed**.
`npx tsc --noEmit` 0 errors · `npx eslint .` 0 errors · `node scripts/secret-scan.mjs` OK (468 files).

| Package (agent-reported, re-run in the full suite) | Tests                                   | Coverage (stmts / branches)         |
| -------------------------------------------------- | --------------------------------------- | ----------------------------------- |
| infrastructure/storage                             | 287                                     | 100 / 100                           |
| modules/backup + recovery                          | 317 (332 after retention/resolve fixes) | 100 / 100                           |
| fs / process / platform after adversarial review   | 271 / 364 / 178                         | 100 / 100 · 99.7 / 99.5 · 100 / 100 |
| modules/switching                                  | 318                                     | 100 / 100                           |
| modules/sessions                                   | 200                                     | 99.5 / 97.9                         |
| modules/history                                    | 151                                     | 100 / 100                           |
| modules/diagnostics + compatibility                | 242                                     | 100 / 100                           |
| adapters/vscode                                    | 175                                     | 100 / 100 (mutation-checked)        |
| ui/views + status bar                              | 258                                     | 99.6 / 98.2                         |
| ui/commands + notifications                        | 415                                     | 99.2 / 96.3                         |

Review findings fixed in Batch 1a: 2 high (phantom lock after concurrent stale takeover; EMFILE start failure
not reported), 9 medium/low. Integrator fixes: backup restore symlink escape (directories), retention
protection for backups referenced by incomplete journals, resolvable failed journals.

## Run 2026-12-02 23:22 (after Batch 2a; commit bf6ff28 + Batch 1a reviews in progress)

Command: `npx vitest run` (all projects) — **93 files, 2635 passed, 7 skipped, 0 failed**.
`npx tsc -p tsconfig.json --noEmit` — 0 errors. `npx eslint .` — 0 errors. `node scripts/secret-scan.mjs` — OK.

| Package                           | Tests (agent-reported, re-run in the full suite) | Coverage (statements / branches / functions / lines) |
| --------------------------------- | ------------------------------------------------ | ---------------------------------------------------- |
| infrastructure/fs                 | 258 + 1 skipped                                  | 100 / 100 / 100 / 100 (before contract additions)    |
| infrastructure/process            | 345 + 5 skipped (Windows-only)                   | 100 / 100 / 100 / 100 (before abandon policy)        |
| adapters/platforms                | 174                                              | 100 / 100 / 100 / 100                                |
| adapters/claude/cli               | 431                                              | 100 / 99.63 / 100 / 100                              |
| adapters/claude/storage           | 377                                              | 100 / 100 / 100 / 100                                |
| modules/accounts + authentication | 147                                              | 100 / 100 / 100 / 100                                |
| modules/workspaces                | 232                                              | 100 / 98.05 / 100 / 100                              |
| domain, security, settings        | 32                                               | —                                                    |

Pending: storage/backup/recovery packages and reviews (Batch 1a resume), Batch 2b modules, e2e suite,
project-wide coverage gate run.
