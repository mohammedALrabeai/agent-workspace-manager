# Agent Workspace Manager

**Multiple accounts. Seamless workflows.**

Manage multiple coding accounts, assign accounts to workspaces, and preserve local conversation history
through secure authentication isolation and intuitive workspace management — for **Claude Code** in Visual
Studio Code.

> Agent Workspace Manager is an independent, free extension published by Intshar Marketing Agency. It is not
> affiliated with, sponsored by, or endorsed by Anthropic, PBC or Microsoft Corporation. It works with Claude
> Code, which you install and sign in to separately, through Anthropic's own sign-in flow and under
> Anthropic's terms. Agent Workspace Manager never asks for, reads, stores or transmits your passwords,
> tokens, API keys or verification codes.

> إضافة «Agent Workspace Manager» إضافةٌ مستقلة ومجانية تنشرها «Intshar Marketing Agency»، وهي غير تابعة لشركة
> Anthropic, PBC ولا لشركة Microsoft Corporation، ولا تحظى برعاية أيٍّ منهما أو تأييدها. تعمل الإضافة مع برنامج
> Claude Code الذي تثبّته وتسجّل الدخول إليه بنفسك بشكل منفصل، من خلال مسار تسجيل الدخول الخاص بشركة Anthropic
> ووفق شروطها. ولا تطلب الإضافة كلمات المرور أو رموز الوصول أو مفاتيح API أو رموز التحقق، ولا تقرؤها ولا تخزّنها
> ولا ترسلها.

## Why

If you use more than one Claude Code account — personal and work, or one account per client — you normally
sign out and in again, or juggle `CLAUDE_CONFIG_DIR` and settings by hand. Agent Workspace Manager does this
for you using the method Claude Code documents for staying signed in to several accounts at once: **one
configuration folder per account**.

## Features

- **Accounts side by side** — import the account you already use (without signing out) and add more; each
  account lives in its own folder (`~/.claude-clients/<name>`). Sign-in always happens inside Claude Code in a
  visible terminal.
- **Honest status** — "verified 2 hours ago", "signed out", "different account signed in", "credentials from
  environment". The extension distinguishes the account you _selected_ from the account it has _verified_.
- **Workspace assignments** — assign an account to each project; when you open the project again, its
  terminals use that account. Assignments are stored on your computer only, never in the project.
- **Terminals per window** — every terminal in a window gets the window's account; "Open Claude Code in
  Terminal" starts Claude Code directly with the chosen account.
- **Claude Code panel** — on explicit request, point the official Claude Code panel at an account (this applies
  to every window of your VS Code profile; use one VS Code profile per account to run panels for different
  accounts side by side).
- **Conversations** — see the local Claude Code conversations of the current project per account, search
  them, resume them, or continue the latest one.
- **History stays isolated** — optionally allow selected accounts to see one project's conversations and
  continue one in their own account. Nothing is linked or merged: a conversation is forked or copied only
  after you confirm a dialog that names both accounts.
- **Safety net** — automatic backups before sensitive changes, journaled operations that can be recovered
  after a crash, and "Restore Original VS Code Settings".
- **Diagnostics** — installation and version checks, conflicting settings and environment variables, history
  and backup integrity, and a redacted report you can review before sharing.
- **English and Arabic** — the whole interface is available in both languages.

## Getting started

1. Install Claude Code (version **2.1.317 or newer** for sign-in checks) from the official documentation.
2. Open the **Agent Workspace** view in the Activity Bar, or run **Agent Workspace: Get Started**.
3. **Import Existing Account** to manage the account you already use.
4. **Add Account…** to create another isolated account and sign in to it in the terminal that opens.
5. **Assign Account to This Workspace…** in each project.

The status bar shows the window's account (`$(account) Client A`); click it to switch.

## Documentation

- [User guide](docs/user-guide/README.md): installation, quick start, accounts, workspaces and switching,
  sessions and history, backup and recovery, security and privacy, troubleshooting, FAQ.
- [دليل المستخدم بالعربية](docs/user-guide/ar/USER_GUIDE.md)

## Commands (selection)

| Command                                                                     | What it does                                                            |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Agent Workspace: Add Account…                                               | Creates an isolated account folder and offers to sign in                |
| Agent Workspace: Import Existing Account…                                   | Registers the default account or an existing folder                     |
| Agent Workspace: Verify All Accounts                                        | Asks Claude Code which account each folder is signed in to              |
| Agent Workspace: Switch Account for This Window…                            | Changes the account used by this window's terminals                     |
| Agent Workspace: Assign Account to This Workspace…                          | Remembers the account for this project                                  |
| Agent Workspace: Open Claude Code in Terminal                               | Starts Claude Code with the window's account                            |
| Agent Workspace: Use This Account in the Claude Code Panel (Whole Profile)… | Points the official panel at an account (explicit, profile-wide)        |
| Agent Workspace: Resume Session / Continue Latest Session                   | Resumes local conversations                                             |
| Agent Workspace: Configure History Sharing for This Workspace…              | Allows selected accounts to see and import this project's conversations |
| Agent Workspace: Run Diagnostics / Export Diagnostic Report…                | Checks and redacted reports                                             |
| Agent Workspace: Restore Original VS Code Settings…                         | Undoes the panel setting changes before uninstalling                    |

## Settings (selection)

All settings that influence execution are machine-scoped (they cannot be changed by a workspace).

| Setting                                                 | Default             | Purpose                                             |
| ------------------------------------------------------- | ------------------- | --------------------------------------------------- |
| `agentWorkspaceManager.claude.executablePath`           | empty (auto)        | Path of the Claude Code executable                  |
| `agentWorkspaceManager.accounts.root`                   | `~/.claude-clients` | Where new account folders are created               |
| `agentWorkspaceManager.verification.verifyOnWindowOpen` | `false`             | Check the window's account once when a window opens |
| `agentWorkspaceManager.terminal.applyToNewTerminals`    | `true`              | Give this window's terminals the window's account   |
| `agentWorkspaceManager.sessions.showPreviews`           | `true`              | Show the first words of each conversation           |
| `agentWorkspaceManager.history.enableGlobalSharing`     | `false`             | Advanced: sharing across all projects               |
| `agentWorkspaceManager.statusBar.showIdentityInTooltip` | `false`             | Show the e-mail address in the status bar tooltip   |

## Data & privacy

1. **When data is accessed or transmitted.** Agent Workspace Manager (AWM) transmits no data to Intshar
   Marketing Agency or to any third party, neither when you act nor in the background. When _you_ start or
   resume a session, AWM launches Claude Code (installed by you). Claude Code then sends your prompts, code
   and conversation context to Anthropic, or to the cloud provider you configured, under _your_ account and
   _that_ provider's terms.
2. **Categories and scope.** AWM reads, only on your device: the account folders you register (names and
   paths); Claude Code session files in those folders (at most the first and last 64 KiB of each) to list and
   resume conversations; and the output of `claude --version` and, when you ask for a check,
   `claude auth status` (which can include your account e-mail address and organization). AWM never reads
   credential files or your system keychain. AWM writes its own local data (account labels, workspace
   assignments, sharing choices, backups and operation journals in `~/.agent-workspace-manager/`) and, only
   with your explicit approval, the Claude Code extension setting `claudeCode.environmentVariables`.
3. **Use, storage, retention, sharing.** This information is used only to provide AWM's features. It is stored
   locally, kept until you remove it, and never shared. Uninstalling does not delete it.
4. **Where it goes.** It stays on your device; AWM registers nothing for Settings Sync.
5. **Anonymization.** Not applicable, because AWM sends no data off your device.
6. **Questions.** See [PRIVACY.md](PRIVACY.md).

## Known limitations

- The official Claude Code panel follows one account per VS Code profile (its setting is machine-scoped);
  per-window accounts are guaranteed for terminals.
- Environment credentials (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, provider flags…) override folder
  sign-ins; the extension warns about them.
- Projects whose paths differ only in non-Latin letters or punctuation share one Claude Code history folder;
  the extension matches conversations by their recorded folder and shows such collisions.
- Renaming or moving an account folder signs it out on macOS (the sign-in is tied to the folder path).
- Remote windows, WSL, containers, VS Code for the Web and VS Code forks are not supported in this version.
- Claude Code deletes transcripts older than `cleanupPeriodDays` (30 days by default).

Full list: [docs/progress/KNOWN_ISSUES.md](docs/progress/KNOWN_ISSUES.md).

## Security

No credential handling, no network code, no shell execution, no silent deletion. Report vulnerabilities as
described in [SECURITY.md](SECURITY.md).

## Support

Questions and problems: open an issue in the project repository and attach the redacted report from
**Agent Workspace: Export Diagnostic Report…** (review it first; never include tokens, account names or
conversation content). Security reports: see [SECURITY.md](SECURITY.md).

## Legal

Provided "as is" under the MIT License. Each account you use is governed by its own agreement with
Anthropic and by your organization's policies; use only accounts you are authorized to use, do not share
accounts, and do not use multiple accounts to get around usage limits — Agent Workspace Manager never
switches accounts automatically. Anthropic, Claude and Claude Code are trademarks of Anthropic, PBC.
Microsoft, Visual Studio Code and VS Code are trademarks of the Microsoft group of companies.

Publisher: Intshar Marketing Agency · https://intshar.sa
