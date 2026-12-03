# Changelog

All notable changes to this project are documented here. The format follows Keep a Changelog; versions
follow Semantic Versioning.

## [1.0.0] — 2026-12-04

First public release. Same functionality as 1.0.0-rc.1 (see below for the feature list).

### Changed since 1.0.0-rc.1

- Publisher id `Intshar`, as registered on the Visual Studio Marketplace.
- Short description names Claude Code and states that the extension is independent.
- Marketplace metadata: icon, gallery banner, search keywords, Q&A linked to the issue tracker.
- Publisher named consistently as "Intshar Marketing Agency" in English and Arabic notices.
- Support and security channels documented: issue tracker, GitHub private vulnerability reporting,
  publisher website.

### State of validation

Automated tests, including end-to-end tests in a real VS Code, pass on macOS, Windows and Linux. With real
Claude Code accounts the publisher has so far tried adding an account and starting the sign-in on macOS;
the remaining manual checks are listed in `docs/marketplace/PUBLISHING_CHECKLIST.md`. Please report
problems through the issue tracker.

## [1.0.0-rc.1] — 2026-12-03 (release candidate, not published)

First release candidate. It becomes 1.0.0 only when the release criteria are met
(`docs/releases/RELEASE_CRITERIA.md`): manual validation with real accounts and the owner's decisions are
still open.

### Added

- **Accounts:** import the account you already use without signing out, add isolated accounts
  (`~/.claude-clients/<name>`), discover existing account folders, verify sign-ins through Claude Code
  (`claude auth status`), detect signed-out, expired, mismatched and environment-overridden accounts,
  rename, color, default account, remove from the manager without deleting anything, guided archive.
- **Sign-in:** always inside Claude Code in a visible terminal; one sign-in per account at a time.
- **Windows and terminals:** one account per window for terminals, "Open Claude Code in Terminal",
  "Open Terminal with Account", status bar item with selected-versus-verified states.
- **Claude Code panel:** apply an account to the official panel on explicit, profile-wide confirmation,
  with a backup and "Restore the Previous Claude Code Panel Account".
- **Workspaces:** assign accounts to projects (stored locally, never in the project), Git worktree
  inheritance, relink moved workspaces, no silent fallback when an assigned account is unavailable.
- **Sessions:** list, search and filter local conversations per account, resume, continue latest.
- **History policy:** isolated by default; per-project sharing for selected accounts; advanced global
  sharing; continue a conversation in another account (fork) or import a copy, each after a consent dialog
  that names both accounts.
- **Backup and recovery:** automatic backups before sensitive changes, manual backups, verification,
  selective restore with quarantine, journaled operations with roll-back after a crash, "Restore Original
  VS Code Settings", "Restore Safe Configuration".
- **Diagnostics:** 33 checks (installation, compatibility, environment, accounts, settings, workspace,
  history, backups, recovery) and a redacted report with preview.
- **Interface:** native views (Accounts, Workspaces, Sessions, Settings & Tools, Diagnostics), 55 commands,
  getting-started walkthrough, English and Arabic.
- **Documentation:** user guide (English and Arabic), privacy and security policies, Marketplace listing
  draft and publishing checklist.

### Security

- No credential handling, no network code, no telemetry, no shell execution, no silent deletion; enforced
  by lint rules and by static invariant tests over the product sources.
- Workspace Trust: switching accounts, starting Claude Code, importing or sharing history and changing
  settings are blocked in Restricted Mode; every execution-relevant setting is machine-scoped.
- Imports are bound to the content the user confirmed, restricted conversations are never moved, and an
  interrupted import can no longer leave a partial conversation behind (fixes from the data-safety
  review; see `docs/releases/SECURITY_REPORT.md`).
- The registry file tolerates windows of different extension versions: content written by a newer version
  is never stripped or moved aside, and a backup is never restored over it.

### Known limitations

See README "Known limitations" and `docs/progress/KNOWN_ISSUES.md`. The automated tests, including the
end-to-end tests in a real VS Code, pass on macOS, Windows and Linux in CI; nothing has been validated yet
with real Claude Code accounts or by hand on Windows and Linux.
