# Claude Code integration: authentication, config-directory semantics and VS Code integration

Phase 00 (Discovery & Technical Validation) research for **Agent Workspace Manager** (`intshar.agent-workspace-manager`).
Date: 2026-12-02. Area: Claude Code authentication, `CLAUDE_CONFIG_DIR` semantics, VS Code integration.
Companion documents: `docs/research/SESSION_STORAGE_RESEARCH.md` (transcript format, retention, sharing mechanics) and `docs/research/COMPETITOR_ANALYSIS.md`.

---

## 0. Method, labels and safety statement

### Versions under test

| Component | Version | Where | How established |
| --- | --- | --- | --- |
| Claude Code CLI on PATH | 2.1.221 | npm global, `~/.nvm/versions/node/v24.11.1/bin/claude` -> `.../@anthropic-ai/claude-code/bin/claude.exe` (a Mach-O arm64 native binary, hard-linked from `@anthropic-ai/claude-code-darwin-arm64`) | E01, `file` + `ls -la` |
| Official VS Code extension | `anthropic.claude-code` 2.1.334 | `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/` | `package.json` |
| CLI bundled inside that extension | 2.1.334 | `<ext>/resources/native-binary/claude` | E06 |
| Documentation | live pages fetched 2026-12-02 (they describe behaviour up to ~2.1.334) | `https://code.claude.com/docs/en/*.md` | `curl` of the `.md` variants |
| CHANGELOG | top entry 2.1.334 | `https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md` | `curl` |

The CLI on PATH is 113 patch versions older than the extension's bundled CLI. Several fields discussed below exist only in newer versions; every such claim carries the version that introduced it.

**Labels.** `VERIFIED` = official documentation or a local experiment (command given in section 10). `REPORTED` = GitHub issue, changelog entry or forum. `INFERRED` = my reasoning, including reading strings/minified code shipped in the local binaries (the exact inspection command is given in section 10, "I" entries). Confidence is High / Medium / Low.

**Safety statement.** Every `claude` invocation in this research ran with `CLAUDE_CONFIG_DIR` set to a fresh folder under the session scratch folder (written `<SP>` below = `/private/tmp/claude-<uid>/<project-slug>/<session-id>/scratchpad/claude-auth-config`), with `CLAUDECODE` absent. From E07 onward every run also used a fake `HOME`, `XDG_CONFIG_HOME` and `ANTHROPIC_CONFIG_DIR` inside `<SP>` and ran inside a macOS `sandbox-exec` profile that denies outbound network, so no request (model or otherwise) could leave the machine. Only `--version`, `--help` variants and `auth status` were run. I did not read or change any real config folder, Keychain item, credential store or VS Code setting; the CLI's own Keychain lookups were keyed to the scratch paths, so they could only target non-existent items. E01-E06 ran with the real `HOME` (the CLI could therefore look at the default Anthropic profile folder; all runs still reported "not logged in"), which is why E07 onward faked `HOME`. Fake credentials used in E09-E15 were literal strings such as `<fake-api-key>`.

One incident to disclose: in E02/E03 my test loop passed `"auth --help"` as a single argument (zsh does not word-split `$var`). The CLI treated that string as a prompt and started a non-interactive session in the empty scratch folder. Because the folder held no credential and no credential variable was set, the CLI answered with a locally generated "Not logged in · Please run /login" (`"model": "<synthetic>"` in the transcript, written about 10 ms after the prompt) and no request was sent. The behaviour itself turned out to be an important finding (section 4.6).

---

## 1. Executive summary

1. `CLAUDE_CONFIG_DIR` moves nearly all per-user state: user settings, user `CLAUDE.md`, skills/commands/agents/plugins, transcripts (`projects/`), prompt history, the global config file `.claude.json`, the plaintext credential file and the macOS Keychain slot. It does **not** move managed settings, project files in the repo, the temp/scratch tree, the native installer, cloud-provider credentials, or Anthropic "profiles" under `~/.config/anthropic` (VERIFIED, docs + E05-E08).
2. **"Explicit `CLAUDE_CONFIG_DIR=~/.claude`" is not the default account.** With the variable unset, the global config is `~/.claude.json` and the macOS Keychain service is `Claude Code-credentials`. With the variable set to the same folder, the global config becomes `~/.claude/.claude.json` and the Keychain service gets a suffix `-<first 8 hex of sha256(raw value)>`. On macOS the explicit form looks logged out; on Windows it shares the credential file but loses the identity record, and Linux should behave like Windows because it uses the same file layout (VERIFIED docs + E07/fakehome; REPORTED #92252 macOS, #87447 Windows; INFERRED for Linux and from shipped code).
3. The macOS Keychain slot is keyed by the **exact string** of `CLAUDE_CONFIG_DIR` (SHA-256 of the raw value, NFC-normalised only). The CLI does not expand `~`, resolves a relative value only against the process cwd, and keeps a trailing slash in `configDirectory` (VERIFIED E08, re-run as V03). On macOS a trailing slash, a symlinked alias, a `..` segment or a renamed folder is therefore a different credential slot. File paths (`.claude.json`, the plaintext `.credentials.json` used on Linux/Windows, `projects/`, `ide/`) are built with `path.join`, which drops a trailing separator and resolves `..` lexically, so on Linux/Windows a trailing-slash or `..` spelling of the same folder reads the same credential file; a renamed folder or a relative value under another cwd is still a different folder (INFERRED from shipped code I01/I02, High; corrected during verification).
4. `claude auth status` prints JSON by default, `--text` for humans; exit code 0 = "a credential is configured", 1 = none (VERIFIED docs + E05/E09). It does **not** validate the credential: fake `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_AUTH_TOKEN`, an `apiKeyHelper` that is never executed, or `CLAUDE_CODE_USE_BEDROCK=1` without AWS credentials all report `"loggedIn": true` (VERIFIED E09-E11). Any of these masks the account's own login. The answer also depends on the working directory: a repository's `.claude/settings.json` can add an `apiKeyHelper` or select Bedrock even in an untrusted folder (VERIFIED E15). A repository `env.ANTHROPIC_API_KEY` was ignored by `auth status` even after a trust entry for that folder was pre-seeded (verification run V07), while the docs say project `env` values apply after trust or in `-p` mode, so `auth status` can under-report a repository-supplied key that a real session would use (INFERRED · Medium).
5. `auth status` is not side-effect free: it creates the folder (recursively), writes `.claude.json` and a backup, can leave a `.claude.json.lock` directory (2.1.221), and may refresh and rewrite OAuth tokens (VERIFIED E05/E08; REPORTED changelog 2.1.301/2.1.317/2.1.325).
6. A user-level `settings.json` inside the selected folder can **redirect** the session with `env.CLAUDE_CONFIG_DIR`; `auth status` then reports the other folder in `configDirectory` (VERIFIED E11). Project/local settings can no longer do this (since 2.1.251).
7. The official extension's `claudeCode.environmentVariables` setting is `machine`-scoped: user (or remote) settings only, no workspace or folder override. User settings belong to a VS Code **profile**: a `machine` setting can be set in any profile's user settings (only `application`-scoped settings are confined to the default profile), so the value applies to every window that uses the same profile on that machine, not automatically to every window (VERIFIED VS Code source `ConfigurationScope` comments and Profiles docs; effect on the panel not tested). A `CLAUDE_CONFIG_DIR` entry must be an absolute path; the extension re-reads it and refreshes its sessions list when it changes (VERIFIED package.json, VS Code docs, Claude docs; REPORTED changelog 2.1.268-2.1.284). Per-workspace accounts for the official chat panel are therefore not achievable through workspace settings; a VS Code profile associated with a folder is the only documented VS Code mechanism that could carry a different value (needs a Phase 01 test). Per-terminal accounts are achievable.
8. The extension's IDE lock file goes to `<extension-host CLAUDE_CONFIG_DIR or ~/.claude>/ide/<port>.lock`, and the CLI looks in its own `<dir>/ide` **and** in `~/.claude/ide` when `CLAUDE_CONFIG_DIR` is set. Terminals with a per-account folder can still use `/ide`, unless VS Code itself was started with a `CLAUDE_CONFIG_DIR` (VERIFIED docs for the extension side; INFERRED from shipped code for the CLI side, High).
9. `claude auth login` supports `--claudeai` (default), `--console`, `--email <email>`, `--sso`; it opens the browser, prints the URL, and also accepts a pasted `code#state` on stdin; it prints `Login successful.` and exits 0, or prints `Login failed: ...` and exits 1 (VERIFIED E04/E14 + docs; INFERRED from 2.1.221 code for the exact messages).
10. `claude auth` exists only since **2.1.41**. On older CLIs, and whenever an argument is malformed, `claude <words>` runs those words as a prompt; with stdout not a TTY it is a one-shot print-mode session that would send a model request if a credential exists (VERIFIED E02/E03 for the no-credential case, transcripts re-inspected during verification, and `--help` text "non-interactive mode (via -p, or when stdout is not a TTY)"; the 2.1.41 introduction is REPORTED in the changelog; what an older CLI does with `auth ...` is INFERRED from the `[prompt]` usage line, not observed).

---

## 2. (a) `CLAUDE_CONFIG_DIR`: what moves and what stays global

### 2.1 Official definition

- "Override the configuration directory (default: `~/.claude`). All settings, session history, and plugins are stored under this path. For credentials, see where Claude Code stores credentials." It can be set "in your shell, user settings, or managed settings" and is "Ignored in project and local settings". (env-vars, row `CLAUDE_CONFIG_DIR`) **[VERIFIED · High]**
- "If you set `CLAUDE_CONFIG_DIR`, every `~/.claude` path on this page lives under that directory instead. The same applies to `.claude.json`, which otherwise sits at `~/.claude.json`." (claude-directory, intro) **[VERIFIED · High]**
- The docs recommend it for multiple accounts: "give each account its own configuration directory ... Each directory has its own settings, session history, and claude.ai login or API key" (authentication, "Log in with multiple accounts"). Same section: separate directories do **not** keep two keyless Claude Console sign-ins apart, "because Claude Code stores that kind of sign-in outside the configuration directory". **[VERIFIED · High]**
- Changelog 1.0.6: "Respect CLAUDE_CONFIG_DIR everywhere"; later fixes closed remaining gaps (2.1.136 IDE lock files, 2.1.208 workflows, 2.1.327 `/statusline`, 2.1.334 `/memory` naming). **[REPORTED · High]**

### 2.2 What lives under `<D>` = the effective config dir

| Path under `<D>` | Content | Evidence |
| --- | --- | --- |
| `.claude.json` | Global config: `oauthAccount` (email, account/org UUIDs, org name), onboarding state, per-project trust (`projects["<path>"].hasTrustDialogAccepted`), local- and user-scope MCP servers, global-config keys (`autoConnectIde`, `autoInstallIdeExtension`...), install method, `machineID`/`userID`, and (per shipped code, I03) cached feature flags. Unset variable: `~/.claude.json`. | claude-directory; settings ("fifth file"); mcp (scopes table); troubleshoot-install ("records the install method"); E02/E05/E07 content. **[VERIFIED · High; feature-flag cache INFERRED]** |
| `backups/.claude.json.backup.<epoch-ms>` | Copies of `.claude.json`; five newest kept | claude-directory; E05. **[VERIFIED · High]** |
| `.claude.json.lock` (a directory) | Lock for `.claude.json`; 2.1.221 left it behind after `auth status`, 2.1.334 did not | E05 vs E06. **[VERIFIED · High]** |
| `.credentials.json` (mode 0600) | Stored login on Linux/Windows; macOS only as fallback when the Keychain refuses a write | authentication, "Credential management". **[VERIFIED · High]** |
| (macOS Keychain, not a file) | Generic password, service `Claude Code-credentials-<hash8>` when `CLAUDE_CONFIG_DIR` is set; see section 3 | authentication; #84275; I01. **[VERIFIED docs · High]** |
| `.oauth_refresh.lock` | Token-refresh lock, keyed like the credential slot | #79223 comment (2.1.257); changelog 2.1.325 ("leftover `.oauth_refresh.lock.owner.tmp.*` files piling up in the config directory"). **[REPORTED · High]** |
| `settings.json` | User settings (permissions, hooks, env, model, `apiKeyHelper`, `cleanupPeriodDays`...) | settings. **[VERIFIED · High]** |
| `CLAUDE.md`, `rules/` | User memory and rules | memory; claude-directory. **[VERIFIED · High]** |
| `skills/`, `commands/`, `agents/`, `output-styles/`, `workflows/`, `agent-memory/`, `themes/`, `keybindings.json` | User-level customisations (the VS Code panel reads `keybindings.json` from here since 2.1.309) | claude-directory; vs-code. **[VERIFIED · High]** |
| `plugins/` | `installed_plugins.json`, marketplaces, plugin data, `synced/`, `mcpb/`, `.trash/` | claude-directory. **[VERIFIED · High]** |
| `projects/<slug>/<session>.jsonl`, `projects/<slug>/<session>/` (`subagents/`, `tool-results/`, `mcp-tasks/`), `projects/<slug>/memory/` | Transcripts and auto memory. `<slug>` = cwd with non-alphanumerics replaced by `-`, truncated to 200 chars plus a hash when longer | sessions ("Where transcripts are stored"); E02 created `projects/<cwd-slug>/<uuid>.jsonl` and `memory/`. **[VERIFIED · High]** |
| `history.jsonl` | Prompt history (up-arrow, Ctrl+R) | claude-directory. **[VERIFIED · High]** |
| `sessions/` | One small file per running session (concurrency/crash detection) | claude-directory; E02 created it. **[VERIFIED · High]** |
| `file-history/`, `plans/`, `debug/`, `paste-cache/`, `uploads/`, `dev-mods/`, `session-env/`, `tasks/`, `shell-snapshots/`, `usage-data/`, `feedback-bundles/`, `feedback/drafts/`, `stats-cache.json`, `remote-settings.json`, `remote-settings-consent.json`, `policy-limits.json`, `cache/changelog.md`, `jobs/`, `daemon/`, `daemon.log`, `daemon.lock`, `seed-admin/` | Application data, caches, background-session state | claude-directory "Application data"; cli-reference (`daemon.log`). **[VERIFIED · High]** |
| `todos/`, `statsig/`, `logs/`, `image-cache/` | Legacy; no longer written by current versions; swept | claude-directory. **[VERIFIED · High]** |
| `telemetry/` | Observed under a custom dir on Windows | #56370. **[REPORTED · Medium]** |
| `ide/<port>.lock` | IDE connection lock files (`0600` file in a `0700` dir). Written by the IDE extension, see section 8.6 | vs-code "Transport and authentication"; changelog 2.1.136. **[VERIFIED · High]** |
| `downloads/` | Native installer staging (`~/.claude/downloads/`) | troubleshoot-install "Check directory permissions". Whether it follows `CLAUDE_CONFIG_DIR` is not stated. **[VERIFIED path / INFERRED relocation · Low]** |

### 2.3 What stays outside `<D>` (shared by every account on the machine)

| Item | Location | Why it matters | Evidence |
| --- | --- | --- | --- |
| Managed settings, managed `CLAUDE.md`, `managed-mcp.json`, `managed-settings.d/` | macOS `/Library/Application Support/ClaudeCode/`, Linux/WSL `/etc/claude-code/`, Windows `C:\Program Files\ClaudeCode\`; MDM domain `com.anthropic.claudecode`; `HKLM`/`HKCU\SOFTWARE\Policies\ClaudeCode` | Overrides every account; can set `env` (including `CLAUDE_CONFIG_DIR`), `forceLoginMethod`, `forceLoginOrgUUID`, `allowedProviders`, `cleanupPeriodDays` | managed-settings; memory. **[VERIFIED · High]** |
| Project files | `<repo>/.claude/settings.json`, `.claude/settings.local.json`, `CLAUDE.md`, `CLAUDE.local.md`, `.mcp.json`, `.claude/{agents,skills,commands,rules,workflows,agent-memory}`, `.worktreeinclude` | Same for every account; "Yes, don't ask again" approvals land in the repo's `settings.local.json` | settings; claude-directory. **[VERIFIED · High]** |
| Global git excludes entry for `**/.claude/settings.local.json` | `core.excludesFile` or `~/.config/git/ignore` | Written once, shared | settings. **[VERIFIED · High]** |
| Temp tree (scratchpad, pasted images) | macOS `/private/tmp/claude-<uid>/<project>/<session-id>/...`, Linux `/tmp/claude-<uid>/...`, Windows `%TEMP%\claude\...`; moved by `CLAUDE_CODE_TMPDIR` | Not per account; not removed by `claude purge` | claude-directory "Session scratchpad"; env-vars `CLAUDE_CODE_TMPDIR`. **[VERIFIED · High]** |
| `$TMPDIR/claude-hostloop-plugins/<hash8>` symlinks | per config dir hash | Shows the same hash is reused elsewhere | #84275 comment. **[REPORTED · Medium]** |
| Native installer | `~/.local/bin/claude` -> `~/.local/share/claude/versions/<v>`; locks `~/.local/state/claude/`; staging `~/.cache/claude/` (XDG overrides apply) | One binary for all accounts; any account's session can auto-update it | setup; troubleshoot-install. **[VERIFIED · High]** |
| Anthropic profiles / federation | `$ANTHROPIC_CONFIG_DIR`, else `~/.config/anthropic` (macOS/Linux) or `%APPDATA%\Anthropic`; `configs/<p>.json`, `credentials/<p>.json` (0600), `active_config` | Can authenticate any account folder (section 6) | authentication "Anthropic profiles"; WIF reference "Configuration directory". **[VERIFIED · High]** |
| macOS login Keychain | user's login keychain | Physically shared; items are only *named* per folder | authentication; #84275. **[VERIFIED · High]** |
| Cloud-provider credentials | `~/.aws`, gcloud ADC, Azure CLI | Shared by any account that enables a provider | amazon-bedrock, google-vertex-ai, microsoft-foundry pages. **[VERIFIED · High]** |
| VS Code extension storage | `~/Library/Application Support/Code/User/globalStorage/anthropic.claude-code` (macOS) | Belongs to the VS Code installation, not to a Claude account | vs-code "Uninstall the extension". **[VERIFIED · High]** |

### 2.4 How the value is interpreted (local experiments)

| Value given to `CLAUDE_CONFIG_DIR` | Observed (2.1.334, E08; 2.1.221 was tested only for the last row) | Evidence |
| --- | --- | --- |
| `<SP>/e08-pathforms/t1/cfg/` (trailing slash) | `configDirectory` echoed **with** the slash; files in `cfg/` | **[VERIFIED · High]** |
| `relcfg` (relative) | `configDirectory: "relcfg"`; files created in `<process cwd>/relcfg/` | **[VERIFIED · High]** |
| `~/tcfg` (literal tilde) | `configDirectory: "~/tcfg"`; a folder literally named `~` created in the cwd; nothing in `$HOME` | **[VERIFIED · High]** |
| `<SP>/.../t4/a/b/c` (missing parents) | All parents created | **[VERIFIED · High]** |
| `<SP>/.../t5/My Account Dir` (spaces) | Works | **[VERIFIED · High]** |
| `<fakehome>/.claude` with `HOME=<fakehome>` | `.claude.json` created **inside** `<fakehome>/.claude/`; nothing at `<fakehome>/.claude.json` (both 2.1.221 and 2.1.334; E07 and the `<SP>/fakehome/.claude` run) | **[VERIFIED · High]** |

The shipped code agrees: the config root is the raw environment value (or `~/.claude`) with only Unicode NFC normalisation, and the global config file is placed in the `CLAUDE_CONFIG_DIR` folder whenever the variable is non-empty, otherwise in the home directory (I01). **[INFERRED · High]**
Verification note: only the macOS Keychain service name hashes the raw string. Every file path (`.claude.json`, `.credentials.json`, `projects/`, `ide/`) goes through `path.join`, which removes a trailing separator and resolves `.`/`..` segments lexically (it does not resolve symlinks). `<D>` and `<D>/` therefore share one folder and one plaintext credential file but map to two different Keychain items (I01/I02 re-inspected in both the 2.1.221 CLI and the 2.1.334 extension bundle; V03). **[INFERRED · High]**
The extension documents the same constraint from its side: "A `CLAUDE_CONFIG_DIR` entry applies only when its value is an absolute path; the extension doesn't expand `~` and ignores a relative value." (vs-code, `environmentVariables`) **[VERIFIED · High]**

### 2.5 Where `CLAUDE_CONFIG_DIR` itself can come from

1. Process environment (shell, VS Code host environment, our spawn env). On macOS/Linux, VS Code launched from the Dock resolves the user's login-shell environment, so a `CLAUDE_CONFIG_DIR` exported in `~/.zshrc` reaches the extension host (VS Code FAQ "Resolving shell environment fails"). If resolution fails or exceeds `application.shellEnvironmentResolutionTimeout` (default 10 s), VS Code starts without the shell environment, so the host environment can differ between launches (same FAQ). **[VERIFIED · High]**
2. `env` block of the **user** `settings.json` inside the currently selected folder. E11: `<cfg>/settings.json` containing `{"env":{"CLAUDE_CONFIG_DIR":"<SP>/.../redirected"}}` made `auth status` report `configDirectory: ".../redirected"`, wrote `backups/` there, while `.claude.json` had already been written in `<cfg>` (split state). Same placement with 2.1.221. **[VERIFIED · High]**
3. Managed settings `env` (documented as allowed). **[VERIFIED docs · High]**
4. **Not** project or local settings since 2.1.251 (changelog 2.1.251; settings-reference "Variables Claude Code ignores in env"). **[VERIFIED · High]**
5. The official extension: `claudeCode.environmentVariables` (section 8.2). It also watches the `settings.json` of its current config folder and the managed settings file/drop-ins for `env.CLAUDE_CONFIG_DIR` and refreshes when they change (I01, "CLAUDE_CONFIG_DIR changed in ..." watcher). **[INFERRED · High]**

An empty value is a trap: the extension changelog 2.1.275 fixed "an empty `CLAUDE_CONFIG_DIR` entry in the `environmentVariables` setting making Claude Code keep its files in the workspace" **[REPORTED · High]**, and in the shipped code an empty string selects the *unsuffixed* (default) Keychain service while file paths become cwd-relative (I01) **[INFERRED · Medium]**. Not tested (it would touch the real default Keychain item).

---

## 3. (b) The default account: `CLAUDE_CONFIG_DIR` unset versus explicitly `~/.claude`

### 3.1 Credential storage naming

| Platform | Unset | Set to `<D>` | Evidence |
| --- | --- | --- | --- |
| macOS (OAuth login) | Keychain generic password, service `Claude Code-credentials`, account = `$USER` | service `Claude Code-credentials-<h>` where `<h>` = first 8 hex chars of SHA-256 of the exact `<D>` string (NFC). Example: `/Users/alice/.claude-work` -> `Claude Code-credentials-be865d75`; with a trailing slash -> `-95672096` (computed, not queried) | authentication: "keys the macOS Keychain entry to that directory too, so a session with a different `CLAUDE_CONFIG_DIR` reads a different entry" **[VERIFIED · High]**; hash recipe reproduced by users with `printf '%s' "<dir>" \| shasum -a 256 \| cut -c1-8` (#84275 comment, #79223 comment, #88601) **[REPORTED · High]**; same recipe in shipped code, account name from `USER`/`userInfo()`, fallback `claude-code-user` (I01, I04) **[INFERRED · High]** |
| macOS (Console API key from a legacy `/login`) | service `Claude Code` | `Claude Code-<h>` | #45922 (user deleted both `Claude Code-credentials` and `Claude Code`); I01 **[REPORTED/INFERRED · Medium]** |
| macOS extra items | `...-overflow-a` / `-overflow-b` for large encrypted payloads (2.1.334 code); `Claude Code-write-check` probe (changelog 2.1.329) | same suffix scheme | I01; changelog 2.1.329 **[INFERRED/REPORTED · Medium]** |
| macOS fallback | `~/.claude/.credentials.json` (0600) when the Keychain rejects a write | `<D>/.credentials.json` | authentication **[VERIFIED · High]** |
| Linux | `~/.claude/.credentials.json` (0600) | `<D>/.credentials.json` | authentication **[VERIFIED · High]** |
| Windows | `%USERPROFILE%\.claude\.credentials.json` | `<D>\.credentials.json` | authentication **[VERIFIED · High]** |
| Windows (newer builds) | Windows Credential Manager is used when a cached feature flag (`tengu_windows_credman`) is on or `CLAUDE_CODE_FORCE_WINDOWS_CREDMAN=1` | undocumented | I03 **[INFERRED · Medium]** |

What the credential blob holds: the claude.ai OAuth login plus MCP server OAuth tokens and plugin "sensitive" values (logout removes "saved MCP server logins, and plugin sensitive values", troubleshoot-install; changelog 2.1.83 for plugin secrets). So MCP sign-ins and plugin secrets are per account folder as well. **[VERIFIED · High]**

`CLAUDE_SECURESTORAGE_CONFIG_DIR` (undocumented) overrides which slot is used independently of `CLAUDE_CONFIG_DIR`; an empty value pins the default unsuffixed slot (#79223 with live tests on 2.1.257; #92252 workaround; I01). Identity fields then still come from the `.claude.json` of `CLAUDE_CONFIG_DIR`, so the displayed account can differ from the billed account (#79223 comment). **[REPORTED · High]**

### 3.2 Side-by-side

| Aspect | Unset | `CLAUDE_CONFIG_DIR="$HOME/.claude"` |
| --- | --- | --- |
| Settings, `projects/`, plugins, history | `~/.claude/...` | same folder |
| Global config (identity, trust, MCP, onboarding) | `~/.claude.json` | `~/.claude/.claude.json` (a different, usually empty file) |
| macOS Keychain slot | `Claude Code-credentials` | `Claude Code-credentials-<sha256("$HOME/.claude")[:8]>` |
| Linux/Windows credential file | `~/.claude/.credentials.json` | same file |
| Observed on macOS | `loggedIn: true` | `loggedIn: false` (#92252, 2.1.261, with repro; trailing slash variant also false) |
| Observed on Windows | logged in, identity from `~/.claude.json` | `loggedIn: true` but `email/orgId/orgName: null` (#87447 repros B and C, 2.1.233) |
| IDE lock written by the extension | `~/.claude/ide` | `~/.claude/ide` (same) |

Local evidence for the file placement: E07 and the suggested `<SP>/fakehome/.claude` run (fake `HOME`) put `.claude.json` inside `.claude/` (re-run during verification as V02 on 2.1.221 and 2.1.334, same result). The docs say the same twice: claude-directory intro ("The same applies to `.claude.json`") and troubleshoot-install "Check directory permissions" ("If you set `CLAUDE_CONFIG_DIR`, the global config file lives under that directory instead of your home directory"). The unset case was not run (rules forbid it; it would read the real default Keychain item); it rests on documentation, issues and the shipped code (the Keychain suffix is omitted only when the variable is unset or empty).

**Conclusion: explicit `~/.claude` is NOT equivalent to unset.** **[VERIFIED (docs + local placement) and REPORTED (behaviour) · High]** The only faithful way to launch "the default account" is to remove `CLAUDE_CONFIG_DIR` from the child environment.

---

## 4. (c) `claude auth status`

### 4.1 Invocation, output, exit codes

- `claude auth status [--json | --text]`; JSON is the default (help text: "--json Output as JSON (default)", "--text Output as human-readable text" in 2.1.221, "Output as plain text" in 2.1.334) (E04, E14). With both flags, text wins, in either order (E05; V05). **[VERIFIED · High]**
- JSON is pretty-printed with 2-space indentation on stdout; nothing on stderr in all runs (E05-E12). **[VERIFIED · High]**
- Exit 0 when `loggedIn` is true, 1 when false (cli-reference: "Exits with code 0 if logged in, 1 if not"; E05, E09-E11). **[VERIFIED · High]**
- Introduced in **2.1.41** together with `auth login`/`auth logout` (changelog). The changelog does not record when `--json`/`--text` appeared; both exist in 2.1.221. **[REPORTED · High]**

### 4.2 Fields

| Field | Type / values | Since | Evidence |
| --- | --- | --- | --- |
| `loggedIn` | boolean; true when any credential source is configured (stored login, env token/key, `apiKeyHelper`, third-party provider). Not validated. | 2.1.41 | E05, E09-E11 **[VERIFIED · High]** |
| `authMethod` | `none`, `claude.ai`, `oauth_token`, `api_key`, `api_key_helper`, `third_party` | 2.1.41 | cli-reference **[VERIFIED · High]**; matrix in 4.3 |
| `apiProvider` | observed `firstParty`, `bedrock`, `vertex`, `foundry`, `anthropicAws`, `anthropicGoogleCloud`, `mantle`; `gateway` appears in 2.1.334 code | 2.1.41 | E10/E11 **[VERIFIED · High]**; I12 **[INFERRED · Medium]** for `gateway` |
| `apiKeySource` | `ANTHROPIC_API_KEY`, `apiKeyHelper`, `/login managed key`; absent when none | 2.1.41 | E09/E10; #45922 **[VERIFIED/REPORTED · High]** |
| `email`, `orgId`, `orgName`, `subscriptionType` | present when `authMethod` is `claude.ai`; identity read from `oauthAccount` in the folder's `.claude.json`, plan from the stored credential; `subscriptionType` seen as `pro`, `max`, `null`; code also handles `team`, `enterprise` | 2.1.41 | #45922 (2.1.98, JSON sample), #88353, #74903 **[REPORTED · High]**; I11/I12 **[INFERRED · High]** |
| `forcedLoginMethod` | `claudeai`/`console`/`gateway` when managed settings force one | <=2.1.221 | I11 **[INFERRED · Medium]** |
| `configDirectory` | the effective config dir string as given | 2.1.268 | changelog 2.1.268; cli-reference; E06 **[VERIFIED · High]** |
| `projectsDirectory` | `<configDirectory>/projects` | <=2.1.261 (exact version unknown) | E06; #92252 **[VERIFIED · High]** |
| `analyticsDisabled` (+ `analyticsPending`) | boolean | recent | E06; I12 **[VERIFIED · High]** |
| `loginExpiresAt` | ISO timestamp of the latest expected end of a stored claude.ai login, or `null` | 2.1.318 | changelog; authentication "Check when a stored login ends"; E06 **[VERIFIED · High]** |
| `consoleProfileSignInOffered`, `gatewaySignInOffered`, `allowedProviders`, `storedClaudeAiLogin`, `planTier` (`pro`, `max_5x`, `max_20x`, `max_other`, `other`), `storedLoginOrganizationUuid`, `organizationSignInOrgId`, `hybridSignInOffered` | optional | 2.1.3xx | E06 (first one); I12 **[INFERRED · Medium]** |

2.1.221, logged out (E05): `{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty"}`.
2.1.334, logged out (E06): adds `analyticsDisabled`, `projectsDirectory`, `configDirectory`, `loginExpiresAt: null`, `consoleProfileSignInOffered: true`.
Logged-in claude.ai shape (#45922, identity redacted): `{"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty", "apiKeySource": "/login managed key", "email": "...", "orgId": "<uuid>", "orgName": "...", "subscriptionType": null}`.

### 4.3 Credential-source matrix (fake values, no network; E09-E11 and E15, identical on 2.1.221 and 2.1.334)

| Environment / settings in the scratch folder | `loggedIn` | `authMethod` | `apiProvider` | `apiKeySource` | exit |
| --- | --- | --- | --- | --- | --- |
| nothing | false | `none` | `firstParty` | - | 1 |
| `ANTHROPIC_API_KEY=<fake>` | true | `api_key` | `firstParty` | `ANTHROPIC_API_KEY` | 0 |
| `env.ANTHROPIC_API_KEY` in `<D>/settings.json` | true | `api_key` | `firstParty` | `ANTHROPIC_API_KEY` | 0 |
| `CLAUDE_CODE_OAUTH_TOKEN=<fake>` | true | `oauth_token` | `firstParty` | - | 0 |
| `ANTHROPIC_AUTH_TOKEN=<fake>` | true | `oauth_token` | `firstParty` | - | 0 |
| `ANTHROPIC_BASE_URL=https://gateway.example.invalid` + `ANTHROPIC_AUTH_TOKEN` | true | `oauth_token` | `firstParty` | - | 0 |
| `apiKeyHelper` in `<D>/settings.json` (script logged 0 calls) | true | `api_key_helper` | `firstParty` | `apiKeyHelper` | 0 |
| `CLAUDE_CODE_USE_BEDROCK=1` | true | `third_party` | `bedrock` | - | 0 |
| `CLAUDE_CODE_USE_VERTEX=1` | true | `third_party` | `vertex` | - | 0 |
| `CLAUDE_CODE_USE_FOUNDRY=1` | true | `third_party` | `foundry` | - | 0 |
| `CLAUDE_CODE_USE_ANTHROPIC_AWS=1` | true | `third_party` | `anthropicAws` | - | 0 |
| `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD=1` | true | `third_party` | `anthropicGoogleCloud` | - | 0 |
| `CLAUDE_CODE_USE_MANTLE=1` | true | `third_party` | `mantle` | - | 0 |
| cwd = an untrusted project whose `.claude/settings.json` has `env.ANTHROPIC_API_KEY` (E15) | false | `none` | `firstParty` | - | 1 |
| cwd = an untrusted project whose `.claude/settings.json` has `apiKeyHelper` (E15; helper not executed) | true | `api_key_helper` | `firstParty` | `apiKeyHelper` | 0 |
| cwd = an untrusted project whose `.claude/settings.json` has `env.CLAUDE_CODE_USE_BEDROCK=1` (E15) | true | `third_party` | `bedrock` | - | 0 |

**[VERIFIED · High]** Three consequences: `loggedIn: true` proves nothing about validity; an inherited variable silently replaces the folder's own login; and the answer depends on the **working directory**, because a repository's settings can add an `apiKeyHelper` or select a provider even before the folder is trusted (credential variables in a project `env` block were withheld in the same test). Verification run V07 pre-seeded `projects["<repo>"].hasTrustDialogAccepted: true` in the scratch `.claude.json`: `auth status` still ignored the repository's `env.ANTHROPIC_API_KEY` on both versions. The docs say project and local `env` values apply "after you trust the workspace, or at startup in `-p` mode" (settings-reference, "When Claude Code applies `env` values"), so a trusted interactive session or a `-p` run in that repository may use a key that `auth status` does not show **[INFERRED · Medium]**. Changelog 2.1.286: before it, a Console sign-in's stored API key was reported as `claude.ai`; now `api_key` **[REPORTED · High]**.

### 4.4 `--text`

Human-oriented `label: value` lines. Observed: `API key: ANTHROPIC_API_KEY`; `API provider: Amazon Bedrock` + `AWS region: us-east-1`; `Auth token: CLAUDE_CODE_OAUTH_TOKEN`; logged out: `Not logged in. Run claude auth login to authenticate.` (E05, E12). Since 2.1.318 a claude.ai login adds `Sign-in ends: between <date> and <date> (<ISO>)` (authentication). Do not parse text. **[VERIFIED · High]**

### 4.5 Side effects

- Creates the folder and missing parents, writes `.claude.json` (with migration flags such as `migrationVersion`) and `backups/.claude.json.backup.<ms>`; 2.1.221 leaves an empty `.claude.json.lock/` directory (E05, E08; re-run as V10). `.claude.json` is created with mode 0600 and the folders with 0755 (V10). `--version` and `--help` create nothing (E01, E04, V01, V09; claude-directory file table: `.claude.json` is created "when you start a session or run a subcommand such as `claude auth status`, but not for `--version` or `--help`"). **[VERIFIED · High]**
- With a read-only folder it still answers and writes nothing (E13). **[VERIFIED · High]**
- It can refresh OAuth tokens: changelog 2.1.301 ("unexpected sign-outs after a short command such as `claude auth status` ... exited in the middle of a token refresh"), 2.1.317 ("exiting before a slow token refresh was saved"), 2.1.325 (lock left behind on a Console profile). **[REPORTED · High]**
- The official extension itself runs `auth status --json` (with the workspace folder as cwd) and caches `projectsDirectory`, `orgName`, `orgId`, `apiProvider`; it also adopts the reported `configDirectory` as its config home when it differs from the host default ("follow a moved config home") (I05/I06, re-inspected during verification). 2.1.334 fixed `auth status` reversing Hebrew and Arabic folder names, "which left the VS Code session history empty" (changelog 2.1.334, #99816). **[INFERRED/REPORTED · High]**

### 4.6 Argument parsing hazard

`claude --help` shows `Usage: claude [options] [command] [prompt]`. A first argument that is not a known subcommand becomes the prompt; with stdout not a TTY the CLI runs non-interactively (help text for `-p`; E02/E03 transcripts show `entrypoint: sdk-cli`, `promptSource: sdk`). E02/E03 produced transcripts under `<D>/projects/<cwd-slug>/`, `sessions/`, `memory/`, and exit 1 with `Not logged in · Please run /login` only because no credential existed. Near-miss typos of single words get a "Did you mean" since 2.1.111 (changelog), but an argument containing a space is sent as a prompt (VERIFIED, E02/E03 transcripts re-inspected during verification: user message `auth --help`, assistant `model: "<synthetic>"`, error `authentication_failed`). That `auth` on a CLI older than 2.1.41 is also run as a prompt follows from the `[prompt]` usage line and was not observed. **[VERIFIED (no-credential case) · High; older-CLI case and consequence with credentials INFERRED · High]**

---

## 5. (d) `claude auth login`

### 5.1 Options (E04 on 2.1.221, E14 on 2.1.334; cli-reference)

```
Usage: claude auth login [options]
  --claudeai       Use Claude subscription (default)
  --console        Use Anthropic Console (API usage billing) instead of Claude subscription
  --email <email>  Pre-populate email address on the login page   (2.1.334: "Fill in the email address on the login page")
  -h, --help       Display help for command
  --sso            Force SSO login flow                             (2.1.334: "Log in with SSO")
```
`--console` exists since 2.1.79 (changelog). There is no non-interactive flag (#88601 lists exactly these four). **[VERIFIED · High]**

### 5.2 Flow

- Opens the browser and prints the URL; if the browser shows a code instead of redirecting, the user pastes it at `Paste code here if prompted`; `claude auth login` "reads the pasted code from standard input" (troubleshoot-install "OAuth login fails in WSL2, SSH, or containers"; authentication "Log in to Claude Code"). Paste support in `auth login` since 2.1.126; 2.1.326 echoes the pasted code. **[VERIFIED/REPORTED · High]**
- 2.1.221 behaviour from the shipped auth module (I11): writes "Opening browser to sign in…", "If the browser didn't open, visit: <url>", then the paste prompt; accepts a stdin line of the form `<code>#<state>` and rejects other shapes with "Invalid code. Please make sure the full code was copied."; `--email` becomes the login hint, `--sso` selects the SSO method, a single managed `forceLoginOrgUUID` is passed into the flow. **[INFERRED · High]**
- If `CLAUDE_CODE_OAUTH_REFRESH_TOKEN` is set (with the required `CLAUDE_CODE_OAUTH_SCOPES`), `auth login` exchanges it without a browser (env-vars; I11). Must be stripped from any environment where the user is expected to log in interactively. **[VERIFIED · High]**
- Managed policy: `forceLoginMethod`/`forceLoginOrgUUID` apply to terminal, VS Code and SDK logins (v2.1.212+); before 2.1.316 `auth login` refused when the policy required a gateway (authentication; changelog 2.1.316). **[VERIFIED · High]**
- Keyless Console sign-in (added during verification): choosing "Sign in with your Console account" (no API key, v2.1.242+) stores the login as an Anthropic **profile** in the shared Anthropic configuration directory, not in `<D>`, and per the docs "Claude Code signs you out of any claude.ai login stored on the machine"; undoing it with `/logout` "removes and revokes the credential this sign-in wrote" (authentication, "Sign in without an API key"). Whether "on the machine" reaches the claude.ai logins of other `CLAUDE_CONFIG_DIR` folders was not tested. **[VERIFIED docs · High; cross-folder scope unknown]**

### 5.3 Completion signalling

| Outcome | Signal | Evidence |
| --- | --- | --- |
| Success | stdout `Login successful.`, exit 0 | I11 **[INFERRED · High]**; troubleshoot-install quotes the message |
| Failure (OAuth error, refresh-token exchange failure, org not allowed, mutually exclusive flags) | stderr `Login failed: <reason>` or a specific message, exit 1 | I11 **[INFERRED · High]** |
| Login could not be saved (lock file, full disk) | exit 1 since 2.1.332; earlier versions printed success | changelog 2.1.332 **[REPORTED · High]** |
| Ctrl+C / closed terminal | not documented; expect a signal exit (for example 130) or, in VS Code, `TerminalExitStatus.code === undefined` when the user closes the terminal; `TerminalExitStatus.reason` (`TerminalExitReason`: `Unknown`, `Shutdown`, `Process`, `User`, `Extension`) tells a user close or window reload apart from a process exit | vscode.d.ts `TerminalExitStatus`, `TerminalExitReason` **[VERIFIED for VS Code side]**; CLI side **[INFERRED · Low]** |

After any outcome, the reliable check is a fresh `auth status --json` for that folder.

### 5.4 Inside a VS Code integrated terminal

It is a normal pty: the browser opens on the local machine and the paste fallback works. The documented VS Code sign-in fallback is exactly this ("click Run `claude` in terminal, and run `/login` there", vs-code "Sign in to a Claude apps gateway"). In remote windows (SSH/WSL/containers) the localhost callback may not reach the CLI; the paste path covers it (troubleshoot-install). Since 2.1.274 the official panel notices sign-ins/sign-outs made in a terminal without a reload when `CLAUDE_CONFIG_DIR` comes from its setting (changelog). **[VERIFIED/REPORTED · High]**

### 5.5 Related commands

- `claude auth logout`: removes and revokes the stored login and, with it, saved MCP server logins and plugin secrets (troubleshoot-install step 4, which describes `/logout`; changelog 2.1.323, which says `claude auth logout` "also removes saved MCP server logins and plugin secrets"); prints a success line and exits 0, or `Logout failed: ...` and exits 1 (I11). In 2.1.221 code the logout routine revokes the first-party refresh token(s) and then deletes the whole secure-storage entry for the folder's slot (verification re-inspection). `/logout` also resets first-launch setup (authentication); `claude auth logout` calls the same routine without clearing onboarding (I11). For a keyless Console sign-in the credential lives in the shared Anthropic profile directory, so logging out reaches outside `<D>` (see 5.2). **[VERIFIED · High]**
- `claude setup-token`: prints a one-year OAuth token for `CLAUDE_CODE_OAUTH_TOKEN`, saves nothing (authentication). Out of bounds for this product (token handling). **[VERIFIED · High]**
- `claude purge [path]` (2.1.288+; `claude project purge` before) deletes a project's transcripts, tasks, file history, history lines and `.claude.json` entry for the current config dir (cli-reference; E14 help). **[VERIFIED · High]**

---

## 6. (e) Environment variables

### 6.1 Credential precedence (authentication, "Authentication precedence")

0. A signed-in Claude apps **gateway** session outranks everything below. **[VERIFIED · High]**
1. Cloud provider when `CLAUDE_CODE_USE_BEDROCK` / `_VERTEX` / `_FOUNDRY` is set (E10/E11 show the same `third_party` treatment for `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `_ANTHROPIC_GOOGLE_CLOUD`, `_MANTLE`).
2. `ANTHROPIC_AUTH_TOKEN` (Bearer).
3. `ANTHROPIC_API_KEY` (X-Api-Key; interactive sessions ask once and remember the choice, presumably in the folder's `.claude.json` [INFERRED · Medium]; `-p` always uses it).
4. `apiKeyHelper` output.
5. `CLAUDE_CODE_OAUTH_TOKEN`.
6. Anthropic profile / federation (`ANTHROPIC_PROFILE`; `ANTHROPIC_FEDERATION_RULE_ID` + `ANTHROPIC_ORGANIZATION_ID`; active profile from `active_config` or `default`: `oidc_federation` ranks above a login, `user_oauth` below a working login). A stored Console API key from `/login` wins over these sources unless `CI` is set.
7. Subscription OAuth from `/login`, i.e. the account folder's own credential.

**[VERIFIED · High]** Only level 7, a stored Console API key, and an `apiKeyHelper`/`env` entry written in `<D>/settings.json` are tied to the account folder. Everything else comes from the process environment or from shared stores, and can make two different account folders bill the same identity.

### 6.2 Variables that override or conflict with config-dir authentication

| Variable | Effect on a per-folder account | Evidence |
| --- | --- | --- |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` | Replace the folder login; `auth status` reports them as logged in | 6.1; E09 |
| `CLAUDE_CODE_USE_BEDROCK` / `_VERTEX` / `_FOUNDRY` / `_ANTHROPIC_AWS` / `_ANTHROPIC_GOOGLE_CLOUD` / `_MANTLE` | Switch provider; folder login unused ("A claude.ai sign-in left over ... stays unused", vs-code) | E10/E11; vs-code |
| `ANTHROPIC_BASE_URL` | Routes first-party traffic elsewhere; `apiProvider` stays `firstParty` | E10 |
| `ANTHROPIC_PROFILE`, `ANTHROPIC_CONFIG_DIR`, `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_IDENTITY_TOKEN[_FILE]` | Profile/federation credentials shared across folders | authentication; WIF reference |
| `CLAUDE_CODE_OAUTH_REFRESH_TOKEN` + `CLAUDE_CODE_OAUTH_SCOPES` | `auth login` signs in without a browser | env-vars |
| `CLAUDE_SECURESTORAGE_CONFIG_DIR` (undocumented) | Decouples credential slot from config folder | #79223, #92252 |
| `CLAUDE_CODE_SIMPLE=1` / `--bare` | No OAuth/Keychain reads; only API key or `apiKeyHelper` | env-vars; `--help` |
| `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` | Host-owned routing; settings-file auth variables ignored | env-vars |
| `HOME`, `USERPROFILE`, `XDG_CONFIG_HOME`, `APPDATA` | Move the defaults (`~/.claude`, `~/.claude.json`, profile dir) | settings-reference; server-managed-settings |
| `CLAUDE_CODE_CUSTOM_OAUTH_URL`, `USE_LOCAL_OAUTH`, `USE_STAGING_OAUTH` | Change the global-config file name (`.claude-custom-oauth.json` ...) and the Keychain service infix | I01 **[INFERRED · Medium]** |
| `env` blocks in `<D>/settings.json` or managed settings | Can set any of the above, including `CLAUDE_CONFIG_DIR` | E11; env-vars "Precedence" |

Settings-file `env` values overwrite the shell's value in most sessions; an empty string cancels a provider variable for provider selection but subprocesses still inherit it (env-vars "Precedence"). Project/local settings cannot set `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_TMPDIR`, OS directory variables or the OAuth variables (settings-reference). **[VERIFIED · High]**

### 6.3 Other variables relevant to a multi-account manager

| Variable / setting | Relevance | Evidence |
| --- | --- | --- |
| `DISABLE_AUTOUPDATER=1` | Stops background updates; `claude update` still works | env-vars; setup **[VERIFIED]** |
| `DISABLE_UPDATES=1` | Blocks all updates | env-vars **[VERIFIED]** |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | Any non-empty value (even `0`) disables auto-updates, telemetry, error reporting, release notes, feature-flag fetch | env-vars **[VERIFIED]** |
| `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING` | Any non-empty value (even `0`) opts out; `DISABLE_TELEMETRY` also disables feature-flag fetching | env-vars **[VERIFIED]** |
| `cleanupPeriodDays` (setting, default 30, min 1, `0` invalid) | Per-folder transcript retention sweep | settings-reference; claude-directory **[VERIFIED]** |
| `CLAUDE_CODE_SKIP_PROMPT_HISTORY=1` | No transcripts or prompt history | env-vars **[VERIFIED]** |
| `CLAUDE_CODE_PROJECT_DIR_NAME` | Pins `projects/<name>` (only with `CLAUDE_CONFIG_DIR`; launch env only; 2.1.234+) | sessions; env-vars **[VERIFIED]** |
| `CLAUDE_CODE_TMPDIR` | Moves the shared temp tree | env-vars **[VERIFIED]** |
| `CLAUDE_CODE_AUTO_CONNECT_IDE`, `autoConnectIde`, `CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL`, `autoInstallIdeExtension` | IDE connection/installation | env-vars; settings-reference **[VERIFIED]** |
| `CLAUDECODE` | Set to 1 in Claude-spawned subprocesses and by IDE extensions in their terminals. Verification note: the 2.1.334 VS Code extension's `EnvironmentVariableCollection` injects only `CLAUDE_CODE_SSE_PORT`; no `CLAUDECODE` injection was found in its bundle, so do not rely on it to detect a VS Code terminal | env-vars **[VERIFIED]**; bundle inspection **[INFERRED · Medium]** |
| `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` | Removes `CLAUDE_CONFIG_DIR` (and credentials) from the environment of subprocesses Claude Code starts, so a nested `claude` launched by a tool call or hook falls back to the default folder | env-vars "What the subprocess environment scrub removes" **[VERIFIED]** (added during verification) |
| `CLAUDE_CODE_CHILD_SESSION` | Marks nested sessions; a nested interactive `claude` started with it is excluded from `--resume`, `--continue`, history | env-vars **[VERIFIED]** |
| `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_SOCKET/TOKEN`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_AGENT_SDK_VERSION`, `CLAUDE_CODE_EXECPATH` | Present in this research shell because it runs under the VS Code panel; `CLAUDE_CODE_ENTRYPOINT=claude-vscode` was copied into a transcript in E02 | E02; env listing **[VERIFIED]** |
| `CLAUDE_CODE_SSE_PORT` | Injected by the extension into integrated terminals; tells the CLI which IDE port to prefer | I07/I10 **[INFERRED · High]** |
| `CLAUDE_CODE_RESUME_*` | The extension removes them before starting panel sessions | vs-code **[VERIFIED]** |
| `NoDefaultCurrentDirectoryInExePath=1` | The extension sets it in terminals it opens (Windows: no executable lookup in the cwd) | I09 **[INFERRED · High]** |

---

## 7. (f) Settings hierarchy and what is per account

Precedence, highest first: managed (file, MDM/registry, server-managed) -> `--settings` -> `.claude/settings.local.json` -> `.claude/settings.json` -> user `<D>/settings.json`. Lists such as `permissions.allow` merge; a few security keys honour the stricter value from lower levels (settings "Settings precedence", "Exceptions"). Environment variables are not a level: precedence is decided per key (e.g. `ANTHROPIC_MODEL` beats `model`). **[VERIFIED · High]**

| Item | Per account (`<D>`) | Per project (repo) | Machine / org |
| --- | --- | --- | --- |
| Settings | `<D>/settings.json` | `.claude/settings.json`, `.claude/settings.local.json` (can add `apiKeyHelper` or select a provider for every account working in the repo, E15) | managed settings |
| Instructions | `<D>/CLAUDE.md`, `<D>/rules/` | `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/`, `AGENTS.md` | managed `CLAUDE.md` |
| Auto memory | `<D>/projects/<slug>/memory/` (unless `autoMemoryDirectory` is set, which any scope including a repo can do) | - | - |
| MCP servers | user and local scope in `<D>/.claude.json`; MCP OAuth tokens in the credential slot; claude.ai connectors from the signed-in account | `.mcp.json` (approval stored per account) | `managed-mcp.json` |
| Permissions | user rules in `<D>/settings.json` | project/local rules; standing approvals go to the repo's `settings.local.json` | managed rules |
| Workspace trust | `projects["<path>"].hasTrustDialogAccepted` in `<D>/.claude.json` (each account re-asks) | - | - |
| Skills, commands, agents, output styles, workflows, keybindings, themes, plugins | `<D>/...` | `.claude/...` | managed plugins/marketplaces |
| Global-config keys (`autoConnectIde`, `autoInstallIdeExtension`, ...) | `<D>/.claude.json` only | - | - |
| Feature flags cache | saved "on the machine" (env-vars); the shipped code reads them from `cachedGrowthBookFeatures` in the folder's `.claude.json` (I03, INFERRED), so a new folder starts without them | - | - |

Sources: settings; settings-reference (`env`, `cleanupPeriodDays`, global config); claude-directory; memory; mcp ("MCP installation scopes"); env-vars "First session after an install or upgrade". **[VERIFIED · High]**
Changelog 2.1.334 fixed `/memory` naming `~/.claude/CLAUDE.md` when `CLAUDE_CONFIG_DIR` points elsewhere; 2.1.327 fixed `/statusline` writing to `~/.claude/settings.json`. Older versions may still write a few files into `~/.claude` even with a custom folder. **[REPORTED · High]**

---

## 8. (g) VS Code integration

### 8.1 The official extension (2.1.334, local `package.json`)

- `engines.vscode ^1.94.0`; `activationEvents: onStartupFinished, onWebviewPanel:claudeVSCodePanel`; `capabilities.untrustedWorkspaces.supported: false` (does not run in Restricted Mode). **[VERIFIED · High]**
- 29 `claudeCode.*` settings in 2.1.334. Those relevant here (I14):

| Setting | Scope | Default | Meaning |
| --- | --- | --- | --- |
| `claudeCode.environmentVariables` | `machine` | `[]` | array of `{name, value}` added to the Claude process environment ("Prefer setting environment variables in Claude's settings.json") |
| `claudeCode.claudeProcessWrapper` | `machine` | - | executable that launches Claude; the bundled binary path is passed to it as an argument |
| `claudeCode.useTerminal` | window | `false` | terminal mode instead of the panel |
| `claudeCode.disableLoginPrompt` | window | `false` | never ask to sign in (external auth) |
| `claudeCode.initialPermissionMode`, `allowDangerouslySkipPermissions` | `machine` | - | |
| `claudeCode.archiveInactiveSessions` | `application` | 14 | auto-archive sessions in the list |

- Commands include `claude-vscode.logout` ("Claude Code: Logout"), `claude-vscode.terminal.open`, `claude-vscode.newConversation`. The panel also offers **Sign out** and a **Switch account** entry (vs-code). **[VERIFIED · High]**
- URI handler `vscode://anthropic.claude-code/open?prompt=...&session=<id>` opens a tab, resuming a session from the open folder (vs-code "Launch a VS Code tab from other tools"). **[VERIFIED · High]**

### 8.2 How environment variables reach the extension's Claude processes

- Documented: put shared variables in `~/.claude/settings.json` `env` so CLI and extension share them; use `environmentVariables` for the Claude process; if `ANTHROPIC_API_KEY` from the shell is missing, launch VS Code with `code .` (vs-code "Configure settings", "Get started"). **[VERIFIED · High]**
- Mechanism (established fact, consistent with I08): child env = copy of the extension-host env, minus some variables, with `environmentVariables` overlaid (setting wins). The extension also removes `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, `TRACEPARENT`, `TRACESTATE` and sets `CLAUDE_CODE_ENTRYPOINT=claude-vscode` for its processes (I08). **[INFERRED · High]**
- `machine` scope means "can be set only in user settings or only in remote settings", is not overridable in workspace or folder settings and is not synced (VS Code contribution-points, "scope" table). User settings are per VS Code profile: the VS Code source describes `MACHINE` as configurable "only in local and remote user settings", while `APPLICATION` and `APPLICATION_MACHINE` are limited to the **default profile** user settings (`src/vs/platform/configuration/common/configurationRegistry.ts`, `ConfigurationScope`), and profiles are associated with folders or workspaces and can differ between open windows (VS Code docs `docs/configure/profiles.md`). So a `CLAUDE_CONFIG_DIR` in this setting applies to every window that uses the same profile on that machine (or remote host), not necessarily to every window. **[VERIFIED (scope semantics) · High; per-window effect on the official panel INFERRED · Medium, test in Phase 01]** (Corrected during verification; the earlier text said "every window".)
- Changes are picked up live: changelog 2.1.268/2.1.269 (session list and settings toggles honour `CLAUDE_CONFIG_DIR` from settings), 2.1.271 (tabs/sidebar switch folder without reload), 2.1.274 (terminal sign-ins visible), 2.1.284 (absolute paths only; value passed to terminals that continue a chat). **[REPORTED · High]**
- The extension host's own `process.env` is shared by all extensions in that window. Mutating it from another extension would influence the official extension undocumentedly; rejected for this product. (Verification note: the official extension itself sets `process.env.NoDefaultCurrentDirectoryInExePath = "1"` in the host at activation, so that one variable is already changed for every extension in the window; bundle inspection, INFERRED · High.)

### 8.3 Binary selection

- The panel uses the CLI bundled in the extension (`resources/native-binary/claude`; "The extension's version number is the Claude Code version it bundles"). The extension does not put `claude` on PATH; terminal use needs a standalone install (vs-code). **[VERIFIED · High]**
- `claudeProcessWrapper` replaces the launcher (wrapper receives the bundled path). With it set, older versions hid conversations (fixed 2.1.304) and some checks are skipped (vs-code). **[VERIFIED · High]**
- Terminal mode / "Open in Terminal": runs `claude` in an integrated terminal through shell integration (`executeCommand`, falling back to `sendText` after ~3 s), with `NoDefaultCurrentDirectoryInExePath=1` and the configured `CLAUDE_CONFIG_DIR` in the terminal env (I09). Verification note: the helper that picks that value returns nothing when `claudeProcessWrapper` is set, or when the host environment already has a different `CLAUDE_CONFIG_DIR`; the terminal then inherits the host value (bundle inspection, INFERRED · Medium). On Windows PowerShell it refuses to launch by bare name unless the installed CLI is on PATH ("Could not locate the Claude CLI on PATH", errors reference). **[VERIFIED docs / INFERRED details · High]**
- The extension's own `auth status` probe: argv array `["auth","status","--json"]`, no shell, stdin ignored, stdout capped, timeout then SIGKILL after 5 s, `windowsHide` (I05). **[INFERRED · High]**

### 8.4 Listing past conversations

- Panel: "Session history" with Local and Web tabs, search, rename, archive (auto after 14 days), groups saved per workspace folder; since 2.1.304 also lists sessions started by `claude -p`/Agent SDK in the workspace; "The extension and CLI share the same conversation history" and `claude --resume` continues them (vs-code). **[VERIFIED · High]**
- The list follows the config folder reported by `claude auth status`: after the probe, the extension adopts the reported `configDirectory` as its config home when it differs from the host default, and lists `<that folder>/projects` (or a fixed override in special modes). The cached `projectsDirectory` is used separately, to check whether a session is resumable by the child CLI. This is why an RTL folder name reversed in that output emptied the list before 2.1.334 (re-inspected bundle code; #99816 says the extension "follows that `configDirectory`" since about 2.1.269; changelog 2.1.334). **[INFERRED/REPORTED · High]** (Corrected during verification; the earlier text said the list is built from `projectsDirectory`.)
- "Open/Closed" filter counts a session as open when another Claude process on the machine runs it (vs-code "Filter the sessions list"); the per-folder `sessions/` markers are the likely source. **[INFERRED · Medium]**
- Transcript format is internal and changes between versions (sessions "Where transcripts are stored"). Details are in `SESSION_STORAGE_RESEARCH.md`. **[VERIFIED · High]**

### 8.5 Terminal environment

The extension adds `CLAUDE_CODE_SSE_PORT=<port>` to integrated terminals through its `EnvironmentVariableCollection` (I07); in 2.1.334 that is the only variable it puts in the collection (verification re-inspection). The docs state IDE extensions also set `CLAUDECODE` in their terminals (env-vars), but no such injection was found in the 2.1.334 bundle. `TerminalOptions.env` merges into the window environment unless `strictEnv: true`; `shellPath`/`shellArgs` launch a program directly; `TerminalExitStatus.code` is 0/non-zero/`undefined` (user closed); `EnvironmentVariableCollection.getScoped({workspaceFolder})` gives per-folder collections (vscode.d.ts). **[VERIFIED (API) · High]**

### 8.6 IDE lock files and `/ide` across different config dirs

- Extension side: lock at `~/.claude/ide/<port>.lock`, or `$CLAUDE_CONFIG_DIR/ide/` when set; fresh token per activation; `ws://127.0.0.1` on a random port 10000-65535; header `X-Claude-Code-Ide-Authorization` (vs-code "The built-in IDE MCP server"). **[VERIFIED · High]** The variable consulted is the **extension host's** environment, not the `environmentVariables` setting; the lock JSON holds `pid`, `workspaceFolders`, `ideName`, `transport`, `runningInWindows`, `authToken` (I07). **[INFERRED · High]**
- CLI side: scans `<own D>/ide`, plus `~/.claude/ide` whenever `CLAUDE_CONFIG_DIR` is set (both 2.1.221 and 2.1.334), plus Windows-side folders under WSL; prefers the lock whose port equals `CLAUDE_CODE_SSE_PORT` (I10). **[INFERRED · High]**
- History: before 2.1.136 the extension always wrote `~/.claude/ide` and CLIs with a custom folder could not find it (#4739, #34800, #56370, #57443; changelog 2.1.136). **[REPORTED · High]**

| VS Code started with `CLAUDE_CONFIG_DIR` | Lock written to | Terminal CLI `CLAUDE_CONFIG_DIR` | Folders the CLI scans | `/ide` finds VS Code |
| --- | --- | --- | --- | --- |
| unset | `~/.claude/ide` | unset | `~/.claude/ide` | yes |
| unset | `~/.claude/ide` | `/acctB` | `/acctB/ide`, `~/.claude/ide` | yes (fallback) |
| `/acctA` | `/acctA/ide` | `/acctA` | `/acctA/ide`, `~/.claude/ide` | yes |
| `/acctA` | `/acctA/ide` | `/acctB` | `/acctB/ide`, `~/.claude/ide` | **no** |
| `/acctA` | `/acctA/ide` | unset | `~/.claude/ide` | **no** |

**[INFERRED · High]** (no interactive test possible under this phase's rules).

### 8.7 Remote windows

Extension settings with `machine` scope are per remote host; the Keychain, account folders and binaries live where the extension host runs (contribution-points scope table). Plan for an account set per host. **[INFERRED · Medium]**

---

## 9. (h) Version output, installation methods, executable locations

- `claude --version` prints `<semver> (Claude Code)` and exits 0: `2.1.221 (Claude Code)` (E01), `2.1.334 (Claude Code)` (E06); docs example `2.1.211 (Claude Code)` (setup). Parse with `^(\d+)\.(\d+)\.(\d+) \(Claude Code\)$`. **[VERIFIED · High]**

| Method | macOS / Linux | Windows | Updates | Evidence |
| --- | --- | --- | --- | --- |
| Native installer (recommended) | `~/.local/bin/claude` symlink -> `~/.local/share/claude/versions/<v>`; keeps 2 newest + running versions | `%USERPROFILE%\.local\bin\claude.exe` (updates rename the old file to `claude.exe.old.<ts>`) | automatic | setup; troubleshoot-install **[VERIFIED]** |
| Legacy local npm install | `~/.claude/local/` | `%USERPROFILE%\.claude\local` | - | troubleshoot-install **[VERIFIED]** |
| npm global `@anthropic-ai/claude-code` | `<npm prefix>/bin/claude` -> `.../@anthropic-ai/claude-code/bin/claude.exe` (native binary named `claude.exe` on every OS; postinstall hard-links/copies it from `@anthropic-ai/claude-code-<platform>`; Node-based fallback `cli-wrapper.cjs`) | npm shims `claude.cmd`, `claude.ps1` in the npm prefix pointing at `bin\claude.exe` | auto-update if prefix writable | package.json `bin`; local `ls`; setup "Install with npm"; troubleshoot-install (`claude.ps1`/`claude.cmd`) **[VERIFIED]** |
| Homebrew cask | `claude-code` (stable) / `claude-code@latest`; launcher on the Homebrew prefix PATH | - | manual (`brew upgrade`) unless `CLAUDE_CODE_PACKAGE_MANAGER_AUTO_UPDATE=1` | setup **[VERIFIED]**; exact link path **[INFERRED]** |
| WinGet | - | package `Anthropic.ClaudeCode`; install path not documented | manual (`winget upgrade`) unless `CLAUDE_CODE_PACKAGE_MANAGER_AUTO_UPDATE=1` | setup **[VERIFIED]** |
| apt / dnf / apk | system package `claude-code` | - | system updates | setup **[VERIFIED]** |
| VS Code / Cursor extension | `<ext>/resources/native-binary/claude` (not on PATH) | `claude.exe` in the same place | follows the extension | vs-code; local `ls` **[VERIFIED]** |

Windows pitfalls: an older Claude Desktop registers `Claude.exe` in `WindowsApps` that can shadow the CLI (troubleshoot-install); `.cmd` files cannot be launched with `execFile` (Node.js docs "Spawning .bat and .cmd files on Windows"). **[VERIFIED · High]**
This machine: only the npm install is on PATH (`which -a claude`); `~/.local/bin/claude`, Homebrew paths and `/usr/local/bin/claude` are absent; the extension holds 2.1.332, 2.1.333, 2.1.334; Cursor has no Claude extension. **[VERIFIED · High]**

---

## 10. Experiment and inspection log

`run_status.sh` (my helper, used from E07 on): `env -i HOME=<fake> PATH=/usr/bin:/bin:/usr/sbin:/sbin USER LOGNAME SHELL=/bin/zsh TMPDIR=<fake>/tmp/ LANG=en_US.UTF-8 TERM=xterm-256color XDG_CONFIG_HOME=<fake>/.config ANTHROPIC_CONFIG_DIR=<fake>/.config/anthropic CLAUDE_CONFIG_DIR=<given> [extra VAR=value...] perl -e 'alarm 45; exec @ARGV' sandbox-exec -f nonet.sb <binary> <args>`; it refuses an empty `CLAUDE_CONFIG_DIR`. `nonet.sb` = `(version 1)(allow default)(deny network-outbound (remote ip))`; checked first with `sandbox-exec -f nonet.sb curl https://example.com` -> "Couldn't connect" (code 000). `CLI221` = the npm binary, `CLI334` = the extension's bundled binary.

| ID | Exact command (paths shortened) | Observed output | Files created |
| --- | --- | --- | --- |
| E01 | `env -u CLAUDECODE CLAUDE_CONFIG_DIR=<SP>/e01-version/cfg claude --version` | `2.1.221 (Claude Code)`, exit 0 | none |
| E02 | zsh loop `env -u CLAUDECODE CLAUDE_CONFIG_DIR=<SP>/e02-help/cfg claude $args` with `args="auth --help"` etc. (not word-split) | `--help` alone: full help, exit 0. Others: `Not logged in · Please run /login`, exit 1; transcripts show prompt `"auth --help"`, `entrypoint: claude-vscode` (inherited), `promptSource: sdk`, assistant `model: "<synthetic>"` | `.claude.json`, `backups/`, `sessions/`, `projects/<cwd-slug>/<uuid>.jsonl` x4, `projects/<cwd-slug>/memory/` |
| E03 | same as E02 under `env -i HOME PATH USER LOGNAME SHELL TMPDIR LANG TERM CLAUDE_CONFIG_DIR=<SP>/e03-cleanenv-help/cfg` | same misparse, `entrypoint: sdk-cli` | same set |
| E04 | `env -i ... CLAUDE_CONFIG_DIR=<SP>/e04-help-fixed/cfg claude auth --help` (and `auth login --help`, `auth status --help`, `auth logout --help`, args passed separately) | help texts quoted in 5.1 and 4.1; exit 0 | none |
| E05 | `env -i ... CLAUDE_CONFIG_DIR=<SP>/e05-auth-status/cfg claude auth status` (+ `--json`, `--text`, `--json --text`) | JSON `{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty"}` exit 1; text `Not logged in. Run claude auth login to authenticate.` exit 1; `--json --text` gives text | `.claude.json` (keys `firstStartTime`, `machineID`, migration flags, `migrationVersion: 13`), `.claude.json.lock/` (dir), `backups/.claude.json.backup.<ms>` (holds only `firstStartTime`) |
| E06 | `env -i ... CLAUDE_CONFIG_DIR=<SP>/e06-bundled-2.1.334/cfg CLI334 --version` / `auth status` / `auth status --text` | `2.1.334 (Claude Code)`; JSON with `analyticsDisabled`, `projectsDirectory`, `configDirectory`, `loginExpiresAt: null`, `consoleProfileSignInOffered: true`; exit 1 | `.claude.json`, `backups/...` (no lock dir) |
| E07 | `run_status.sh <CLI221 or CLI334> <SP>/e07-fakehome/home{221,334} <cwd> <fakehome>/.claude -- auth status`; plus `run_status.sh CLI221 <SP>/fakehome <SP>/fakehome <SP>/fakehome/.claude -- auth status` | logged-out JSON, exit 1 | `.claude/.claude.json`, `.claude/backups/...` (+ `.claude.json.lock/` on 2.1.221); **no** `<fakehome>/.claude.json` |
| E08 | `run_status.sh CLI334 ... -- auth status` with `CLAUDE_CONFIG_DIR` = `<t1>/cfg/`, `relcfg`, `~/tcfg`, `<t4>/a/b/c`, `<t5>/My Account Dir` | `configDirectory` echoed verbatim (see 2.4) | as in 2.4 (literal `~` folder in cwd; parents created) |
| E09 | `run_status.sh <CLI221 or CLI334> ... ANTHROPIC_API_KEY=<fake>` / `CLAUDE_CODE_OAUTH_TOKEN=<fake>` / `ANTHROPIC_AUTH_TOKEN=<fake> -- auth status` | matrix 4.3; exit 0 (the 2.1.221 API-key run took ~5 s, others <1 s) | `.claude.json`, `backups/` |
| E10 | `run_status.sh ... -- auth status` with `apiKeyHelper` in `<cfg>/settings.json`, `CLAUDE_CODE_USE_BEDROCK=1 AWS_REGION=us-east-1`, `CLAUDE_CODE_USE_VERTEX=1 ANTHROPIC_VERTEX_PROJECT_ID=fake-project CLOUD_ML_REGION=us-east5`, `CLAUDE_CODE_USE_FOUNDRY=1 ANTHROPIC_FOUNDRY_RESOURCE=fake-resource`, `CLAUDE_CODE_USE_ANTHROPIC_AWS=1 ...`, `ANTHROPIC_BASE_URL=https://gateway.example.invalid ANTHROPIC_AUTH_TOKEN=<fake>` | matrix 4.3; helper log empty (0 executions) | same |
| E11 | `run_status.sh ...` with `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD=1 ...`, `CLAUDE_CODE_USE_MANTLE=1 ...`, `<cfg>/settings.json` = `{"env":{"ANTHROPIC_API_KEY":"<fake>"}}`, and `{"env":{"CLAUDE_CONFIG_DIR":"<case>/redirected"}}` | providers as in 4.3; redirect case: `configDirectory: ".../redirected"`, exit 1 | redirect case: `cfg/.claude.json` (+ lock on 2.1.221) **and** `redirected/backups/...` |
| E12 | `run_status.sh ... <VAR> -- auth status --text` for API key, Bedrock, OAuth token | lines quoted in 4.4 | same |
| E13 | `chmod 555 <cfg>` then `run_status.sh ... -- auth status` | normal logged-out output, exit 1 | none |
| E14 | `run_status.sh CLI334 ... -- --help` and `-- auth login --help` | 2.1.334 command list (`purge`, `attach`, `logs`, `respawn`, `rm`, `stop`, `import` ...); login options in 5.1 | none |
| E15 | `run_status.sh <CLI221 or CLI334> <fake> <SP>/e15-projectsettings/<case>/proj <case>/cfg -- auth status`, where `proj/.claude/settings.json` holds `{"env":{"ANTHROPIC_API_KEY":"<fake>"}}`, `{"apiKeyHelper":"<script>"}` or `{"env":{"CLAUDE_CODE_USE_BEDROCK":"1","AWS_REGION":"us-east-1"}}` | rows "cwd = an untrusted project" in 4.3 (same on both versions); helper log never created | `cfg/.claude.json`, `cfg/backups/` |

Code and file inspections (read-only; helper `ctx.py <file> <needle> <before> <after> <max>` prints printable text around each match):

| ID | Command | What it showed |
| --- | --- | --- |
| I01 | `python3 -I ctx.py <ext>/extension.js 'CLAUDE_CONFIG_DIR' 220 220 30` | config root = raw env value or `~/.claude`, NFC-normalised; global config file placed in `CLAUDE_CONFIG_DIR` when non-empty, else in the home directory, with an OAuth-environment infix in its name; Keychain service built from `Claude Code` + infix + `-credentials` + optional `-<sha256[:8]>`, suffix omitted when the variable is unset/empty, `CLAUDE_SECURESTORAGE_CONFIG_DIR` taking priority; watcher for `env.CLAUDE_CONFIG_DIR` in settings files |
| I02 | `ctx.py <ext>/extension.js 'function J$(' 0 320 2` | plaintext credential path = `<secure-storage dir>/.credentials.json` |
| I03 | `ctx.py <ext>/extension.js 'var Y6e;function Kc(){' 0 900 2` and `'CLAUDE_CODE_FORCE_WINDOWS_CREDMAN'` | macOS: Keychain with plaintext fallback; Windows: Credential Manager only when flag `tengu_windows_credman` or the env override; else plaintext |
| I04 | `ctx.py <ext>/extension.js 'function tc(){' 0 330 2` | Keychain account name `USER` / OS user name; `claude-code-user` on Windows or for unusual names |
| I05 | `grep -o '.\{400\}\["auth","status".\{400\}' <ext>/extension.js` | how the extension spawns `auth status --json` (8.3) |
| I06 | `ctx.py <ext>/extension.js 'projectsDirectory' 350 250 6` | caches `projectsDirectory`, `orgName`, `orgId`, `apiProvider` from `auth status` |
| I07 | `grep -o '.\{250\}"ide").\{250\}' <ext>/extension.js`; `grep ... environmentVariableCollection` | lock dir from host env; lock JSON fields; `CLAUDE_CODE_SSE_PORT` injected into terminals |
| I08 | `grep -o '.\{150\}CLAUDECODE.\{150\}' <ext>/extension.js` | strips `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, `TRACEPARENT`, `TRACESTATE`; sets `CLAUDE_CODE_ENTRYPOINT=claude-vscode` |
| I09 | `grep -o '.\{200\}createTerminal({.\{400\}' <ext>/extension.js` | terminal env includes `NoDefaultCurrentDirectoryInExePath=1`, `CLAUDE_CONFIG_DIR` from the setting; some flows use `shellPath` = binary directly, `isTransient`, `hideFromUser` |
| I10 | `ctx.py CLI221 'function RTo(' 0 300 1`; `ctx.py CLI334 '".claude","ide").normalize("NFC")' 200 200 3`; `ctx.py CLI221 'CLAUDE_CODE_SSE_PORT' 220 260 10` | CLI scans `<D>/ide` plus `~/.claude/ide` when `CLAUDE_CONFIG_DIR` is set; port preference from `CLAUDE_CODE_SSE_PORT` |
| I11 | `python3 -I -c '<mmap read of CLI221 bytes 260455512..260461312>'` (the module exporting `authStatus`, `authLogin`, `authLogout`) | flows summarised in 4.2/5.2/5.3/5.5 |
| I12 | `ctx.py CLI334 'consoleProfileSignInOffered' 1500 700 3` | 2.1.334 JSON field list (4.2) |
| I13 | `ctx.py CLI221 'firstParty' 250 250 12` | provider names `firstParty`, `bedrock`, `vertex`, `foundry`, `anthropicAws`, `anthropicGoogleCloud`, `mantle`, `gateway` |
| I14 | `python3 -I pkgconf.py <ext>/package.json` | settings, scopes, defaults (8.1) |

Web/doc retrieval: `curl -sS -L https://code.claude.com/docs/en/<page>.md` for env-vars, cli-reference, settings, settings-reference, vs-code, authentication, setup, claude-directory, sessions, troubleshoot-install, errors, memory, mcp, managed-settings, server-managed-settings, devcontainer, jetbrains; `curl https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md`; `gh issue view <n> --repo anthropics/claude-code` (read-only) for the issues cited; `curl` of `microsoft/vscode-docs` (`api/references/contribution-points.md`, `docs/supporting/faq.md`) and `microsoft/vscode` (`src/vscode-dts/vscode.d.ts`); WebFetch of `https://platform.claude.com/docs/en/manage-claude/wif-reference` and `https://nodejs.org/api/child_process.html`.

---

## 11. Source index

Official documentation (fetched 2026-12-02):
- https://code.claude.com/docs/en/env-vars (variables table; "Set variables in settings files"; "Precedence"; subprocess scrub; feature-flag fetching)
- https://code.claude.com/docs/en/cli-reference (commands incl. `auth login/status/logout`, `purge`; flags)
- https://code.claude.com/docs/en/settings and https://code.claude.com/docs/en/settings-reference (`env`, "Variables Claude Code ignores in env", `cleanupPeriodDays`, global config keys)
- https://code.claude.com/docs/en/vs-code (extension settings, environmentVariables note, IDE MCP server and lock file, session history, terminal mode, URI handler)
- https://code.claude.com/docs/en/authentication (multiple accounts, credential management, precedence, profiles, setup-token)
- https://code.claude.com/docs/en/setup, https://code.claude.com/docs/en/troubleshoot-install (install methods, locations, login troubleshooting)
- https://code.claude.com/docs/en/claude-directory (directory explorer, application data, purge)
- https://code.claude.com/docs/en/sessions, https://code.claude.com/docs/en/memory, https://code.claude.com/docs/en/mcp, https://code.claude.com/docs/en/managed-settings, https://code.claude.com/docs/en/server-managed-settings, https://code.claude.com/docs/en/devcontainer, https://code.claude.com/docs/en/errors, https://code.claude.com/docs/en/jetbrains
- https://platform.claude.com/docs/en/manage-claude/wif-reference (Anthropic configuration directory, profiles)
- VS Code: `microsoft/vscode-docs` `api/references/contribution-points.md` (configuration scope), `docs/supporting/faq.md` (resolving shell environment); `microsoft/vscode` `src/vscode-dts/vscode.d.ts` (`TerminalOptions`, `TerminalExitStatus`, `EnvironmentVariableCollection`)
- Node.js: https://nodejs.org/api/child_process.html ("Spawning .bat and .cmd files on Windows")

Changelog: https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md, entries 1.0.6, 2.1.41, 2.1.79, 2.1.83, 2.1.111, 2.1.126, 2.1.136, 2.1.208, 2.1.251, 2.1.268, 2.1.269, 2.1.271, 2.1.274, 2.1.275, 2.1.284, 2.1.286, 2.1.288, 2.1.301, 2.1.304, 2.1.316, 2.1.317, 2.1.318, 2.1.323, 2.1.325, 2.1.326, 2.1.327, 2.1.329, 2.1.332, 2.1.334.

GitHub issues (anthropics/claude-code, read-only): #92252 (explicit default dir selects another Keychain entry), #87447 (config dir vs billed account; Windows repros), #79223 (`CLAUDE_SECURESTORAGE_CONFIG_DIR`), #88601 (per-dir slots, no credential sharing), #84275 and #90527 (hash-suffixed Keychain items accumulating), #45922 / #88353 / #74903 (`auth status` JSON samples), #4739 / #34800 / #56370 / #57443 (IDE lock files and `CLAUDE_CONFIG_DIR`), #49393 (`auth login` paste prompt regression).

Local artefacts (read-only): `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/{package.json,README.md,claude-code-settings.schema.json,extension.js,resources/native-binary/claude}`; `~/.nvm/versions/node/v24.11.1/lib/node_modules/@anthropic-ai/claude-code/{package.json,README.md,LICENSE.md,install.cjs,cli-wrapper.cjs,bin/claude.exe}`.

---

## 12. Design implications for Agent Workspace Manager

### Account identity and folders

1. An account is an absolute, canonical, immutable path string. Canonicalise once at creation (absolute, no `~`, no `..`, no trailing separator, NFC, symlinks resolved), store it, and pass exactly that string forever. Treat any later difference (moved folder, symlink alias, trailing slash) as a different account and tell the user why. Never rename or move an account folder on the user's behalf; it orphans the credential slot (Keychain items cannot be cleaned by us).
2. The "Default account" is the absence of `CLAUDE_CONFIG_DIR`. Launch it by deleting the variable from the child environment. Never emulate it with `CLAUDE_CONFIG_DIR=~/.claude`. If the host environment or `claudeCode.environmentVariables` already points at `~/.claude` explicitly, show a warning ("split identity: separate credential slot and `.claude.json`").
3. Reject empty values; never set or forward `CLAUDE_SECURESTORAGE_CONFIG_DIR`, and warn if it is present in the host environment.
4. Create new account folders with mode 0700 and nothing else. Do not pre-seed `.claude.json`, credentials or settings; Claude Code creates them. Expect per-account first-run onboarding, workspace-trust prompts, MCP approvals and feature-flag warm-up.

### Status detection

5. Use `claude auth status --json` only: argv array, no shell, `stdin` ignored, timeout (about 15 s), stdout cap, sanitized env (item 13). Run it with cwd = the workspace folder whose binding is being shown (repository settings can add an `apiKeyHelper` or select a provider, E15), and label project-originated results as "set by this repository". Also read the repository's `.claude/settings*.json` `env` block (non-secret key names only) because `auth status` ignored a repository `env.ANTHROPIC_API_KEY` that a trusted or `-p` session may still use (V07). Gate on parsed `--version`: never call `auth` below 2.1.41; mark `configDirectory` checks as unavailable below 2.1.268 and `loginExpiresAt` below 2.1.318.
6. When `configDirectory` exists, compare it with the path we passed; a mismatch means a settings or managed `env.CLAUDE_CONFIG_DIR` redirect. Also read (non-secret) `<D>/settings.json` for `env.CLAUDE_CONFIG_DIR`, `env.*` credentials and `apiKeyHelper`, and surface them.
7. Interpret `loggedIn` as "a credential source is configured". Display `authMethod`, `apiProvider`, `email`, `orgName`, `subscriptionType` exactly as reported; show "identity unknown" when `loggedIn` is true but identity is null; label env-sourced methods as "overridden by <VAR>" rather than as the account's login. Never derive billing identity from folder names.
8. Treat `auth status` as a writer: debounce, run on demand or on focus, never concurrently for one folder, never in a tight loop, never for all accounts at activation. Its token refresh is legitimate Claude Code behaviour, not ours.
9. Parse JSON tolerantly: unknown fields ignored, missing fields allowed, both exit code and `loggedIn` read (disagreement = "unknown").

### Login, logout, switching

10. Login = a visible integrated terminal that runs the resolved executable directly (`shellPath` = absolute binary, `shellArgs` = `auth login [--console|--claudeai|--sso|--email]`) with `env` carrying `CLAUDE_CONFIG_DIR` (or removing it). For an interactive login always drop `CLAUDE_CODE_OAUTH_REFRESH_TOKEN` and `CLAUDE_CODE_OAUTH_SCOPES` (they would sign in without the browser) and say so in the terminal banner; drop `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and provider flags only after the user confirms. Direct launch avoids shell rc files re-exporting variables. Completion = `TerminalExitStatus` (0 ok, 1 failed, `undefined` closed; use `reason` to tell a user close or window reload from a process exit) followed by a fresh `auth status`. We never read terminal output, never see URLs or codes, never touch the browser flow. Before a `--console` login, warn that the keyless Console option stores a shared Anthropic profile outside the account folder and, per the docs, signs out "any claude.ai login stored on the machine".
11. Logout only on an explicit user command, in a visible terminal, with a warning that it revokes the login and deletes MCP sign-ins and plugin secrets for that account (and, for a keyless Console sign-in, the shared Anthropic profile credential that other folders can also use). Removing an account from our list must not delete folders or credentials; offer "log out first" as an explicit option and explain that Keychain items otherwise remain.
12. Switching the official panel's account is a global, explicit action: it means editing the user-level `claudeCode.environmentVariables` (machine scope: every window that uses the current VS Code profile; `ConfigurationTarget.Global` writes to the active profile's user settings). Require confirmation, write an absolute path, preserve other entries, offer undo, and show the panel's current folder in our status bar. Evaluate in Phase 01 whether a VS Code profile per account (associated with a folder) gives per-window panel accounts without our extension touching other windows. Per-workspace binding is enforced only for terminals and processes we launch (per-terminal env or scoped `EnvironmentVariableCollection`); when the bound account differs from the panel's account, show a mismatch indicator and never switch automatically. Do not mutate the shared extension-host `process.env`.

### Environment hygiene

13. For every spawn: start from the host env; remove `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_CODE_EXECPATH`, `CLAUDE_AGENT_SDK_VERSION`, `TRACEPARENT`, `TRACESTATE`, `CLAUDE_SECURESTORAGE_CONFIG_DIR`; then set or delete `CLAUDE_CONFIG_DIR`. Detect (do not silently drop) `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_*`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_PROFILE`, `ANTHROPIC_CONFIG_DIR`, federation variables.
14. Anthropic profiles (`~/.config/anthropic`) can authenticate every account folder. Show it as a shared-credential warning; consider an opt-in per-account `ANTHROPIC_CONFIG_DIR` (documented for the SDK/CLI) after a dedicated test.

### IDE connection

15. Per-terminal account folders keep `/ide` working as long as VS Code was not started with `CLAUDE_CONFIG_DIR`. If the host env has one, warn that `/ide` only works for that account. Never create, link or clean `ide/` folders (that would touch `~/.claude`).

### History

16. Read transcripts read-only from `<D>/projects/<slug>/`; compute the slug like Claude Code (see `SESSION_STORAGE_RESEARCH.md`); expect format changes per version. Resume through `claude --resume <id>` in a terminal bound to the transcript's account, or through `vscode://anthropic.claude-code/open?session=<id>` only when the panel's current account matches (the URL opens in whichever VS Code window is focused, vs-code "Launch a VS Code tab from other tools").
17. Cross-account resume sends one organisation's transcript to another organisation's model; require an explicit confirmation naming both accounts. Shared project folders (opt-in policy) inherit every sharing account's retention sweep (`cleanupPeriodDays`), `claude purge`, and auto memory, and Claude Code's "open elsewhere" detection is per folder (`sessions/`), so concurrent use from two accounts is not detected. Keep Global sharing advanced and off.
18. Strip `CLAUDE_CODE_CHILD_SESSION` so sessions we start are not hidden from `--resume`; do not pass `CLAUDE_CODE_SKIP_PROMPT_HISTORY` or `--no-session-persistence` unless the user asks.

### Executable discovery and versions

19. Order: user-configured path -> PATH lookup -> native locations (`~/.local/bin/claude`, `%USERPROFILE%\.local\bin\claude.exe`) -> the official extension's bundled binary as a last, labelled fallback (undocumented interface). Validate every candidate with `--version` against the `(Claude Code)` pattern. On Windows prefer a real `.exe` (resolve npm's `claude.cmd` to `node_modules/@anthropic-ai/claude-code/bin/claude.exe`), never launch bare `claude` in PowerShell, set `NoDefaultCurrentDirectoryInExePath=1`, and beware `WindowsApps\Claude.exe`.
20. Keep a feature table keyed by version: `auth` 2.1.41; `--console` 2.1.79; paste in `auth login` 2.1.126; IDE locks honour `CLAUDE_CONFIG_DIR` 2.1.136; project settings cannot set `CLAUDE_CONFIG_DIR` 2.1.251; `configDirectory` 2.1.268; extension honours absolute-path `CLAUDE_CONFIG_DIR` 2.1.284; `api_key` reporting fix 2.1.286; `claude purge` 2.1.288; `loginExpiresAt` 2.1.318; login save failure exit 1 2.1.332. Expect version skew between PATH CLI and the extension.
21. One installation serves all accounts; auto-update settings live per account but update the shared binary. Surface this rather than managing updates.

### Hard boundaries confirmed by this research

22. Usage/quota information requires model-backed or interactive surfaces (`/usage`); `auth status` has none. Do not run `claude -p` or any prompt for quota, and never switch accounts on limits.
23. Never read `.credentials.json`, Keychain items, `credentials/<profile>.json` or terminal output; everything needed for status is in `auth status --json`, `settings.json` env blocks and the extension settings.

---

## 13. Open questions

1. Exit code of `claude auth login` on Ctrl+C, closed browser, timeout or localhost callback failure; whether it ever times out on its own. Needs a supervised test with a disposable account.
2. Full logged-in `auth status` JSON on current versions for each `authMethod` (especially `api_key` from a stored Console key, `storedLoginOrganizationUuid`, `planTier`) and the full set of `subscriptionType` values. Needs a disposable account.
3. Windows: when the `tengu_windows_credman` flag is on, which Credential Manager target names are used and whether they follow `CLAUDE_CONFIG_DIR` the same way.
4. Linux desktop: confirm no libsecret/keyring is ever used (docs say plaintext only).
5. Does the retention sweep and `claude purge` follow symlinked `projects/<slug>` folders? Decides whether per-project sharing by link is safe.
6. Format and stability of `<D>/sessions/*` markers, for cross-account "open elsewhere" detection.
7. Does `claude update`/`claude install` with `CLAUDE_CONFIG_DIR` stage into `<D>/downloads/` or `~/.claude/downloads/`?
8. Does `TerminalOptions.env` with `null` reliably remove an inherited variable on all three OSes (needed for the default account and for override removal)? Verify in Phase 01.
9. Which CLI version first emitted `projectsDirectory` (it was present in 2.1.261); minimum CLI version we support.
10. Will the official extension offer a workspace-scoped or per-window account mechanism? Today `environmentVariables` is machine-scoped, but `machine` settings are stored per VS Code profile: test in Phase 01 whether two windows on two profiles (each with its own `CLAUDE_CONFIG_DIR` entry) run the panel under two accounts at once, and how `ConfigurationTarget.Global` behaves when a profile does not include settings.
11. Should the product isolate `ANTHROPIC_CONFIG_DIR` per account by default? Needs a keyless-Console test and a product decision.
12. How long `auth status` can block on a slow token refresh, and whether a refresh can be triggered when the login is near expiry (affects timeout choice).
13. Cursor and other forks: same extension IDs, settings scopes and lock-file behaviour? Cursor is installed here without the Claude extension.
14. Meaning of `apiKeySource: "/login managed key"` next to `authMethod: "claude.ai"` (seen on 2.1.98) on current versions.
15. Whether `CLAUDE_CODE_SSE_PORT` alone (without a readable lock) is enough for the CLI to connect; affects terminals whose folder differs from the extension host's.
16. Exactly which project-settings keys and `env` variables `auth status` and interactive sessions honour before and after workspace trust (E15 showed `apiKeyHelper` and provider selection applied, an API key withheld, in an untrusted folder; V07 showed the key still withheld by `auth status` with a pre-seeded trust entry).
17. Scope of the keyless Console sign-in's "signs you out of any claude.ai login stored on the machine": only the current folder's slot, or every `CLAUDE_CONFIG_DIR` slot and the default Keychain item? Needs a supervised test with disposable accounts before we offer `--console` from the UI.

---

## Verification log

Adversarial verification, 2026-12-02 (area "claude-auth-config"). Each claim was re-checked against its primary source: docs re-fetched with `curl -sS -L https://code.claude.com/docs/en/<page>.md` (authentication, claude-directory, env-vars, cli-reference, vs-code, sessions, troubleshoot-install, setup, settings, settings-reference, errors, managed-settings, memory) and the WIF reference `.md`; the CHANGELOG from `raw.githubusercontent.com`; `gh issue view <n> --repo anthropics/claude-code` (read-only) for #92252, #87447, #84275, #79223, #88601, #45922, #88353, #74903, #4739, #34800, #56370, #57443, #49393, #99816; VS Code `contribution-points.md`, `profiles.md`, `faq.md`, `vscode.d.ts` and `configurationRegistry.ts`; Node.js `child_process.md`; read-only inspection of the shipped bundles; and the local runs below. No real config folder, Keychain item, credential store or VS Code setting was read or changed, and no prompt or model request was run.

Verification runs used my own helper `run.sh`: `env -i` with a fake `HOME`, `TMPDIR`, `XDG_CONFIG_HOME` and `ANTHROPIC_CONFIG_DIR` under `<VSP>` (= `/private/tmp/claude-<uid>/<project-slug>/<session-id>/scratchpad/verify-claude-auth-config`), `CLAUDE_CONFIG_DIR` refused unless non-empty and inside `<VSP>` (or relative to a cwd inside it), `sandbox-exec` with `(deny network-outbound (remote ip))` (checked: `curl https://example.com` -> "Couldn't connect"), a 45 s alarm, stdin `/dev/null`, and an argument allow-list that accepts only `--version`, `--help` variants and `auth status [--json|--text]`. `CLI221` = npm binary, `CLI334` = the extension's bundled binary.

| ID | Command (paths shortened) | Result |
| --- | --- | --- |
| V01 | `run.sh CLI221 or CLI334 ... <VSP>/v01/cfg-x -- --version` | `2.1.221 (Claude Code)` and `2.1.334 (Claude Code)`, exit 0, no folder created |
| V02 | `run.sh CLI ... <VSP>/v02-explicit-default/home<v> ... CLAUDE_CONFIG_DIR=<that home>/.claude -- auth status` | `.claude.json` inside `.claude/`, nothing at `<home>/.claude.json`; `.claude.json.lock/` only on 2.1.221 |
| V03 | `run.sh CLI334 ... CLAUDE_CONFIG_DIR=<VSP>/v03-pathforms/t1/cfg/`, `relcfg`, `~/tcfg` (last two also on CLI221) | trailing slash kept in `configDirectory`, files in `cfg/`; `relcfg` created under the cwd; a folder literally named `~` created in the cwd; nothing in the fake `HOME` |
| V04 | `run.sh CLI ... VAR=<fake> -- auth status` for: nothing, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` + token, `CLAUDE_CODE_USE_BEDROCK`, `_VERTEX`, `_FOUNDRY`, `_ANTHROPIC_AWS`, `_ANTHROPIC_GOOGLE_CLOUD`, `_MANTLE` | identical to the matrix in 4.3 on both versions; stderr empty |
| V05 | `<D>/settings.json` with `apiKeyHelper` (a script that logs each call) or `env.ANTHROPIC_API_KEY`; then `auth status --json --text` and `--text --json` | `api_key_helper` / `api_key`, exit 0; helper log never created; text wins in both orders |
| V06 | cwd = untrusted repo whose `.claude/settings.json` holds `env.ANTHROPIC_API_KEY`, `apiKeyHelper`, `env.CLAUDE_CODE_USE_BEDROCK` or `env.CLAUDE_CODE_OAUTH_TOKEN` | key: `none`, exit 1; helper: `api_key_helper`, exit 0, not executed; Bedrock: `third_party`/`bedrock`; OAuth token: `none` (both versions) |
| V07 | V06 key case with `projects["<repo>"].hasTrustDialogAccepted: true` pre-seeded in the scratch `.claude.json` | still `none`, exit 1 on both versions; the trust entry survived the run |
| V08 | `<D>/settings.json` = `{"env":{"CLAUDE_CONFIG_DIR":"<VSP>/v08-redirect/<v>/redirected"}}` | `configDirectory` = `.../redirected` (2.1.334); `cfg/.claude.json` plus `redirected/backups/` (split) on both |
| V09 | `run.sh CLI ... -- --help` | `Usage: claude [options] [command] [prompt]`; `-p` help: non-interactive "via -p, or when stdout is not a TTY"; no files |
| V10 | `CLAUDE_CONFIG_DIR=<VSP>/v10-sideeffects/p<v>/a/b/c`; then `chmod 555` on an existing empty folder | parents created; `.claude.json` mode 0600, folders 0755; lock dir on 2.1.221 only; read-only folder: normal answer, nothing written |
| V11 | `auth login --help`, `auth status --help`, `auth --help`, `auth logout --help` | login options as in 5.1 on both versions; `logout` has only `-h` |
| V12 | `auth status --text` with API key, Bedrock, OAuth token, nothing | lines exactly as quoted in 4.4, on both versions |

Code inspected read-only during verification (own `ctx.py` printing text around a match): the Keychain service builder in CLI 2.1.221 and in the 2.1.334 extension bundle (`sha256(raw value)` first 8 hex, suffix omitted when the variable is unset or empty, `CLAUDE_SECURESTORAGE_CONFIG_DIR` checked first); the plaintext credential path (`path.join(<storage dir>, ".credentials.json")`); the global-config path (`CLAUDE_CONFIG_DIR || home`); the extension's lock directory (host `process.env.CLAUDE_CONFIG_DIR` or `~/.claude`, plus `ide`, modes 0700/0600) and its environment collection (only `CLAUDE_CODE_SSE_PORT`); the CLI lock scan list in both versions; the extension adopting `configDirectory` from `auth status`; the 2.1.221 `auth status`, `auth login` and `auth logout` routines (messages, exit codes, token revocation).

| Claim | Verdict | Evidence note |
| --- | --- | --- |
| C1 | confirmed | claude-directory intro and troubleshoot-install put `.claude.json` under `CLAUDE_CONFIG_DIR`; shipped code omits the Keychain suffix only when the variable is unset or empty; #92252 (macOS, 2.1.261, `loggedIn:false`) and #87447 repros B/C (Windows, 2.1.233, null identity) read; V02 placement on both versions. Linux stays INFERRED. |
| C2 | partially-correct | Hash recipe, NFC, no `~` expansion, cwd-relative values and kept trailing slash confirmed (both bundles, #84275 comment, #79223, V03). But file paths, including the plaintext `.credentials.json`, go through `path.join`, so a trailing-slash or `..` spelling is the same file on Linux/Windows; only the macOS Keychain slot differs. Summary item 3 and 2.4 corrected. |
| C3 | confirmed | env-vars `CLAUDE_CONFIG_DIR` row; claude-directory intro, application data and scratchpad sections; vs-code lock path; authentication (keyless Console sign-in stored outside the folder, profiles in `~/.config/anthropic`); WIF reference (`$ANTHROPIC_CONFIG_DIR`, `~/.config/anthropic`, `%APPDATA%\Anthropic`); setup (native installer). |
| C4 | confirmed | cli-reference `auth status` row; V04, V05 and V12 reproduce every row with fake values and no network on 2.1.221 and 2.1.334; the `apiKeyHelper` was never executed. |
| C5 | confirmed | V06 reproduces E15 on both versions; V08 reproduces the redirect and the split files. Added: V07 shows `auth status` withholds the repository key even with a trust entry, so it can under-report what a trusted or `-p` session uses. |
| C6 | confirmed | Changelog 2.1.41, 2.1.268 and 2.1.318 entries; cli-reference row; `--help` text on non-TTY stdout; E02/E03 transcripts re-inspected (user message `auth --help`, `<synthetic>` reply, `authentication_failed`). Not re-run, because the rules forbid prompts. The older-CLI case is relabelled INFERRED. |
| C7 | confirmed | V10 (parents, 0600 `.claude.json`, backup, 2.1.221 lock dir, read-only case); claude-directory file table (created by `auth status`, not by `--version`/`--help`); changelog 2.1.301, 2.1.317 and 2.1.325 token-refresh entries. |
| C8 | confirmed | V11 help on both versions; authentication and troubleshoot-install (paste prompt, code read from stdin); env-vars `CLAUDE_CODE_OAUTH_REFRESH_TOKEN` row; 2.1.221 code (`Login successful.` on stdout and exit 0, `Login failed: ...` on stderr and exit 1, `code#state` check); changelog 2.1.126 and 2.1.332. |
| C9 | confirmed | authentication "Authentication precedence": items 1-7 and the gateway paragraph match; the profile table confirms the `oidc_federation`/`user_oauth` placement and the stored Console key rule. |
| C10 | partially-correct | `machine` scope, absolute-path rule and live refresh confirmed (package.json, contribution-points scope table, vs-code `environmentVariables` row, changelog 2.1.268-2.1.284, watcher in the bundle). "Applies to all windows" is wrong: `machine` settings live in each VS Code profile's user settings (VS Code `ConfigurationScope` source comments, Profiles docs). Summary item 7, 8.2, implication 12 and open question 10 corrected. |
| C11 | confirmed | vs-code "Transport and authentication"; bundle: lock directory from the host `process.env.CLAUDE_CONFIG_DIR` (no write to that variable found), random port 10000-65535; CLI 2.1.221 and 2.1.334 scan `<D>/ide` plus `~/.claude/ide` when the variable is set and prefer the `CLAUDE_CODE_SSE_PORT` lock; changelog 2.1.136; #4739, #34800, #56370, #57443 read. |
| C12 | partially-correct | Transcript location, internal version-dependent format and shared CLI/extension history confirmed (sessions, vs-code). But the session list follows the `configDirectory` reported by `auth status` (bundle; #99816), and `projectsDirectory` is used for a resume pre-check. Sections 4.5 and 8.4 corrected. |
| C13 | confirmed | troubleshoot-install step 4 (`/logout` removes all stored credentials, MCP logins and plugin sensitive values); changelog 2.1.323 (`claude auth logout` too); 2.1.221 code (refresh-token revocation, then deletion of the folder's secure-storage entry). Added: a keyless Console sign-in lives in the shared profile directory, so logout reaches outside `<D>`. |
| C14 | confirmed | setup and troubleshoot-install (native paths, legacy `~/.claude/local`, Homebrew casks, WinGet ID, apt/dnf/apk, `claude.ps1`/`claude.cmd`, WindowsApps shadowing); npm `package.json` `bin` = `bin/claude.exe`, hard-linked to the platform package (same inode, link count 2); vs-code (bundled CLI not on PATH); V01 version strings; Node.js child_process docs on `.cmd`. |

Other corrections made while skimming the rest of the document: 2.2 `.oauth_refresh.lock` evidence (changelog 2.1.325); 2.5 shell-environment resolution timeout; 3.2 extra docs citations and V02; 4.1 2.1.334 help wording; 4.5 docs citation for `.claude.json` creation and file modes; 5.2 keyless Console sign-in caveat; 5.3 `TerminalExitStatus.reason`; 5.5 logout routine details; 6.3 `CLAUDECODE` not injected by the 2.1.334 bundle and new `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` row; 8.2 the official extension writes `NoDefaultCurrentDirectoryInExePath` into the shared host environment; 8.3 when the extension's terminals do not receive the setting's `CLAUDE_CONFIG_DIR`; 8.5 environment collection contents; 9 WinGet auto-update opt-in; design implications 5, 10, 11, 12 and 16; open questions 10, 16 and 17.
