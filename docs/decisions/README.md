# Architecture Decision Records

Each ADR records one significant decision: context, options, decision, consequences. Status values:
`Proposed`, `Accepted`, `Superseded by ADR-xxxx`, `Deprecated`. ADRs are never deleted; superseded ones
link to their replacement.

| ADR                                                              | Title                                                        | Status                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------- |
| [0001](ADR-0001-local-first-zero-runtime-dependencies.md)        | Local-first, zero runtime dependencies                       | Accepted                          |
| [0002](ADR-0002-toolchain-versions.md)                           | Toolchain versions and dependency overrides                  | Accepted                          |
| [0003](ADR-0003-local-registry-file.md)                          | Local registry file shared by all windows and profiles       | Accepted                          |
| [0004](ADR-0004-data-driven-transactions-and-quarantine.md)      | Data-driven transactions with quarantine-based undo          | Accepted                          |
| [0005](ADR-0005-native-vscode-ui.md)                             | Native VS Code UI instead of webviews                        | Accepted                          |
| [0006](ADR-0006-claude-terminals-without-shell.md)               | Claude terminals run the CLI directly, without a shell       | Accepted                          |
| [0007](ADR-0007-selected-versus-verified.md)                     | "Selected" versus "verified" account state                   | Accepted                          |
| [0008](ADR-0008-account-directories-root.md)                     | Account directories under ~/.claude-clients                  | Accepted                          |
| [0009](ADR-0009-default-account-and-exact-config-dir-strings.md) | Default account = variable unset; exact config-dir strings   | Accepted                          |
| [0010](ADR-0010-official-extension-integration.md)               | Integration with the official Claude Code extension          | Accepted                          |
| [0011](ADR-0011-history-sharing-without-links.md)                | History sharing without links: shared view + explicit import | Accepted                          |
| [0012](ADR-0012-verification-policy.md)                          | Verification policy: on demand, single-flight, never killed  | Accepted                          |
| [0013](ADR-0013-cli-discovery-and-version-gates.md)              | Claude CLI discovery and version gates                       | Accepted                          |
| [0014](ADR-0014-naming-and-trademarks.md)                        | Naming and trademark-safe labels                             | Accepted (owner sign-off pending) |
| [0015](ADR-0015-activation-events.md)                            | Activation events                                            | Accepted                          |
