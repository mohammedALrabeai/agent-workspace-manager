# Test Report

All numbers below were observed in real runs (vitest 4.1.12, Node 24.11.1, macOS 26.5 arm64).
Windows/Linux-only tests are written but skipped on this host; they run in the CI matrix.

## Run 2026-12-03 10:22 (after Batches 1a, 2b and 3a; commit 06d6d84)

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

## Run 2026-12-02 23:22 (after Batch 2a; commit 7484603 + Batch 1a reviews in progress)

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
