# QA report — 1.0.0-rc.1

Date: 2026-12-03. Every number in this report was observed in a run on the development machine or in the
GitHub CI run named next to it. Results that depend on real Claude Code accounts are **not** part of this
report: automated tests use a fake Claude Code program and temporary folders only.

## Verdict

The build is fit to be a **release candidate**. It is **not** a stable 1.0.0: manual validation with real
accounts has not been done. Results on Windows and Linux (CI only) are in `COMPATIBILITY_REPORT.md`.

## Test inventory

| Suite               | What it covers                                                                                                   | Where                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Unit                | every module, adapter and UI component with injected clocks, file systems and process runners                    | `tests/unit/**`          |
| Integration         | real files in temporary folders, real child processes (the fake CLI), several stores on one folder               | `tests/integration/**`   |
| Security            | injection, path traversal, links, sensitive files, leakage in logs and reports, trust, static product invariants | `tests/security/**`      |
| Compatibility       | platform rules (macOS, Windows, Linux), CLI output variants, transcript formats                                  | `tests/compatibility/**` |
| End-to-end          | the built extension in a real VS Code extension host, isolated home, fake CLI                                    | `tests/e2e/**`           |
| Packaged end-to-end | the same tests against the unpacked content of the VSIX                                                          | `npm run test:e2e:vsix`  |

## Results on the development machine (macOS 26.5 arm64, Node 24.11.1)

| Gate                                                             | Result                                                                                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| TypeScript strict (`tsc --noEmit`, sources and end-to-end tests) | 0 errors                                                                                                                 |
| ESLint with the security rules                                   | 0 errors                                                                                                                 |
| Prettier                                                         | clean                                                                                                                    |
| Unit, integration, security, compatibility                       | 193 files, **4693 passed**, 7 skipped (Windows- or Linux-only), 0 failed                                                 |
| Coverage                                                         | statements 99.35 %, branches 98.10 %, functions 99.77 %, lines 99.55 % (thresholds: 85 % overall, 90 % critical modules) |
| End-to-end on VS Code 1.149.0 (stable)                           | 22 passed, 0 failed                                                                                                      |
| End-to-end on VS Code 1.94.0 (minimum)                           | 22 passed, 0 failed                                                                                                      |
| End-to-end against the unpacked VSIX                             | 22 passed, 0 failed                                                                                                      |
| Secret, personal-path, bidi and control-character scan           | clean (529 files)                                                                                                        |
| `npm audit --audit-level=high`                                   | 0 vulnerabilities                                                                                                        |

## Package

| Item                 | Value                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File                 | `agent-workspace-manager-1.0.0-rc.1.vsix`                                                                                                                                 |
| Entries              | 23 (manifest, bundle, Arabic runtime bundle, manifest strings, icons, walkthrough pages, README, changelog, licence, privacy and security policies)                       |
| Bundle               | `dist/extension.js`, about 508 KiB minified, zero runtime dependencies                                                                                                    |
| `vsce` warnings      | none                                                                                                                                                                      |
| Content verification | passed: allow-list, secret rules, entry names (`scripts/verify-vsix.mjs`)                                                                                                 |
| Install test         | VS Code 1.149.0 command line with isolated user-data, extensions and home folders: installed as `intshar.agent-workspace-manager@1.0.0-rc.1`, listed, uninstalled cleanly |
| Size and SHA-256     | recorded in `FINAL_DELIVERY_REPORT.md` for the exact file that is delivered                                                                                               |

The Marketplace accepts only `major.minor.patch` versions. The release candidate therefore exists as a
VSIX file only; the published version will be `1.0.0`.

## Defects found and fixed during QA

| Found by                | Defect                                                                                                       | State                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Data-safety review      | Nine findings in import, recovery, registry and backup (one high)                                            | Fixed with regression tests; see `SECURITY_REPORT.md` |
| Threat-model check      | The internal test API was reachable through an environment variable alone                                    | Fixed                                                 |
| Localization review     | Automatic backups were listed with English descriptions in the Arabic interface                              | Fixed                                                 |
| End-to-end work         | None in the product; one wrong assertion in a new test                                                       | Test corrected                                        |
| Packaged end-to-end run | None in the product; the tests had to live inside the unpacked extension folder to observe its notifications | Test set-up corrected                                 |
| Coverage run under load | One new test depended on a fixed 50 ms delay                                                                 | Test made deterministic                               |
| First Windows CI run    | 63 failing tests: 57 not portable, 6 properties of the Windows environment, no product defect                | Tests corrected; CI green on all three platforms      |

## What was not tested

- **Real Claude Code accounts.** Signing in, real `auth status` output, real conversations, the official
  Claude Code panel following an account. Manual validation plan MV-01…MV-12
  (`docs/research/TECHNICAL_FEASIBILITY.md` §5; checklist in `docs/marketplace/PUBLISHING_CHECKLIST.md`).
- **Restricted Mode in a real extension host.** The VS Code test runner always disables Workspace Trust.
  Covered by unit and security tests; manual check MV-11.
- **Modal confirmations in a real extension host.** VS Code refuses modal dialogs in its test host, so the
  end-to-end tests assert that nothing happens without them; the dialogs themselves are covered by unit
  tests.
- **Upgrade from an earlier version.** There is none.
- **Performance figures.** Activation time and the time to list 300 sessions were not measured; tests
  only prove that activation starts no process and that transcript reads are bounded.
- **Accessibility with a screen reader.** Accessible names and non-colour state indicators are covered by
  tests; no screen-reader session was run.
- **Screenshots.** None exist; they need authorized accounts with demo names.

## Acceptance criteria

`ACCEPTANCE_CRITERIA.md` maps AC-001…AC-045 to implementation and evidence.
