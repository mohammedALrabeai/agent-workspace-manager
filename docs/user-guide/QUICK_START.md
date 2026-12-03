# Quick start

This takes about five minutes. You need VS Code, Claude Code, and at least one Claude Code account that
you are authorized to use.

## 1. Open the Agent Workspace view

Select the **Agent Workspace** icon in the Activity Bar. You see five sections: **Accounts**,
**Workspaces**, **Sessions**, **Settings & Tools** and **Diagnostics**.

## 2. Import the account you already use

In **Accounts**, choose **Import Existing Account**, then **Default account**.

Importing does not sign you out and moves nothing. The account you already use with Claude Code now
appears as _Default account_.

## 3. Add a second account

Choose **Add Account…** and type a name, for example _Client A_.

- A private folder is created in `~/.claude-clients/`.
- A terminal opens and runs Claude Code's own sign-in for that folder. Complete the sign-in in your
  browser.
- When the terminal finishes, the extension asks Claude Code which account is signed in and shows the
  result.

The extension never sees your password or any token. It only waits for the terminal to finish.

## 4. Verify

Run **Verify All Accounts**. Each account shows what Claude Code reports: _verified_, _signed out_,
_different account signed in_, and so on.

## 5. Assign an account to your project

Open a project folder, then choose **Assign Account to This Workspace…** and pick an account.

From now on, terminals in a window that has this project open start with the assigned account. The
assignment is stored on your computer only, never inside the project.

## 6. Start Claude Code

Run **Open Claude Code in Terminal**. Claude Code starts in a terminal named after the account
(for example _Claude Code · Client A_).

The status bar shows the account of the window. Select it to switch.

## What next

- Use two projects with two accounts at the same time: open each project in its own window. Each window
  keeps its own account for terminals.
- Want the Claude Code _panel_ to use an account? See
  [Workspaces and switching](WORKSPACES_AND_SWITCHING.md#the-claude-code-panel).
- Need to continue a conversation with another account? See
  [Sessions and history](SESSIONS_AND_HISTORY.md#sharing-history-between-accounts).
