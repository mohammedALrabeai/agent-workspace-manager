# Marketplace listing — Agent Workspace Manager

Prepared for the owner's review. **Nothing here has been published.** Publishing needs the owner's explicit
approval (see `PUBLISHING_CHECKLIST.md`).

## Identity

| Field                   | Value                                                                                                                              | Status                                                                                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Extension ID            | `Intshar.agent-workspace-manager`                                                                                                  | Fixed                                                                                                                                                                                                               |
| Publisher               | `Intshar` (Intshar Marketing Agency), https://marketplace.visualstudio.com/publishers/Intshar                                      | Created by the owner on 2026-12-04; the id is written in the manifest exactly as in that address                                                                                                                    |
| Display name            | Agent Workspace Manager                                                                                                            | Fixed                                                                                                                                                                                                               |
| Tagline                 | Multiple accounts. Seamless workflows.                                                                                             | Fixed                                                                                                                                                                                                               |
| Version                 | `1.0.0` for the first public release (development builds are `0.1.0`; release candidates are VSIX files named `…-1.0.0-rc.N.vsix`) | The Marketplace accepts only `major.minor.patch` versions, so a release candidate cannot be published under an `-rc` version                                                                                        |
| Pricing                 | Free                                                                                                                               | Fixed                                                                                                                                                                                                               |
| Licence                 | MIT                                                                                                                                | **Owner approval pending**                                                                                                                                                                                          |
| Categories              | AI, Other                                                                                                                          | Fixed                                                                                                                                                                                                               |
| Engine                  | VS Code `^1.94.0`                                                                                                                  | Fixed                                                                                                                                                                                                               |
| Repository / issues URL | `https://github.com/mohammedALrabeai/agent-workspace-manager`                                                                      | **Private** until the owner approves publishing; it must be public before the Marketplace release (the README links point into it). To be transferred to the Intshar organization later: update `package.json` then |
| Home page               | `https://intshar.sa`                                                                                                               | Owner to confirm                                                                                                                                                                                                    |

## Short description (manifest `description`)

> Use several Claude Code accounts side by side: an isolated sign-in for each account, an account for each
> workspace, and your local conversation history. Independent extension; not affiliated with Anthropic.

"Claude Code" is named in plain text because it is the product the extension works with; the same
sentence says that the extension is independent (`docs/research/LEGAL_COMPLIANCE.md` §5.2). Arabic
(`package.nls.ar.json`) is shown to users whose VS Code display language is Arabic.

## Keywords (manifest `keywords`)

`claude code`, `multiple accounts`, `multi-account`, `account switcher`, `accounts`, `workspace`,
`profiles`, `terminal`, `sessions`, `conversation history`, `ai coding agent`, `arabic`

"Claude Code" appears once, descriptively. The bare mark "claude", "anthropic", "official" and similar
words are deliberately not used as keywords.

## Long description

The Marketplace page shows `README.md`. It already contains, in this order: what the extension is, the
non-affiliation notice in English and Arabic, features, getting started, commands, settings, **Data &
privacy** (the six disclosure points), known limitations, security, and the legal notice.

Before publishing, the README needs:

1. **Real screenshots** of the product (see the plan below). The README currently has no images because
   screenshots must show the real product, taken with authorized accounts.
2. **The repository URL in `package.json` must be the one that is public at release time**, because
   `vsce` rewrites the README's relative links (`PRIVACY.md`, `SECURITY.md`, `docs/…`) into links to that
   repository. Re-check it after the planned transfer to the Intshar organization.

## Icon and banner

| Asset                     | File                                           | Status                                                           |
| ------------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| Product icon, 256×256 PNG | `resources/icons/icon.png` (source `icon.svg`) | Original mark in the Intshar palette; **owner approval pending** |
| Activity Bar icon         | `resources/icons/activity-bar.svg`             | Monochrome, follows the theme                                    |
| Gallery banner            | color `#040A36`, theme `dark`                  | Proposed                                                         |

The icon does not use any Anthropic or Microsoft logo or trade dress. The agency logos in
`resources/branding/` are not shipped in the extension; the owner may decide to use the Latin Intshar mark
as the Marketplace icon instead.

## Screenshot plan

Take these in a clean VS Code profile with the default Dark Modern theme, at 1280×800, with **demo account
names** ("Personal", "Client A", "Client B") and with the e-mail addresses hidden (the default: identity
is not shown in the status bar tooltip). Never show a real client name, a real e-mail address or
conversation content.

| #   | Shot                                                | Shows                                                   |
| --- | --------------------------------------------------- | ------------------------------------------------------- |
| 1   | Agent Workspace view, Accounts expanded             | Three accounts with _verified_ states and colors        |
| 2   | Status bar + Switch Account quick pick              | Per-window switching                                    |
| 3   | Workspaces section                                  | A project assigned to an account                        |
| 4   | Sessions section                                    | Conversations of the project grouped by account         |
| 5   | Consent dialog "Continue this conversation under …" | That nothing moves without an explicit, informed choice |
| 6   | Diagnostics section                                 | Installation, environment and settings checks           |
| 7   | The same view in Arabic                             | Arabic interface                                        |

An animated GIF is optional; keep it under 10 MB and under 20 seconds.

## Questions, support and contacts

| Purpose                     | Channel                                                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Q&A on the Marketplace page | the repository's issue tracker (`"qna"` in `package.json`)                                                        |
| Support                     | issue tracker, with the redacted diagnostic report                                                                |
| Security reports            | GitHub private vulnerability reporting (enable it when the repository is public); fallback: the publisher website |
| Privacy questions           | issue tracker without personal data, or the publisher website                                                     |

## Data disclosure summary (for the publisher form)

- Collects personal data: **No.** Nothing leaves the user's device.
- Telemetry: **None.**
- Network access by the extension: **None.** Claude Code, which the user installs separately, communicates
  with Anthropic under the user's own account.
- Local data: account labels and folder paths, workspace assignments, sharing choices, backups and
  journals in `~/.agent-workspace-manager/`.

## Legal notices that must stay on the page

- Not affiliated with, sponsored by, or endorsed by Anthropic, PBC or Microsoft Corporation (English and
  Arabic).
- Anthropic, Claude and Claude Code are trademarks of Anthropic, PBC. Microsoft, Visual Studio Code and
  VS Code are trademarks of the Microsoft group of companies.
- Use only accounts you are authorized to use; do not share accounts; the extension never switches
  accounts automatically and must not be used to get around usage limits.
