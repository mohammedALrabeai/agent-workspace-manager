# Design System

Version 1.0 · 2026-12-02 · Native VS Code components only; theme colours and codicons, so Dark, Light and
High Contrast themes work automatically.

## Brand

- Palette (from the owner-provided Intshar logos, `resources/branding/README.md`): navy `#101040` /
  `#000838`, sky blue `#00A0E8`, teal `#00E8E0`.
- Product icon: `resources/icons/icon.svg` → `icon.png` (256×256) — stacked account cards + switch indicator in
  the brand palette (pending owner approval). Activity Bar icon: `resources/icons/activity-bar.svg`
  (monochrome, `currentColor`).
- Agency logos are used only to credit the publisher; never as product icon without approval.

## Account colours → theme colours

| Account colour | Theme colour id (icons, terminal tab) |
| -------------- | ------------------------------------- |
| blue           | `terminal.ansiBlue`                   |
| green          | `terminal.ansiGreen`                  |
| yellow         | `terminal.ansiYellow`                 |
| orange         | `charts.orange`                       |
| red            | `terminal.ansiRed`                    |
| purple         | `charts.purple`                       |
| magenta        | `terminal.ansiMagenta`                |
| cyan           | `terminal.ansiCyan`                   |
| gray           | `disabledForeground`                  |

## State vocabulary (text + codicon, never colour alone)

| State                 | Codicon                | Text (EN)                     |
| --------------------- | ---------------------- | ----------------------------- |
| Verified / connected  | `pass`                 | verified · <time>             |
| Verification required | `circle-large-outline` | verification required         |
| Signed out            | `sign-in`              | signed out                    |
| Expired               | `history`              | sign-in expired               |
| Mismatch              | `warning`              | different account signed in   |
| Env override          | `key`                  | credentials from environment  |
| Unsupported auth      | `circle-slash`         | unsupported sign-in method    |
| Missing folder        | `folder-library`       | folder missing                |
| Verifying / switching | `sync~spin`            | checking… / switching…        |
| Error                 | `error`                | error (see details)           |
| Panel applied         | `window`               | panel: applied (not verified) |
| Conflict              | `warning`              | conflict                      |

## Iconography

Accounts `account`, workspaces `root-folder`, sessions `comment-discussion`, foreign session
`arrow-swap`, restricted session `lock`, backups `save`, recovery `debug-restart`, diagnostics `pulse`,
settings `gear`, history policy `shield`.

## Accessibility checklist

- `accessibilityInformation` on status bar item and tree items with icons conveying state.
- Tooltips repeat state in words. Focus order follows visual order. No information only in colour.
- High Contrast verified by using theme colours only (no hex values in code).

## RTL / Arabic

VS Code mirrors native widgets for RTL display languages where it supports them; the extension ships no
custom layout. Strings are complete Arabic sentences; Latin product names stay in Latin script. Paths and
identifiers are displayed as data (no bidi control characters are inserted or accepted in labels).
