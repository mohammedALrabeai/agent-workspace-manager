# Roadmap

Updated 2026-12-02. Detailed tasks: `TASK_REGISTRY.md`. Current state: `PROJECT_STATE.md`.

| Batch | Phases                | Content                                                                                                   | Status      |
| ----- | --------------------- | --------------------------------------------------------------------------------------------------------- | ----------- |
| 0     | 00–01                 | Research (7 areas, verified), foundation, ADRs, contracts, UI catalog, NLS EN/AR                          | Done        |
| 1a    | 02, 09                | fs, process, platform (done); registry/presence storage; backup + transactions; reviews                   | In progress |
| 2a    | 03, 04, 06, 07 (part) | Claude CLI adapter + fake CLI; Claude storage/transcript reader; accounts + login; workspace bindings     | In progress |
| 2b    | 05, 07, 08, 11 (part) | switching + panel transaction; session catalog/resume/import; history policy; diagnostics + compatibility | Planned     |
| 3     | 10, 12, 13            | VS Code adapters, composition root, views, status bar, commands, dialogs, l10n bundle, e2e suite          | Planned     |
| 4     | 11, 13                | Consolidated adversarial security/correctness review, coverage, fixes                                     | Planned     |
| 5     | 14–16                 | User docs, Marketplace package, RC VSIX, clean-install/upgrade/uninstall tests, final reports             | Planned     |

## After 1.0 (candidates, not commitments)

- Optional extension-owned snapshot store for shared history (SESSION_STORAGE_RESEARCH §7.3).
- `CLAUDE_CODE_PROJECT_DIR_NAME`-based collision avoidance after prototyping (§8.16).
- Open VSX publication for VS Code forks after independent validation.
- Remote (SSH/WSL/containers) support with per-host registries.
- Additional providers (Codex, Gemini CLI) through the adapter extension point.
- Changelog-watch CI job for Claude Code compatibility (COMPATIBILITY_LIMITATIONS §8).
