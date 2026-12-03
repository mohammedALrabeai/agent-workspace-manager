# Installation

## Requirements

| Requirement                       | Details                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Visual Studio Code                | Version 1.94 or newer, desktop, on macOS, Windows or Linux                                                          |
| Window type                       | A local window. Remote (SSH), WSL, container and web windows are not supported in this version                      |
| Claude Code                       | Installed by you from Anthropic's official documentation. Version **2.1.317 or newer** is needed for sign-in checks |
| Claude Code extension for VS Code | Optional. Needed only if you want the Claude Code _panel_ to follow an account (version 2.1.284 or newer)           |

Agent Workspace Manager does not install, update or modify Claude Code. You install Claude Code and sign in
to it yourself, under Anthropic's terms.

## Install the extension

**From a `.vsix` file**

1. Open the Extensions view.
2. Open the `…` menu at the top of the view and choose **Install from VSIX…**.
3. Select the `agent-workspace-manager-<version>.vsix` file.

Or from a terminal:

```bash
code --install-extension agent-workspace-manager-<version>.vsix
```

**From the Marketplace** (once the extension is published): search for _Agent Workspace Manager_ by
publisher _Intshar_ in the Extensions view and choose **Install**.

## First start

After installation the **Agent Workspace** icon appears in the Activity Bar, and a getting-started guide
opens once. You can reopen it at any time with **Agent Workspace: Get Started**.

Nothing is changed on your computer until you act: installing the extension does not move, link or copy any
Claude Code folder, and it does not sign you in or out.

## Check the installation

Run **Agent Workspace: Run Diagnostics**. The Diagnostics view shows whether Claude Code was found, which
version it is, and whether anything in your environment or settings conflicts with per-account sign-ins.

If Claude Code is installed in an unusual place, set its path in
`agentWorkspaceManager.claude.executablePath` (**Agent Workspace: Open Extension Settings**).

## Language

The interface follows the display language of VS Code. English and Arabic are included. To change the
language, run **Configure Display Language** from the Command Palette.

## Updating

Install the newer `.vsix` file (or update from the Marketplace). Your accounts, workspace assignments,
backups and Claude Code folders are kept; they live outside the extension's installation folder.

## Uninstalling

1. Run **Agent Workspace: Restore Original VS Code Settings…**. This puts the Claude Code panel setting
   back to the value it had before the extension first changed it. Skip this step if you never used
   _Use This Account in the Claude Code Panel_.
2. Uninstall the extension from the Extensions view.

Uninstalling deletes none of your data. Your account folders (for example `~/.claude-clients/…`) and the
extension's local data folder (`~/.agent-workspace-manager/`) stay where they are, so your sign-ins and
conversations remain usable with Claude Code directly. Delete `~/.agent-workspace-manager/` yourself if you
no longer want the labels, assignments, backups and journals it contains.
