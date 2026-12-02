# Non-Functional Requirements

Version 1.0 · 2026-12-02 · Same structure as the functional requirements (ID · requirement · priority ·
acceptance · verification · status).

| ID | Requirement | Pri | Acceptance criteria | Verification | Status |
|---|---|---|---|---|---|
| NFR-PERF-01 | Start-up impact | P0 | `onStartupFinished` only; activation < 100 ms without CLI calls or transcript scans | e2e timing + code review | Planned |
| NFR-PERF-02 | Session listing cost | P0 | ≤ 128 KiB read per transcript; cached by inode/size/mtime; listing 300 sessions < 2 s on SSD | reader tests (readRange spy) | Planned |
| NFR-PERF-03 | Bundle size | P1 | `dist/extension.js` < 400 KiB minified, zero runtime dependencies | build output | Planned |
| NFR-REL-01 | No data loss | P0 | No deletion of user data; undo/restore quarantines; atomic writes | fs/backup/recovery tests | Partial |
| NFR-REL-02 | Crash safety | P0 | Interrupted operations recoverable from journals after restart | recovery crash tests, MV-08 | Planned |
| NFR-REL-03 | Multi-window consistency | P0 | No lost registry updates under concurrent writers; changes visible in other windows ≤ 3 s | storage concurrency tests | Planned |
| NFR-SEC-01 | Security model compliance | P0 | All controls of SECURITY_MODEL.md; release gate 2 | security suite + review | Partial |
| NFR-PRIV-01 | Privacy by default | P0 | No telemetry; identity stored only with consent; e-mail hidden in UI by default; redacted reports | tests + review | Partial |
| NFR-COMP-01 | VS Code floor | P0 | Works on VS Code ≥ 1.94.0 (official extension's floor) | e2e matrix | Planned |
| NFR-COMP-02 | Claude Code versions | P0 | Gates per COMPATIBILITY_MATRIX; untested newer versions flagged, not blocked | compat tests | Planned |
| NFR-COMP-03 | Platforms | P1 | macOS (arm64/x64), Windows 11, Linux | CI matrix (simulated locally) | Partial |
| NFR-A11Y-01 | Accessibility | P0 | Keyboard-only flows; accessible names; no colour-only state; High Contrast via theme colours | UX review | Planned |
| NFR-L10N-01 | Localization | P0 | 100 % of manifest and runtime strings in English and Arabic; parity test in CI | l10n parity test | Partial (manifest) |
| NFR-MAINT-01 | Maintainability | P0 | Layered modules, DI, strict TypeScript, ≥ 85 % coverage (≥ 90 % critical) | CI gates | Partial |
| NFR-MAINT-02 | Repository as single source of truth | P0 | PROJECT_STATE, TASK_REGISTRY, ADRs, TEST_REPORT kept current after each batch | review | Partial |
| NFR-SUPPLY-01 | Supply chain | P0 | Pinned dev deps, audit gate, SHA-pinned actions, VSIX allow-list, secret scan | CI | Partial |
