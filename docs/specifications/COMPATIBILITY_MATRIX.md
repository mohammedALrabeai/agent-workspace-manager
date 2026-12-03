# Compatibility Matrix

Version 1.0 · 2026-12-02 · "Tested" means executed by us on that target; "Simulated" means covered by unit
tests with injected platform values; "Untested" means not executed yet. Update after every batch.

## Host environments

| Target                                                         | Status                             | Notes                                                                                                                                          |
| -------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS 26 Apple Silicon (arm64), VS Code 1.148.0                | Tested (unit/integration/security) | development machine                                                                                                                            |
| macOS Intel                                                    | Untested                           | expected identical (same code paths); CI `macos-latest` covers arm64 only                                                                      |
| Windows 11                                                     | Simulated                          | junctions, `\\?\` prefixes, case-insensitive env, `.cmd` shims via cmd.exe; real-host tests written but skipped on macOS — CI `windows-latest` |
| Linux (Ubuntu)                                                 | Simulated                          | case-sensitive paths, `/home` layout; CI `ubuntu-latest` under xvfb                                                                            |
| VS Code minimum 1.94.0                                         | Untested                           | e2e config pins 1.94.0 (floor of the official extension)                                                                                       |
| VS Code stable (1.148.0)                                       | Untested in e2e                    | e2e planned (Batch 3)                                                                                                                          |
| Remote SSH / WSL / Dev Containers / Codespaces                 | Not supported in v1                | detected; read-only notice                                                                                                                     |
| VS Code for the Web                                            | Not supported                      | no web build                                                                                                                                   |
| Cursor (VS Code 1.105.1) / Windsurf (Devin Desktop) / VSCodium | Untested                           | not claimed; Open VSX publication later                                                                                                        |

## Claude Code versions

| Component                               | Version           | Status                                                              | Feature gates                                                            |
| --------------------------------------- | ----------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| CLI on PATH (dev machine)               | 2.1.221           | Probed (`--version`, `--help`, `auth status` on empty folders only) | below verification floor (2.1.317): verification disabled, warning shown |
| Official extension bundled binary       | 2.1.334           | Probed (`--help`)                                                   | all gates satisfied                                                      |
| `auth` subcommands exist                | 2.1.41            | —                                                                   | below this `auth status` would be sent as a prompt — never run           |
| Minimum for verification                | 2.1.317           | —                                                                   | refresh-save fix (#95822)                                                |
| `CLAUDE_CODE_PROJECT_DIR_NAME` honoured | 2.1.234           | —                                                                   | not used by the extension (diagnostics only)                             |
| No IDE auto-install from IDE terminals  | 2.1.318           | —                                                                   | older: optional `CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL=1`                    |
| `auth login --console`                  | 2.1.79            | —                                                                   | —                                                                        |
| `configDirectory` check                 | 2.1.268           | —                                                                   | —                                                                        |
| `loginExpiresAt`                        | 2.1.318           | —                                                                   | —                                                                        |
| Cross-project `--resume <id>`           | 2.1.223           | —                                                                   | —                                                                        |
| `--resume <path> --fork-session`        | 2.1.317 (assumed) | needs manual validation (MV-06)                                     | help text silent                                                         |
| Official extension: panel switch        | ≥ 2.1.284         | —                                                                   | absolute `CLAUDE_CONFIG_DIR` honoured                                    |
| Tested-against upper bound              | 2.1.334           | —                                                                   | newer versions allowed, flagged "untested"                               |

## Platform specifics

| Topic              | macOS                                              | Windows                                                                            | Linux                                                    |
| ------------------ | -------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Credentials        | Keychain item keyed by folder string               | `.credentials.json` (plaintext, ACL)                                               | `.credentials.json` (0600)                               |
| Case sensitivity   | probed (APFS default insensitive)                  | insensitive                                                                        | sensitive                                                |
| Links              | symlinks                                           | junctions (no admin) / symlinks (developer mode)                                   | symlinks                                                 |
| Executables        | `claude`                                           | `claude.exe` preferred, `claude.cmd` via strict cmd.exe                            | `claude`                                                 |
| Install candidates | `~/.local/bin`, Homebrew, npm global, legacy local | `%USERPROFILE%\.local\bin\claude.exe`, `%APPDATA%\npm\claude.cmd`                  | `~/.local/bin`, `/usr/local/bin`, `/usr/bin`, npm global |
| Paths              | NFC normalisation, `/private` realpaths            | drive-letter case, long paths, OneDrive/UNC warnings, RTL paths need CLI ≥ 2.1.334 | NFC caveat on NFD names                                  |
