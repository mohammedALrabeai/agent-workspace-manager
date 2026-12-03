# Data Storage Model

Version 1.0 · 2026-12-02 · See ARCHITECTURE.md §5 for the overview and ADR-0003/0004.

## Data root `~/.agent-workspace-manager/` (0700)

| Path                                    | Format                                                                                                           | Writer                               | Retention                                                                                 |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `registry.json` (0600)                  | JSON, `schemaVersion: 1`, `revision`                                                                             | registry store under `registry.lock` | permanent                                                                                 |
| `registry.corrupt-<stamp>.json`         | preserved corrupt registry                                                                                       | registry store                       | manual cleanup                                                                            |
| `windows/<windowId>.json`               | presence record (pid, workspace key, selected account, applied targets, updatedAt)                               | each window (heartbeat 60 s)         | stale after 120 s / dead pid                                                              |
| `backups/<id>/manifest.json` + `files/` | manifest (files with SHA-256, links, directories, settings snapshots)                                            | backup service                       | automatic: `backup.maxAutomaticBackups` / `backup.maxAgeDays`; manual: never auto-deleted |
| `journals/<id>.json`                    | transaction journal (steps + status; see "Transaction journals" below)                                           | transaction manager                  | kept for audit                                                                            |
| `quarantine/<label>/…`                  | anything moved aside by undo/restore + origin metadata                                                           | recovery                             | manual cleanup                                                                            |
| `restore-staging/<uuid>`                | a backup file staged by a restore before it replaces the current file (two renames instead of a copy over a gap) | backup service                       | removed when the restore finishes or fails                                                |
| `probe/`                                | empty Claude config dir for `--version` probes                                                                   | runtime                              | permanent (empty)                                                                         |

## Registry schema v1

`accounts[]` (id, label, colour, configDir {default | custom exact path}, expectedIdentity?, rememberIdentity,
lastVerification?, managedDirectory, timestamps) · `bindings[]` (id, workspaceKey, kind, path, displayName,
accountId, git fingerprint {kind, commonDir, remoteHash}, applyToWorktrees, timestamps) · `shareGrants[]`
(id, mode, workspaceKey/path, accountIds, timestamps) · `importRecords[]` (≤ 500) · `preferences`
(defaultAccountId, onboardingCompletedAt).

### Compatibility between extension versions

Windows of different extension versions share one registry file while an update rolls out, so the file
must survive a reader that is older than its writer:

- A file with a **newer `schemaVersion`** makes the store read-only (empty registry shown, nothing written).
- A file of the **current `schemaVersion`** that contains only content this build does not know — unknown
  fields or unknown enum values — is treated the same way (AWM-CFG-004 `newer-schema`,
  `details.unknownContent`). It is neither stripped by the next write nor moved aside as corrupt.
- Only a file that is not JSON, or that has other problems (wrong types, missing fields), is damaged: it
  is renamed to `registry.corrupt-<stamp>.json` and an empty registry is used.
- Unknown fields in the result of a **mutation** (never in the stored file) are dropped with a warning.
- Restoring a backup of `registry.json` runs under the registry lock and is refused while the file
  belongs to a newer version.

Rule for future changes: a new field or enum value makes older windows read-only until they are updated;
a change that older builds must not even display needs a higher `schemaVersion`.

## VS Code storage

`globalState` (per profile): panel-account marker (applied value, previous value, backup id, time) and the
profile's baseline backup id. `workspaceState`: manual window selection, view filters. No keys registered for
Settings Sync. `environmentVariableCollection` (per workspace): `CLAUDE_CONFIG_DIR` for terminals.

## Transaction journals and what a crash can leave behind

A journal (`journals/<id>.json`) records every step with a status: `pending` → `started` → `done`
(→ `undone`), or `failed` / `skipped`. The status `started` is written **before** the step executes (one
atomic write records the previous step as `done` and the next one as `started`), so a journal of an
interrupted operation always names the step that was in flight. Recovery undoes `done` steps and the
`started` step; the handler of a `started` step inspects the disk and takes away only what it can show the
step created. A journal ends `rolled-back` only when every step that may have had an effect was undone;
otherwise it ends `failed`, stays listed under "Recover Interrupted Operations…" and keeps its backup
protected from retention until the user marks it as resolved. Journals of versions that did not record
`started` are read as well (the first `pending` step of a `running` journal was the one in flight).

Copy steps carry their own identity in the journal: `sha256` (file) or `tree` (digest of a folder's file
list with sizes and hashes), and the temporary name they write to (`temp`). An undo moves a copy into the
quarantine only while it still has that identity; a copy that was changed since stays where it is and the
journal ends `failed`.

## Claude Code folders (not ours)

Read-only except explicit imports into `projects/<enc>/` of a target account. Never touched: credentials,
`.claude.json`, settings, plugins, `history.jsonl`, memory.

A copy import writes each item to a temporary sibling first — `.<final name>.<token>.awm-tmp`, next to the
final name inside `projects/<enc>/` (transcript) or `projects/<enc>/<sessionId>/` (sidecar folders). The
name is not `<uuid>.jsonl`, so Claude Code never lists it as a conversation. The temporary item is
fsynced, verified against the confirmed SHA-256 (transcript) or the digest of the source folder, and only
then given its final name without replacing anything (hard link + removal of the temporary name; a
same-folder rename for folders). After a crash at most such a temporary item is left; recovery moves it
to `quarantine/rollback/`.

### Account folders on another volume

Moves into the quarantine are same-volume renames (ADR-0004: never copy + delete). An account folder on
another volume than the data root therefore cannot hand a failed or interrupted copy to the quarantine.
Decision: **copy imports into such an account are blocked at planning time** (`target-on-other-volume`,
detected by comparing device ids; "Continue in Another Account" — the fork — stays available because it
writes nothing through the extension). The alternative, a per-volume quarantine folder inside the account
folder (`<configDir>/.awm-quarantine/`), was rejected: it would put extension-owned data and moved
conversation files into a folder that Claude Code owns, sweeps and may sync, and it would make the set of
directories the safe-remove helpers treat as "owned" depend on user-chosen account paths. Should a
quarantine move fail for another reason, the journal ends `failed` (never `rolled-back`) and what is left
is a temporary item, not a conversation under its final name.

## Uninstall

VS Code removes the environment-variable collection automatically. The data root, account folders and
settings remain (no silent deletion); "Restore original VS Code settings" should be run before uninstalling.
