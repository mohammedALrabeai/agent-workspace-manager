# Data Storage Model

Version 1.0 · 2026-12-02 · See ARCHITECTURE.md §5 for the overview and ADR-0003/0004.

## Data root `~/.agent-workspace-manager/` (0700)

| Path                                    | Format                                                                             | Writer                               | Retention                                                                                 |
| --------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `registry.json` (0600)                  | JSON, `schemaVersion: 1`, `revision`                                               | registry store under `registry.lock` | permanent                                                                                 |
| `registry.corrupt-<stamp>.json`         | preserved corrupt registry                                                         | registry store                       | manual cleanup                                                                            |
| `windows/<windowId>.json`               | presence record (pid, workspace key, selected account, applied targets, updatedAt) | each window (heartbeat 60 s)         | stale after 120 s / dead pid                                                              |
| `backups/<id>/manifest.json` + `files/` | manifest (files with SHA-256, links, directories, settings snapshots)              | backup service                       | automatic: `backup.maxAutomaticBackups` / `backup.maxAgeDays`; manual: never auto-deleted |
| `journals/<id>.json`                    | transaction journal (steps + status)                                               | transaction manager                  | kept for audit                                                                            |
| `quarantine/<label>/…`                  | anything moved aside by undo/restore + origin metadata                             | recovery                             | manual cleanup                                                                            |
| `probe/`                                | empty Claude config dir for `--version` probes                                     | runtime                              | permanent (empty)                                                                         |

## Registry schema v1

`accounts[]` (id, label, colour, configDir {default | custom exact path}, expectedIdentity?, rememberIdentity,
lastVerification?, managedDirectory, timestamps) · `bindings[]` (id, workspaceKey, kind, path, displayName,
accountId, git fingerprint {kind, commonDir, remoteHash}, applyToWorktrees, timestamps) · `shareGrants[]`
(id, mode, workspaceKey/path, accountIds, timestamps) · `importRecords[]` (≤ 500) · `preferences`
(defaultAccountId, onboardingCompletedAt). Validation drops unknown fields with warnings; newer schema →
read-only.

## VS Code storage

`globalState` (per profile): panel-account marker (applied value, previous value, backup id, time) and the
profile's baseline backup id. `workspaceState`: manual window selection, view filters. No keys registered for
Settings Sync. `environmentVariableCollection` (per workspace): `CLAUDE_CONFIG_DIR` for terminals.

## Claude Code folders (not ours)

Read-only except explicit imports into `projects/<enc>/` of a target account. Never touched: credentials,
`.claude.json`, settings, plugins, `history.jsonl`, memory.

## Uninstall

VS Code removes the environment-variable collection automatically. The data root, account folders and
settings remain (no silent deletion); "Restore original VS Code settings" should be run before uninstalling.
