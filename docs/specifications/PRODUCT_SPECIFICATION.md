# Product Specification — Agent Workspace Manager

Version 1.0 · 2026-12-02 · Owner: Intshar Marketing Agency (وكالة قمة الانتشار للتسويق) · Publisher id `intshar`
· Extension id `intshar.agent-workspace-manager` · Free, local-first · English (primary), Arabic (secondary).

Tagline: **Multiple accounts. Seamless workflows.**

## Problem

Developers with several Claude Code accounts (personal, employer, one per client) must sign out and in, or
juggle `CLAUDE_CONFIG_DIR` and settings by hand. VS Code profiles alone do not isolate authentication, and
isolating config folders makes earlier conversations "disappear" from the other account. Competing tools
often copy credentials or switch accounts automatically to dodge usage limits — both unacceptable.

## Solution

A native VS Code extension that:

1. keeps several Claude Code accounts signed in side by side, each in its own folder (the officially
   documented mechanism), with sign-in done only through Claude Code itself;
2. remembers which account each project uses and applies it to that window's terminals, with an explicit,
   profile-wide option for the official Claude Code panel;
3. shows each project's local conversations per account, resumes them, and — only under an explicit
   sharing policy — lets selected accounts continue one another's project conversations through explicit,
   consented imports;
4. protects data with previews, backups, journals and rollback, and explains every state honestly
   (selected vs verified).

## Users

- **Freelancer/agency developer** with one account per client (primary persona; Intshar's own use case).
- **Employee** with a company Team/Enterprise seat plus a personal plan.
- **Arabic-speaking developers** (first account manager with Arabic UI).

## Scope v1.0

Accounts (add/import/discover/verify/edit/remove), official sign-in, window account switching (terminals),
panel account (explicit, profile-wide), workspace bindings (folders, workspace files, worktrees), session
browser and resume, per-project sharing with fork/copy import, backups/recovery, diagnostics, onboarding
walkthrough, English + Arabic, Workspace Trust, VS Code Desktop on macOS/Windows/Linux.

## Out of scope v1.0

Remote/WSL/containers/web, Cursor/Windsurf claims, other agents (Codex, Gemini — extension point only),
usage/quota display, automatic switching of any kind, sharing through links, cloud/background session
transfer, any server or telemetry.

## Success criteria

Specification §30 acceptance criteria (AC-001…AC-045) as tracked in `docs/releases/RELEASE_CRITERIA.md`.
