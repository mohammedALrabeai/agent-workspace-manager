# Backup and recovery

Agent Workspace Manager changes very little on your computer, and it prepares an undo for everything it
does change.

## What is protected, and how

| Mechanism                          | What it does                                                                                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Automatic backup**               | Before a sensitive change (the Claude Code panel setting, importing a conversation into another account), the affected files and settings are saved first |
| **Journal**                        | Every sensitive operation records its steps. If VS Code closes or crashes in the middle, the operation can be rolled back later                           |
| **Quarantine instead of deletion** | When an undo or a restore has to replace something, the current item is moved to a quarantine folder. The extension never deletes your files              |
| **Verification after writing**     | After a settings change the written value is read back and checked; if the check fails, the previous value is kept                                        |

All of this lives in the extension's local data folder:

```text
~/.agent-workspace-manager/
  registry.json     accounts (names, folder paths, last check results), workspace assignments, sharing choices
  backups/          one folder per backup: a manifest with checksums plus the saved files
  journals/         one file per sensitive operation
  quarantine/       items moved aside by an undo, a restore or an archive
```

The data folder never contains credentials. Backups never include Claude Code credential files.

## Backups

- **Create Backup…** makes a manual backup with an optional description.
- **Verify Backups** checks every backup against its recorded checksums.
- **Open Backups Folder** shows the backups in your file manager.
- **Restore Backup…** lists the backups, shows the items inside the one you choose, lets you clear the
  items you do not want, and asks for confirmation. Current files that differ from the backup are moved to
  the quarantine folder first. Selected settings are written to the User settings of the current VS Code
  profile.

Automatic backups are limited by `agentWorkspaceManager.backup.maxAutomaticBackups` (20 by default) and
`agentWorkspaceManager.backup.maxAgeDays` (30 by default). Backups you create yourself are never removed
automatically, and neither are backups that an interrupted operation or the panel setting still needs.

## Recover an interrupted operation

If an operation did not finish — for example because VS Code was closed — the extension tells you the
next time a window opens and offers **Recover Interrupted Operations…**. Nothing is recovered
automatically. You choose one of two actions:

- **Roll Back** undoes the completed steps in reverse order. Files that the operation created are moved to
  the quarantine folder and moved items are put back.
- **Mark as Resolved** is only for operations you already fixed yourself, for example by restoring a
  backup. Files are not changed.

If some steps cannot be undone, the extension says so and points you to **Restore Backup…** and to the
quarantine folder.

## Restore your original VS Code settings

The only VS Code setting the extension ever changes is `claudeCode.environmentVariables`, and only when
you confirm **Use This Account in the Claude Code Panel (Whole Profile)…**.

- **Restore the Previous Claude Code Panel Account…** undoes that change.
- **Restore Original VS Code Settings…** puts the setting back to the value it had before the extension
  first changed it in this VS Code profile. Run it before you uninstall the extension.
- **Restore Safe Configuration…** (in Diagnostics) is the one-step way back when something looks wrong.
  It stops applying an account to the terminals of the window, restores the Claude Code panel setting if
  the extension changed it, and looks for interrupted operations. Nothing is deleted and no account is
  signed out.

Reload the window after any of these so that the Claude Code panel picks up the setting.

## If the registry file is damaged

A registry file that cannot be read is kept aside, never overwritten, and the extension starts in a
read-only state and tells you. Restore a backup, or — if a newer version of the extension wrote the file —
update the extension.

Your Claude Code account folders are independent of the registry. Even if the registry is lost, every
sign-in and conversation is still in its folder, and you can import the folders again.

## Cleaning up

The extension does not empty the quarantine folder. When you are sure you no longer need the items in
`~/.agent-workspace-manager/quarantine/`, delete them yourself.
