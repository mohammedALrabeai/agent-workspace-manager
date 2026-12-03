# Release Criteria

Version 1.0 · 2026-12-02. A build may be called **1.0.0 (stable)** only when every criterion below is met
and recorded in `docs/progress/TEST_REPORT.md`; otherwise it stays a **release candidate** (VSIX named
`agent-workspace-manager-1.0.0-rc.N.vsix`). Any failing critical security criterion blocks every public
release. Publishing to the Marketplace additionally requires the owner's explicit approval.

## Status for 1.0.0-rc.1 (2026-12-03)

`[x]` met and recorded · `[ ]` open. Evidence: `QA_REPORT.md`, `SECURITY_REPORT.md`,
`COMPATIBILITY_REPORT.md`, `ACCEPTANCE_CRITERIA.md`, `docs/progress/TEST_REPORT.md`.

## Gate 1 — Engineering

- [x] TypeScript strict: 0 errors; ESLint: 0 errors.
- [x] All vitest projects pass; coverage ≥ 85 % overall, ≥ 90 % critical modules. (macOS and Linux; for
      Windows see `COMPATIBILITY_REPORT.md`.)
- [x] E2E suite passes on VS Code 1.94.0 and stable (at least on the release platform; CI matrix for all).
- [x] `npm audit --audit-level=high`: no unresolved high/critical findings (dev-only exceptions documented).
- [x] Secret/bidi/control-character scan clean for repository and VSIX contents.
- [x] `vsce package` without warnings; VSIX contains only allow-listed files; SHA-256 recorded.
- [x] Clean install in an isolated VS Code instance; activation without errors; uninstall leaves user data.

## Gate 2 — Security (critical, blocking)

- [x] No credential reads/copies; sensitive-file denylist enforced in backup/import (tests).
- [x] No shell execution; injection tests pass; `--fork-session` invariant test passes.
- [x] Path traversal / symlink escape tests pass; removeOwned confined to owned roots.
- [ ] Restricted Mode blocks switching, launching, importing and sharing (unit: done; **manual: MV-11 open**).
- [x] No network code; no telemetry; logs and reports redacted.
- [x] Threat model reviewed; residual risks documented.

## Gate 3 — Functional acceptance (specification §30)

- [x] AC-001…AC-045 each mapped with a status in `ACCEPTANCE_CRITERIA.md`.
- [ ] Manual validation MV-01…MV-11 executed by the owner with authorized accounts (MV-12 on Windows/Linux
      if those platforms are announced). **Not executed.**

## Gate 4 — Documentation and legal

- [x] README, user guide, privacy policy, security policy, known limitations, changelog.
- [ ] Support, security and privacy contact addresses (owner).
- [x] English data-disclosure section in README and Marketplace description; trademark disclaimer (EN/AR).
- [ ] Owner sign-off items (LEGAL_COMPLIANCE.md §10): naming/labels, licence, icon, publisher identity,
      privacy contacts, Arabic legal texts, sharing scope.

## Gate 5 — Packaging metadata

- [x] `publisher: intshar`, `name: agent-workspace-manager`, `engines.vscode ^1.94.0`, categories
      `AI, Other`, ≤ 20 keywords, `pricing: Free`, icon PNG 256×256, gallery banner.
- [ ] Version `1.0.0` (the candidate carries `1.0.0-rc.1`, which the Marketplace does not accept).
- [ ] Repository public at release time and `repository`/`bugs` URLs final (the repository is private now
      and will move to the Intshar organization).
- [ ] Screenshots in the README.

**Result: release candidate. Gates 2 (manual part), 3, 4 and 5 block a stable 1.0.0 and any publication.**
