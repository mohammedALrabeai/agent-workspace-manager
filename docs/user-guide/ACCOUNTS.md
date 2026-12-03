# Accounts

An _account_ in Agent Workspace Manager is a Claude Code configuration folder plus the name you give it.
Claude Code keeps each sign-in, its settings and its conversations inside such a folder, which is how
several accounts stay signed in at the same time.

## Import the account you already use

**Import Existing Account…** offers two choices:

- **Default account** — the account Claude Code uses when no folder is configured. Nothing is moved or
  changed, and you stay signed in.
- **Choose a folder…** — any existing Claude Code configuration folder, for example one you created
  earlier with `CLAUDE_CONFIG_DIR`. The folder is registered exactly as it is.

**Discover Existing Account Folders** lists folders that look like Claude Code accounts (in the accounts
folder, in your settings, or inherited by VS Code) so that you can import them without typing paths.

## Add a new account

**Add Account…** asks for a name that only you see, creates a private folder in `~/.claude-clients/`
(or in the folder set in `agentWorkspaceManager.accounts.root`), and offers to sign in.

**Sign In with Claude Code (Terminal)…** opens a terminal that runs Claude Code's own sign-in for the
account folder. You complete the sign-in in your browser. Agent Workspace Manager never asks for, reads or
stores passwords, tokens or verification codes; it waits until the terminal closes and then asks Claude Code
which account is signed in.

After the first successful check you can choose whether the extension should **remember the identity**
(e-mail address and organization) of the account. If you choose _Remember_, you are warned when a different
account is later signed in to the same folder. The identity is stored only on your computer.

## Status

| Status                             | Meaning                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| verified                           | Claude Code confirmed the sign-in; the time of the check is shown                            |
| verification required              | The account has not been checked yet, or the last check is too old                           |
| checking… / signing in…            | A check or a sign-in is running                                                              |
| signed out                         | Nobody is signed in to the folder                                                            |
| sign-in expired                    | The stored sign-in is past its validity                                                      |
| different account signed in        | The folder is signed in to another e-mail address or organization than the one you confirmed |
| credentials from environment       | A variable such as `ANTHROPIC_API_KEY` overrides the folder's sign-in                        |
| unsupported sign-in method         | The sign-in is not stored per folder (for example a cloud provider)                          |
| folder missing / folder not usable | The folder was moved, deleted or cannot be read                                              |

The extension distinguishes the account you **selected** from an account it has **verified**. An account is
never shown as verified unless Claude Code confirmed it.

## Verification

**Verify Account** and **Verify All Accounts** run `claude auth status` for the account folder. Checks run
only when you ask for them, when you switch accounts, and when you run the diagnostics with account checks.
They need Claude Code 2.1.317 or newer.

A verification is accepted for 24 hours by default (`agentWorkspaceManager.verification.maxAgeMinutes`).
To check the window's account once each time a window opens, turn on
`agentWorkspaceManager.verification.verifyOnWindowOpen`.

## Everyday actions

| Action                 | Notes                                                              |
| ---------------------- | ------------------------------------------------------------------ |
| Rename Account…        | Changes only the name shown in VS Code; the folder is not renamed  |
| Change Account Color…  | Color of the account's terminals and icons                         |
| Set as Default Account | The account used by windows whose workspace has no assignment      |
| Show Account Details   | Folder, last verification, last known sign-in, assigned workspaces |
| Reveal Account Folder  | Opens the folder in your file manager                              |

## Remove an account

**Remove Account from Manager…** removes the account from the list only. Nothing is deleted: the folder,
its conversations and its sign-in stay on your computer, and you can import the folder again later.
Workspace assignments that pointed to the account are shown as _account missing_ until you choose another
account.

## Archive an account folder

**Archive Account Folder…** is available for folders that Agent Workspace Manager created. It is a
two-step action:

1. **Sign out yourself.** The extension never signs out for you. Choose _Open Terminal to Sign Out_, run
   `claude auth logout` in that terminal, then run the command again.
2. **Remove and Archive.** The account is removed from the manager and its folder is moved to the
   extension's quarantine folder. Nothing is deleted; you can move the folder back at any time.

Folders that you imported are never archived or moved.

## Things to know

- **Do not rename or move account folders.** Claude Code ties each sign-in to the exact folder path; on
  macOS a renamed folder appears signed out.
- **The default account has no folder setting.** It is always started without `CLAUDE_CONFIG_DIR`.
- **Environment credentials win.** If `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` or a cloud-provider
  flag is set in your environment, Claude Code uses it instead of the folder's sign-in. The extension
  warns about this and the diagnostics list the variable names (never their values).
- **Use only accounts you are authorized to use.** Each account is governed by its own agreement with
  Anthropic and by your organization's policies. The extension never switches accounts automatically, and
  it must not be used to get around usage limits.
