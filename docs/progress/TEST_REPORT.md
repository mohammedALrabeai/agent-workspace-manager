# Test Report

All numbers below were observed in real runs (vitest 4.1.12, Node 24.11.1, macOS 26.5 arm64).
Windows/Linux-only tests are written but skipped on this host; they run in the CI matrix.

## Run 2026-12-02 23:22 (after Batch 2a; commit 7484603 + Batch 1a reviews in progress)
Command: `npx vitest run` (all projects) — **93 files, 2635 passed, 7 skipped, 0 failed**.
`npx tsc -p tsconfig.json --noEmit` — 0 errors. `npx eslint .` — 0 errors. `node scripts/secret-scan.mjs` — OK.

| Package | Tests (agent-reported, re-run in the full suite) | Coverage (statements / branches / functions / lines) |
|---|---|---|
| infrastructure/fs | 258 + 1 skipped | 100 / 100 / 100 / 100 (before contract additions) |
| infrastructure/process | 345 + 5 skipped (Windows-only) | 100 / 100 / 100 / 100 (before abandon policy) |
| adapters/platforms | 174 | 100 / 100 / 100 / 100 |
| adapters/claude/cli | 431 | 100 / 99.63 / 100 / 100 |
| adapters/claude/storage | 377 | 100 / 100 / 100 / 100 |
| modules/accounts + authentication | 147 | 100 / 100 / 100 / 100 |
| modules/workspaces | 232 | 100 / 98.05 / 100 / 100 |
| domain, security, settings | 32 | — |

Pending: storage/backup/recovery packages and reviews (Batch 1a resume), Batch 2b modules, e2e suite,
project-wide coverage gate run.
