# Privacy Policy — Agent Workspace Manager

Last updated: 2026-12-02 · Publisher: Intshar Marketing Agency (وكالة قمة الانتشار للتسويق) · https://intshar.sa

Agent Workspace Manager ("AWM") is a free, local-first Visual Studio Code extension. **It contains no
telemetry, no analytics and no network code.** It is an independent product and is not affiliated with,
sponsored by or endorsed by Anthropic, PBC or Microsoft Corporation.

## Data & privacy

1. **When data is accessed or transmitted.** AWM transmits no data to Intshar Marketing Agency or to any
   third party, neither when you act nor in the background. When _you_ start or resume a session, AWM launches
   Claude Code (installed by you). Claude Code then sends your prompts, code and conversation context to
   Anthropic, or to the cloud provider you configured, under _your_ account and _that_ provider's terms.
2. **Categories and scope.** AWM reads, only on your device: the Claude Code account folders you register
   (names and paths); Claude Code session files in those folders — at most the first and last 64 KiB of each
   transcript — to list and resume conversations; the output of `claude --version` and, when you ask for a
   check, `claude auth status` (which can include your account e-mail address and organization). AWM never
   reads credential files, `.claude.json` contents, or your system keychain/credential store.
3. **What AWM writes.** Its own local registry (account labels and colours, folder paths, workspace
   assignments, sharing choices, import records and — only if you allow it per account — the e-mail address
   and organization of an account), backups and operation journals in `~/.agent-workspace-manager/`, the
   environment of terminals it starts, and — only when you explicitly ask — the Claude Code extension setting
   `claudeCode.environmentVariables` in your VS Code user settings. When you explicitly import a conversation
   into another account, AWM copies that conversation into the target account's Claude Code folder.
4. **Use, storage, retention, sharing.** This information is used only to provide AWM's features. It is
   stored locally and kept until you remove it. Uninstalling AWM does **not** delete it (to avoid silent data
   loss); you can delete `~/.agent-workspace-manager/` yourself and run _Restore Original VS Code Settings_
   before uninstalling. Nothing is shared.
5. **Where it goes.** It stays on your device. AWM's settings are machine-scoped and AWM registers nothing
   for Settings Sync.
6. **Anonymization.** Not applicable: AWM sends no data off your device.
7. **Diagnostic reports.** Reports are created only when you run _Export Diagnostic Report_; e-mail
   addresses, user names and home paths are redacted by default and you review the report before saving or
   sharing it.
8. **Questions.** Open an issue in the project repository (do not include personal data, account names or
   conversation content), or contact the publisher, Intshar Marketing Agency, through <https://intshar.sa>.

## Cross-account conversations

Continuing or importing a conversation into a different account sends its contents to Anthropic under that
other account, where different rules for data use, retention and administrator access may apply. AWM keeps
accounts isolated by default and asks for your confirmation — naming both accounts — before any
cross-account use. Conversations marked by Claude Code as belonging to a limited-retention organization are
never imported.
