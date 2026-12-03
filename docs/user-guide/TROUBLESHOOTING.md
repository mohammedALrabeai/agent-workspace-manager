# Troubleshooting

Start with **Agent Workspace: Run Diagnostics**. The Diagnostics view groups its checks by Installation,
Compatibility, Environment, Accounts, Settings, Workspace, History, Backups and Recovery, and each finding
offers the action that fixes it. **Show Logs** opens the extension's log (already redacted).

## Common problems

### Claude Code was not found

Install Claude Code from Anthropic's official documentation, or set the full path of the program in
`agentWorkspaceManager.claude.executablePath`. The extension looks on your `PATH`, in the standard install
locations and — if `agentWorkspaceManager.claude.useOfficialExtensionBinary` allows it — inside the
official Claude Code extension.

### "The installed Claude Code version is not supported"

Sign-in checks need Claude Code **2.1.317 or newer**. Older versions could sign an account out when a
status check was interrupted, so the extension refuses to run the check with them. Update Claude Code. If
an old copy comes first on your `PATH`, point `agentWorkspaceManager.claude.executablePath` at the newer
one.

### An account shows "credentials from environment"

A variable such as `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN`, or a
cloud-provider flag, is set in the environment VS Code inherited. Claude Code uses it instead of the
sign-in of the account folder, for every account. Remove the variable from your shell start-up files or
from the VS Code settings, restart VS Code completely, and verify again. The diagnostics show the names of
the variables that were found.

### An account shows "different account signed in"

Someone signed in to the folder with another e-mail address or organization than the one you confirmed.
Either sign in again with the expected account, or verify and choose **Confirm This Identity** if the new
identity is the right one.

### An account shows "signed out" after its folder was renamed or moved

Claude Code ties each sign-in to the exact folder path. Put the folder back under its original path, or
sign in again in the new location. Do not rename account folders; use **Rename Account…**, which changes
only the name shown in VS Code.

### The terminal uses the wrong account

- Terminals that were already open keep the account they were started with. Open a new terminal.
- Your shell start-up files (`.zshrc`, `.bashrc`, PowerShell profile) may set `CLAUDE_CONFIG_DIR`
  themselves. Remove that line, or use **Open Claude Code in Terminal**, which starts Claude Code directly
  without running your shell.
- The _default_ account needs `CLAUDE_CONFIG_DIR` to be absent. If VS Code inherited the variable from the
  environment it was started from, the extension reports a conflict because it cannot remove an inherited
  variable from terminals you open yourself. Start VS Code from an environment without the variable.
- Check that `agentWorkspaceManager.terminal.applyToNewTerminals` is turned on.

### The Claude Code panel uses a different account than the terminal

This is expected. The panel follows one account per VS Code profile, and terminals follow the account of
their window. Use **Use This Account in the Claude Code Panel (Whole Profile)…** and reload the window, or
use one VS Code profile per account. See
[Workspaces and switching](WORKSPACES_AND_SWITCHING.md#the-claude-code-panel).

### A workspace lost its assignment after its folder was moved

Run **Relink Moved Workspace…** in the window that has the folder open at its new location.

### Conversations are missing from the Sessions view

- The view shows conversations of the project that is open, for the accounts that may be shown in this
  window. Check the filter (**Clear Session Filters**) and the history policy (**Show History Policy**).
- Only the newest conversations are listed (`agentWorkspaceManager.sessions.maxPerAccount`, 300 by
  default).
- Claude Code deletes conversations older than `cleanupPeriodDays` (30 days by default). The extension
  cannot bring them back.

### "This action is not available in Restricted Mode"

The workspace is not trusted. If you trust its contents, run **Workspaces: Manage Workspace Trust** and
trust it, then try again.

### "This window is not supported"

The extension manages accounts in local desktop windows only. Remote (SSH), WSL, container and web windows
are not supported in this version. Open the folder in a local window.

### Something was interrupted

Run **Recover Interrupted Operations…** and choose **Roll Back**. See
[Backup and recovery](BACKUP_AND_RECOVERY.md#recover-an-interrupted-operation).

### I want everything back the way it was

Run **Restore Safe Configuration…**, then **Restore Original VS Code Settings…**. Neither deletes anything
or signs any account out.

## Error codes

Every error message carries a code. The message in VS Code tells you the likely cause and what to do; this
table is a quick reference.

| Code               | Meaning                                                                        | What to do                                                                 |
| ------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| AWM-AUTH-001       | The account is not signed in                                                   | Sign in through Claude Code in a terminal                                  |
| AWM-AUTH-002       | A different account is signed in than expected                                 | Sign in with the expected account, or confirm the new identity             |
| AWM-AUTH-003       | The sign-in was cancelled                                                      | Start the sign-in again                                                    |
| AWM-AUTH-004       | The sign-in failed                                                             | Try again; read the messages in the sign-in terminal                       |
| AWM-AUTH-005       | Claude Code's answer could not be understood                                   | Update Claude Code, then run the diagnostics                               |
| AWM-AUTH-006       | The sign-in method cannot be kept separate per account                         | Use a Claude, Console or single sign-on account                            |
| AWM-AUTH-007       | An environment variable overrides the sign-in                                  | Remove the variable, then verify again                                     |
| AWM-AUTH-008       | The organization of the account changed                                        | Verify and check the organization                                          |
| AWM-AUTH-009       | The sign-in has expired                                                        | Sign in again                                                              |
| AWM-CFG-001        | The account folder is missing                                                  | Put the folder back, or import it from its new location                    |
| AWM-CFG-002        | The account folder cannot be used                                              | Check the folder and its permissions                                       |
| AWM-CFG-003        | Conflicting `CLAUDE_CONFIG_DIR` settings                                       | Run the diagnostics and remove the setting you do not need                 |
| AWM-CFG-004        | The local registry cannot be read                                              | Restore a backup, or update the extension                                  |
| AWM-CFG-005        | The account is already managed                                                 | Use the existing account                                                   |
| AWM-CFG-006        | The account no longer exists                                                   | Refresh the Accounts view                                                  |
| AWM-CFG-007        | The assigned account is not available                                          | Choose another account for the workspace                                   |
| AWM-CFG-008        | The settings change could not be applied                                       | Check your settings file for errors, then try again                        |
| AWM-CFG-009        | The workspace assignment no longer exists                                      | Refresh the Workspaces view                                                |
| AWM-CFG-010        | The workspace already has an assigned account                                  | Change the existing assignment, or relink it                               |
| AWM-CMP-001        | Claude Code was not found                                                      | Install it, or set its path in the settings                                |
| AWM-CMP-002        | The Claude Code version is not supported                                       | Update Claude Code                                                         |
| AWM-CMP-003        | The Claude Code extension is not installed                                     | Install it if you want to use the panel                                    |
| AWM-CMP-004        | The Claude Code extension is too old for a panel account                       | Update the Claude Code extension                                           |
| AWM-CMP-005        | The window is not supported                                                    | Use a local VS Code window                                                 |
| AWM-CMP-006        | The feature is not available here                                              | Run the diagnostics for details                                            |
| AWM-CMP-007        | Claude Code cannot be started safely from its location (Windows)               | Install it in a folder with a simple path, or set the path of `claude.exe` |
| AWM-FS-001 … 003   | A file or folder was not found, could not be read or could not be written      | Check that it exists, its permissions and the free disk space              |
| AWM-FS-004         | The path is outside the folders the extension may change                       | Choose a path inside an allowed folder                                     |
| AWM-FS-005 … 007   | A link points outside the allowed folders, is broken, or is not supported here | Use a real folder instead of a link                                        |
| AWM-FS-008         | A file is larger than the allowed limit                                        | Handle the file yourself                                                   |
| AWM-FS-009         | A file does not match its recorded checksum                                    | Use another backup                                                         |
| AWM-FS-010         | The destination already exists                                                 | Move or rename the existing item; the extension never overwrites it        |
| AWM-PERM-001       | Permission was denied                                                          | Check the permissions of the file or folder                                |
| AWM-PERM-002       | Not available in Restricted Mode                                               | Trust the workspace if you trust its contents                              |
| AWM-PERM-003       | The folder permissions are too open                                            | Restrict the folder to your user                                           |
| AWM-SES-001        | The conversation was not found                                                 | Refresh the Sessions view                                                  |
| AWM-SES-002        | The conversation file is damaged                                               | Open it in Claude Code, or restore it from a backup                        |
| AWM-SES-003        | The conversation format is not supported                                       | Update the extension and Claude Code                                       |
| AWM-SES-004        | The same conversation exists more than once                                    | Keep the copy you need; nothing is deleted for you                         |
| AWM-SES-005        | The target account already has this conversation                               | Continue the existing conversation in the target account                   |
| AWM-SES-006        | History sharing does not allow this                                            | Configure history sharing if you are allowed to                            |
| AWM-SES-007        | The conversation is in use                                                     | Close the other Claude Code session                                        |
| AWM-SES-008        | The conversation changed after you confirmed the import                        | Start the import again                                                     |
| AWM-NET-001        | The network is not available                                                   | Check your connection                                                      |
| AWM-VAL-001        | The input is not valid                                                         | Correct the value                                                          |
| AWM-CONC-001 … 003 | Another window or operation is working with the same data                      | Wait a moment, then try again                                              |
| AWM-PROC-001       | Claude Code could not be started                                               | Run the diagnostics                                                        |
| AWM-PROC-002       | Claude Code did not answer in time                                             | Try again in a moment                                                      |
| AWM-PROC-003       | Claude Code ended with an error                                                | Run the diagnostics, or read the terminal messages                         |
| AWM-TX-001         | An interrupted operation needs to be recovered                                 | Run **Recover Interrupted Operations…**                                    |
| AWM-TX-002         | An operation could not be undone completely                                    | Restore a backup; look in the quarantine folder                            |
| AWM-BAK-001        | The backup could not be created, so the operation was not started              | Free up disk space or check permissions                                    |
| AWM-BAK-002        | The backup is damaged                                                          | Use another backup                                                         |
| AWM-BAK-003        | The backup was not found                                                       | Choose another backup                                                      |
| AWM-INT-001        | Something unexpected went wrong                                                | Show the logs; report the problem with an exported diagnostic report       |

## Reporting a problem

1. Run **Export Diagnostic Report…** and review the report. It is redacted by default, but read it before
   you share it.
2. Describe what you did, what you expected and what happened, and include the error code.
3. Never include passwords, tokens, API keys or conversation contents.
