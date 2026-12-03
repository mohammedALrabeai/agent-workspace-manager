# UX Guidelines

Version 1.0 · 2026-12-02 · Applies to every surface of the extension. Native VS Code UI only (ADR-0005).

## 1. Principles

1. **Never surprise.** No account changes, no file changes and no CLI runs without a user action or an
   approved binding. Every sensitive action shows what will happen before it happens.
2. **Show facts, not hopes.** Distinguish _selected_ from _verified_; label the panel account as _applied (not
   verified)_; show "verified 2 h ago" instead of a bare check mark.
3. **One obvious next step.** Every error, empty state and warning offers exactly one primary action
   (sign in, verify, choose account, trust workspace, run diagnostics, recover).
4. **Respect privacy on screen.** E-mail addresses are hidden by default in the status bar tooltip; the
   Sessions view shows only the window account's sessions unless sharing is configured.
5. **Accessible by default.** Never use colour alone; every icon-only control has an accessible label; all
   flows are keyboard-operable (Quick Picks, Input Boxes, tree navigation).

## 2. Surfaces

### Activity Bar container "Agent Workspace"

| View             | Root items                                                                                                                                                                                                     | Item actions                                                                                                                                                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts         | one item per account: icon (colour dot), label, description = health text ("verified 2h ago", "signed out", "mismatch"), tooltip with folder (~ path), identity (if remembered and allowed), last verification | inline: Verify, Sign in (when signed out); context: Use in this window, Open Claude terminal, Show details, Rename, Colour, Set default, Reveal folder, Remove from manager, Archive folder (managed) |
| Workspaces       | "This workspace" group (binding or "not assigned"), "All assignments" group                                                                                                                                    | inline: Change; context: Relink (missing), Open in new window, Remove assignment                                                                                                                      |
| Sessions         | grouped by account (window account first; other accounts only with sharing) → sessions sorted by last modified; description = relative time + branch; health badges                                            | inline: Resume (own sessions); context: Continue in another account, Import a copy, Copy ID, Reveal file                                                                                              |
| Settings & Tools | History policy, Backups & restore, Account preferences, Platform settings, Language, Advanced                                                                                                                  | each item runs a command or opens filtered settings                                                                                                                                                   |
| Diagnostics      | categories → checks with severity icons                                                                                                                                                                        | Run diagnostics, Export report, per-check recovery action                                                                                                                                             |

Empty states use `viewsWelcome` (no buttons inside trees). Restricted Mode and remote/web notices use
`TreeView.message`. Badges (`TreeView.badge`) only for attention-needed counts (pending recovery, conflicts).

### Status bar

- Text: `$(account) <label>` + state suffix: `· verify` (verification required), `· reload`, `$(warning)` for
  conflict/error/mismatch, `$(sync~spin)` while switching. No account: `$(account) No account`.
- Tooltip (Markdown): selected account, verification time, terminal state, panel account and its source,
  conflicts, identity only when `statusBar.showIdentityInTooltip` is on; links to Switch / Verify / Diagnostics.
- Background: `statusBarItem.warningBackground` only for broken bindings or conflicts; never for normal
  states. `accessibilityInformation` is a full sentence ("Claude Code account for this window: Client A,
  verified 2 hours ago").

### Quick Picks

- Account picker: separators "This workspace", "Accounts", "Actions"; each item = colour icon + label +
  description (health) + detail (~ path); buttons for Verify/Details; last items "Add account…", "Import…".
- Never preselect a different account than the current one.

### Dialogs

- Modal `showWarningMessage` with `detail` for: panel account change (profile-wide), cross-account
  continue/import, restore backup, remove account, archive folder, stop sharing. Buttons use explicit verbs
  ("Use Client A in the panel"), the safe option is Cancel (Esc).
- Consent text for cross-account actions names **both accounts and organizations**, states that the
  conversation becomes the target account's data and will be sent to Anthropic under that account, and
  mentions that secrets in tool output travel with it (LEGAL_COMPLIANCE.md §4.4).

### Notifications

- Information: completed actions with an optional follow-up ("Account added. Sign in now?").
- Warning: degraded states with one action. Error: AwmError message + likely cause + "Show details" (opens
  logs) + recovery action. Never show stack traces. Never stack more than one notification per action.

### Terminals

- Name `Claude Code · <label>`, icon `account`, colour from the account colour; transient; the CLI runs
  directly (no shell) so closing the terminal ends it.

## 3. Writing style

- Plain, short sentences; verbs on buttons; "Claude Code" only as a factual product reference (ADR-0014).
- Times relative ("2 hours ago") with absolute time in tooltips; paths with `~`.
- Arabic strings are full translations (not transliterations); product and command names in Latin script
  (Agent Workspace Manager, Claude Code, VS Code) stay as-is inside Arabic text.
