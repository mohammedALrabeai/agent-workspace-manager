# Frequently asked questions

## General

**Is this an official Anthropic or Microsoft product?**
No. Agent Workspace Manager is an independent, free extension published by Intshar Marketing Agency. It is
not affiliated with, sponsored by, or endorsed by Anthropic, PBC or Microsoft Corporation.

**Does it cost anything?**
No. The extension is free. Each Claude Code account is governed by its own agreement with Anthropic.

**How does it keep accounts apart?**
It uses the method Claude Code itself documents: one configuration folder per account, selected with the
`CLAUDE_CONFIG_DIR` environment variable. The extension sets that variable for the terminals it starts and
for the terminals of the window. It does not copy, extract or swap credentials.

**Does it see my password or tokens?**
No. You sign in inside Claude Code, in a terminal and your browser. The extension only waits for the
terminal to close and then asks Claude Code which account is signed in.

**Does it send any data anywhere?**
No. It has no telemetry and no network code. Claude Code itself talks to Anthropic when you use it, exactly
as it does without this extension.

## Accounts

**Can two accounts be used at the same time?**
Yes. Open each project in its own window; every window has its own account for terminals. For the Claude
Code _panel_, use one VS Code profile per account (see below).

**Will importing my current account sign me out?**
No. Importing registers the folder as it is. Nothing is moved or changed.

**Does the extension switch accounts when I hit a usage limit?**
No, and it never will. Accounts change only when you choose a different one. Do not use several accounts
to get around usage limits; each account is governed by its own agreement with Anthropic.

**Why does an account say "verification required" although I am signed in?**
The extension shows _verified_ only after Claude Code confirmed the sign-in, and it accepts a confirmation
for 24 hours by default. Run **Verify Account**.

**Why can I not check sign-ins with my Claude Code version?**
Versions older than 2.1.317 could sign an account out when a status check was interrupted. The extension
refuses to run the check with them. Update Claude Code.

**Can I rename an account?**
Yes, with **Rename Account…**. This changes the name shown in VS Code. Do not rename the folder itself:
Claude Code ties the sign-in to the exact folder path.

**What happens to my data when I remove an account?**
Nothing. **Remove Account from Manager…** only removes the entry from the list. The folder, its
conversations and its sign-in stay on your computer.

## Windows, terminals and the panel

**Why does the Claude Code panel not follow the window's account?**
The official Claude Code extension reads its account folder from a setting that applies to the whole VS Code
profile. The extension therefore changes the panel account only when you ask, tells you that every window
of the profile is affected, and shows the result as _applied (not verified)_.

**How do I use panels for two accounts side by side?**
Create one VS Code profile per account (_File → Profiles_), open each project in a window of the matching
profile, and run **Use This Account in the Claude Code Panel (Whole Profile)…** once in each profile.

**Why does the status bar not say "Claude"?**
The status bar shows the name you gave the account. The extension avoids using Anthropic's product names
as its own labels.

**Does it work over SSH, in WSL, in dev containers or in the browser?**
Not in this version. It manages accounts in local desktop windows only and tells you when a window is not
supported.

**Does it work in editors based on VS Code?**
Only Visual Studio Code is tested and supported in this version.

## Conversations

**Where are my conversations stored?**
Claude Code stores them in the account folder that created them, under `projects/`. The extension reads
them from there to list and resume them. It does not move them.

**Can account B see the conversations of account A?**
Not by default. History is isolated. You can allow selected accounts to see one project's conversations
with **Configure History Sharing for This Workspace…**.

**What exactly happens when I continue a conversation in another account?**
After you confirm a dialog that names both accounts, Claude Code starts a new session (a fork) in the
target account's history, or a copy of the conversation's files is added to it. The original stays
unchanged. From then on the conversation is data of the target account and is sent to Anthropic under that
account.

**Why can some conversations not be moved?**
Claude Code marks conversations of organizations with limited data retention as restricted. The extension
never moves those to another account.

**A conversation disappeared. Did the extension delete it?**
No. The extension never deletes conversations. Claude Code removes conversations older than its
`cleanupPeriodDays` setting (30 days by default).

## Safety

**What does the extension change on my computer?**
Its own data folder (`~/.agent-workspace-manager/`), a new empty folder for each account you add, and —
only after you confirm — the setting `claudeCode.environmentVariables` and a conversation copy in a target
account. See [Security and privacy](SECURITY_AND_PRIVACY.md).

**Can I undo everything?**
Yes. **Restore Original VS Code Settings…** restores the one setting the extension may have changed, and
uninstalling removes the extension. Your account folders keep working with Claude Code directly.

**Is my data deleted when I uninstall?**
No. Account folders and the extension's data folder stay on your computer until you delete them yourself.

**What if VS Code crashes in the middle of an operation?**
The operation is recorded step by step. The next time a window opens, the extension offers
**Recover Interrupted Operations…**; nothing is recovered without your choice.

**A workspace I opened is not trusted. Can it use my accounts?**
No. In Restricted Mode, switching accounts, starting Claude Code, and importing or sharing history are
blocked, and a project cannot change the settings that decide what the extension runs.
