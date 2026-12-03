# Sessions and history

Claude Code stores every conversation as a file inside the account folder that created it. The
**Sessions** view lists the conversations that belong to the project open in the window.

Only conversations stored on this computer are shown. Sessions that run in Anthropic's cloud, and
background or sub-agent activity inside a conversation, are not separate entries here; manage those in
Claude Code itself.

## Browse

Each account is a group; under it you see the conversations of the current project, newest first. A
conversation shows its title or first words, when it was last changed, its Git branch and its file status
(_readable_, _damaged file_, _unsupported format_, _file missing_ or _empty_).

- **Search Sessions…** searches titles, previews, branches and session IDs.
- **Filter Sessions by Account…** limits the list to selected accounts.
- **Reveal Session File** and **Copy Session ID** are in the context menu of a conversation.

Previews are read on your computer and never leave it. Turn them off with
`agentWorkspaceManager.sessions.showPreviews`. The extension reads at most the first and last 64 KiB of a
conversation file to build the list.

## Resume

- **Resume Session** opens a terminal and resumes the chosen conversation with the window's account. If
  the conversation belongs to a different account, nothing is resumed directly: the extension starts the
  confirmation flow described under
  [Continue a conversation in another account](#continue-a-conversation-in-another-account).
- **Continue Latest Session** resumes the most recent conversation of the window's account in this
  project.

The extension warns before resuming when a conversation changed in the last minute (it may be open
elsewhere — resuming it twice creates two diverging histories), when the folder it was recorded in no
longer exists, or when the installed Claude Code version may not support the resume.

## History policy

Each workspace has one of three history policies. **Show History Policy** tells you which one is active.

| Policy                                    | What it means                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------- |
| **Isolated** (default)                    | Each account sees only its own conversations                                          |
| **Shared for this workspace**             | Selected accounts see each other's conversations of this workspace and can import one |
| **Shared across all projects** (advanced) | Selected accounts see each other's conversations of every project                     |

Sharing never links or merges folders. A shared conversation is shown read-only; it enters another
account's history only when you import it, one conversation at a time, after a confirmation dialog.

## Sharing history between accounts

Run **Configure History Sharing for This Workspace…**, choose **Share this workspace's history**, and
select at least two accounts.

A dialog then states the project, the accounts, what becomes visible, that any conversation you continue
or import is sent to Anthropic under the account you use at that moment, and that accounts can have
different rules for model training, data retention and administrator access. Continue only if you are
allowed to move this content between these accounts, including under your employer's or client's policies.

Sign-ins, settings, auto memory and prompt history are never shared.

**Sharing across all projects** must first be allowed in the setting
`agentWorkspaceManager.history.enableGlobalSharing`, and then confirmed by typing `GLOBAL`. It can mix data
of different clients or organizations; per-project sharing is recommended instead.

**Stop Sharing History for This Workspace…** returns to isolated history. Conversations that were already
imported stay in the account they were imported into, because they are that account's data now.

## Continue a conversation in another account

With sharing enabled for both accounts, a shared conversation offers two actions:

| Action                                  | What happens                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Continue in Another Account…**        | Claude Code starts a new session (a fork) in the history of the target account. The original is not changed   |
| **Import a Copy into Another Account…** | A copy of the conversation's files is added to the history of the target account. The original is not changed |

Before either action a dialog names both accounts and their organizations and explains that:

- the whole conversation — including any code, file contents and command output it contains — is sent to
  Anthropic under the target account;
- conversations can contain secrets from tool output, such as keys or passwords printed by commands, and
  these travel with the conversation;
- the conversation becomes data of the target account and is kept under that account's retention
  settings.

The dialog also offers to open the conversation under its original account instead.

To undo a copy import, move the copied file out of the target account's folder (**Reveal Copy** shows it).

### When an import is not offered

| Reason                                 | Explanation                                                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Restricted conversation                | Claude Code marked it as restricted (an organization with limited data retention); it is never moved to another account |
| Sharing does not include both accounts | Configure history sharing for the workspace first                                                                       |
| Recorded in another folder             | The conversation belongs to a folder that is not open in this window                                                    |
| Same ID already exists                 | The target account already has a conversation with this ID                                                              |
| Damaged or unsupported file            | The conversation file cannot be read safely                                                                             |
| Old Claude Code version                | The installed version cannot continue a conversation of another account                                                 |
| Restricted Mode                        | The workspace is not trusted                                                                                            |

## Retention

Claude Code deletes conversations older than its `cleanupPeriodDays` setting (30 days by default).
**Show History Retention per Account** shows the value of each account folder. Agent Workspace Manager does
not change this setting and never deletes conversations.

## Similar folder names

Claude Code derives the name of a project's history folder from the project path, replacing every
character that is not a Latin letter or digit. Two projects whose paths differ only in such characters —
for example Arabic folder names of the same length — share one history folder. The extension matches
conversations by the folder recorded inside each conversation and tells you when conversations of another
folder are present.
