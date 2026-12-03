# ADR-0013 — Claude CLI discovery and version gates

- Status: Accepted
- Date: 2026-12-02
- Evidence: docs/research/COMPATIBILITY_LIMITATIONS.md §8 (V1–V22), §10.17–10.19;
  docs/research/SESSION_STORAGE_RESEARCH.md §6.5; local probe (PATH CLI 2.1.221, bundled 2.1.334)

## Context

Several Claude binaries can coexist (PATH CLI, native installer, Homebrew, npm, the official extension's
bundled binary). On this development machine the PATH CLI (2.1.221) is far older than the bundled binary
(2.1.334); different versions write different records into the same account folder and have different
resume capabilities and safety fixes.

## Decision

- Discovery order: user setting `agentWorkspaceManager.claude.executablePath` (machine scope) → `PATH`
  (absolute entries only) → native installer location → Homebrew → npm global → the official extension's
  bundled binary (labelled "version follows the Claude Code extension"). Every candidate is validated
  (absolute regular executable file) and probed with `--version` using the probe folder.
- `auto` selection prefers the user setting; otherwise the highest version among valid candidates.
- Version gates (compatibility adapter, one table in code): verification ≥ 2.1.317; `configDirectory`
  check ≥ 2.1.268; resume by transcript path + `--fork-session` ≥ the version confirmed in
  CLAUDE_CODE_INTEGRATION research; panel account switch requires official extension ≥ 2.1.284; Windows
  with RTL paths ≥ 2.1.334.
- Diagnostics show every candidate, the selected one, and a version-skew warning when the selected CLI and
  the official extension's binary differ in minor version.
- On Windows, `claude.exe` is preferred; `.cmd` shims run only through the strict cmd.exe path with
  fixed-token arguments.

## Consequences

- Each release documents the Claude Code CLI/extension versions it was checked against
  (COMPATIBILITY_MATRIX.md).
