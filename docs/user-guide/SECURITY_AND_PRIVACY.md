# Security and privacy

Agent Workspace Manager is a launcher and an organizer. It starts the Claude Code program that you
installed, with the account folder you chose, and it keeps a local list of your accounts and projects. It
is not involved in signing in, and it does not talk to any server.

## What the extension never does

- It never asks for, reads, stores, logs or transmits passwords, tokens, API keys, OAuth codes or
  verification codes.
- It never reads or copies Claude Code credential files, and it never reads your system keychain
  (macOS Keychain, Windows Credential Manager, Linux secret service).
- It never signs you out, and it never switches accounts on its own — not on a usage limit, not on an
  error, not in the background.
- It never sends data off your computer. There is no telemetry, no analytics and no network code.
- It never modifies Claude Code, the official Claude Code extension or VS Code itself, and it never
  changes environment variables of your operating system.
- It never deletes your files. Where something has to be replaced, the current item is moved to a
  quarantine folder.
- It never links or merges the folders of different accounts.

## What it reads

| Data                                                                                         | Why                                                                                                   |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Names and paths of the account folders you register                                          | To start Claude Code with the right folder                                                            |
| Claude Code conversation files in those folders (at most the first and last 64 KiB of each)  | To list, search and resume conversations                                                              |
| The `cleanupPeriodDays` value in an account folder's settings                                | To show how long conversations are kept                                                               |
| Output of `claude --version`                                                                 | To find Claude Code and check its version                                                             |
| Output of `claude auth status`, only when you ask for a check                                | To show which account a folder is signed in to. This can include your e-mail address and organization |
| Names (never values) of environment variables that override sign-ins                         | To warn about conflicts                                                                               |
| The VS Code settings `claudeCode.environmentVariables` and the terminal environment settings | To detect conflicts and to apply the panel account when you ask                                       |

## What it writes

| Location                                              | Content                                                                                                                                       |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.agent-workspace-manager/`                         | Account names and folder paths, the result of the last check, workspace assignments, sharing choices, backups, journals and quarantined items |
| `~/.claude-clients/<name>/`                           | An empty folder for each account you add. Claude Code fills it when you sign in                                                               |
| A target account's history folder                     | A conversation copy, only when you confirm **Import a Copy into Another Account…**                                                            |
| The VS Code setting `claudeCode.environmentVariables` | Only when you confirm **Use This Account in the Claude Code Panel (Whole Profile)…**                                                          |
| VS Code's own extension state                         | Small per-profile facts, such as whether the getting-started guide was shown                                                                  |

Nothing is written into your projects, and nothing is registered for Settings Sync.

If you choose _Remember_ for an account's identity, its e-mail address and organization are stored in the
registry file on your computer so that you can be warned about a different sign-in later. Choose
_Do not remember_ to store nothing about the identity.

## What happens when you use Claude Code

When _you_ start or resume a session, the extension launches Claude Code. Claude Code then sends your
prompts, code and conversation context to Anthropic, or to the cloud provider you configured, under _your_
account and that provider's terms. This is Claude Code's normal behavior, with or without this extension.

Continuing or importing a conversation under another account sends that conversation to Anthropic under
the other account, where different rules for data use, retention and administrator access may apply. That
is why the extension shows a confirmation dialog naming both accounts every time, and why history is
isolated by default.

## Workspace Trust

In Restricted Mode (an untrusted workspace) you can look at accounts and sessions. Switching accounts,
starting Claude Code, importing or sharing history, restoring backups and changing settings are blocked.
All settings that influence what the extension runs are machine-scoped, so a project cannot set them, and
workspace content is never used to choose a program or to build a command.

## How processes are started

Claude Code is started directly, with a fixed list of arguments and no shell in between, from a program
path that is validated first. Terminals for an account receive that account's folder in their environment.
Credential variables that already exist in your environment (for example `ANTHROPIC_API_KEY`) are not
changed behind your back: the extension reports them, because they override the sign-in of every account,
and leaves the decision to you.

## Logs and diagnostic reports

- **Show Logs** opens the extension's log. E-mail addresses, home-folder paths and token-shaped text are
  redacted before anything is logged. Conversation contents are never logged.
- **Export Diagnostic Report…** shows you the report before it is saved. E-mail addresses, user names and
  home paths are redacted by default (`agentWorkspaceManager.diagnostics.redactReports`). Review the
  report before you share it with anyone.

## Your responsibilities

- Use only accounts you are authorized to use, and do not share accounts.
- Do not use several accounts to get around usage limits.
- Move conversations between accounts only when your employer's or client's policies allow it.
- Protect your computer: anyone who can use your user account can use the signed-in Claude Code accounts,
  with or without this extension.

## Reporting a security problem

See [SECURITY.md](../../SECURITY.md) in the repository. For the complete privacy statement see
[PRIVACY.md](../../PRIVACY.md).

Agent Workspace Manager is an independent product of Intshar Marketing Agency. It is not affiliated with,
sponsored by, or endorsed by Anthropic, PBC or Microsoft Corporation.
