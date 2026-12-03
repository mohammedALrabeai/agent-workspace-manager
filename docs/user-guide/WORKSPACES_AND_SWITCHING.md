# Workspaces and switching

## The account of a window

Every VS Code window has one **window account**. It decides which Claude Code account the terminals of
that window use. The status bar shows it; select the status bar item to switch.

The account of a window is chosen in this order:

1. the account you selected for this window with **Switch Account for This Window…**;
2. otherwise the account assigned to the workspace that is open in the window;
3. otherwise the default account, if you set one;
4. otherwise no account — the extension asks you to choose instead of guessing.

If the assigned account is no longer available, the extension does not fall back silently. It tells you and
offers **Choose Account…**.

## Assign an account to a workspace

**Assign Account to This Workspace…** remembers the account for the project that is open.

- Assignments are stored in the extension's local registry on your computer. Nothing is written to
  `.vscode/`, to the workspace file or to any file that could be committed or shared.
- Git worktrees of the same repository inherit the assignment of the main worktree.
- An unsaved multi-root workspace has no stable identity; save it to a file first.

Related commands:

| Command                                       | What it does                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| Remove Account Assignment from This Workspace | The workspace goes back to the default account                         |
| Show All Workspace Assignments                | Lists every assignment; change, remove or open one                     |
| Relink Moved Workspace…                       | Points the assignment of a moved or renamed folder at its new location |
| Use the Workspace's Assigned Account          | Switches the window back to the assigned account                       |
| Use the Default Account                       | Switches the window to the default account                             |

## Switch the account of a window

**Switch Account for This Window…** changes the account for this window only. Other windows keep their own
accounts.

After a switch the extension checks the sign-in of the chosen account. If the check cannot confirm it, the
window shows the account as selected but not confirmed, and offers **Verify** or **Sign In**. The extension
never switches accounts on its own — not on a usage limit, not on an error, not in the background.

Terminals that are already open keep the account they were started with. New terminals use the new
account.

## Terminals

- **Open Claude Code in Terminal** starts Claude Code directly with the window's account. The terminal is
  named after the account, for example _Claude Code · Client A_.
- **Open Terminal with Account…** opens your normal shell with the environment of an account you choose,
  for example to run `claude` commands by hand.
- With `agentWorkspaceManager.terminal.applyToNewTerminals` turned on (the default), terminals you open
  yourself in the window also receive the window's account. No settings file is changed for this.

If your shell start-up files set `CLAUDE_CONFIG_DIR` themselves, they can override the window's account in
terminals you open by hand. The diagnostics report such conflicts.

## The Claude Code panel

The official Claude Code extension reads its account folder from a setting that applies to the whole
VS Code profile, not to a single window. Agent Workspace Manager therefore treats the panel separately:

- **Use This Account in the Claude Code Panel (Whole Profile)…** changes the setting
  `claudeCode.environmentVariables` after you confirm a dialog. The dialog names the account, tells you
  that every window of the profile is affected, and backs up the current value first.
- The panel account is shown as **applied (not verified)**: the extension cannot check which account the
  panel really uses, so it does not claim to know.
- **Restore the Previous Claude Code Panel Account…** undoes the change.
- Reload the window after a change so that the panel picks it up.

**Panels for different accounts at the same time:** create one VS Code profile per account
(_File → Profiles_), open each project in a window of the matching profile, and apply the account to the
panel once in each profile.

## Restricted Mode

In a workspace you have not trusted, you can look at accounts and sessions, but switching accounts,
starting Claude Code, importing or sharing history and changing settings are blocked until you trust the
workspace. Workspace content is never used to choose a program or build a command.

A window in Restricted Mode keeps the account that you assigned to its folder earlier (or your default
account), so that a terminal you open there does not silently fall back to a different account. The
account cannot be changed or checked from that window, and nothing is started on your behalf.
