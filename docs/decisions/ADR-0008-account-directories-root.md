# ADR-0008 — Account directories under ~/.claude-clients

- Status: Accepted
- Date: 2026-12-02

## Context

The owner's proof of concept created isolated config dirs as `~/.claude-clients/<name>`. Users already
following that convention should be able to import those directories unchanged.

## Decision

- New managed accounts are created in `~/.claude-clients/<slug>` (configurable via the machine-scoped
  setting `agentWorkspaceManager.accounts.root`), directory mode 0700.
- Existing directories anywhere can be imported; they are marked unmanaged and are never moved.
- Removing an account from the manager never deletes its directory, its sessions or its sign-in.

## Consequences

- Discovery scans `~/.claude-clients/*` (names and the presence of known marker files only) and directories
  referenced by existing VS Code settings, without running the CLI against them until the user imports one.
