# ADR-0003 — Local registry file shared by all windows and profiles

- Status: Accepted
- Date: 2026-12-02

## Context

Accounts and workspace bindings must be consistent across every VS Code window on the machine, and an
account selection made in one profile must be visible in another (one VS Code profile per account is a
supported pattern). `ExtensionContext.globalState` is scoped to the extension and (depending on VS Code
version and profile configuration) may be per profile; `setKeysForSync` could leak local paths to other
machines through Settings Sync. Project files (`.vscode/settings.json`) must never contain personal
paths or e-mails (§13).

## Decision

- The registry is a single JSON document at `~/.agent-workspace-manager/registry.json` (directory mode
  0700, file mode 0600), schema-versioned (`schemaVersion: 1`).
- Writes: cross-process lock file → re-read latest → pure mutation → validation → atomic replace with
  `revision + 1`. Readers in other windows detect changes by polling `stat` (mtime/size) every 2 s.
- Corrupt files are renamed aside (`registry.corrupt-<timestamp>.json`), never overwritten; a newer
  schema switches the store to read-only.
- Per-window, non-shared state (e.g. which account this window selected manually) lives in
  `workspaceState`/memory; nothing is registered for Settings Sync.
- Windows publish a heartbeat record in `~/.agent-workspace-manager/windows/<windowId>.json` so other
  windows can detect the same workspace opened twice and cross-window conflicts.

## Consequences

- Works identically for every profile and for VS Code forks on the same machine.
- Requires our own file lock and polling (implemented in `src/infrastructure/fs` and `storage`).
- Uninstalling the extension leaves the registry in place (no silent data loss); a documented command
  restores original settings before uninstall.
