# Multi-window account isolation for Claude Code in VS Code

| | |
| --- | --- |
| Project | Agent Workspace Manager (`intshar.agent-workspace-manager`) |
| Phase | 00 – Discovery & Technical Validation |
| Research area | Window A uses Claude account A while window B uses account B, at the same time, for (1) integrated terminals and (2) the official Claude Code GUI panel |
| Date | 2026-12-02 |
| Tested on | macOS 26.5 arm64 · VS Code 1.148.0 (commit `661626d0e72f97806550790a98fb87116c9db825`, built 2026-11-24) · official extension `anthropic.claude-code` 2.1.334 (bundled CLI 2.1.334) · Claude Code CLI on PATH 2.1.221 · Cursor 3.7.12 (VS Code base 1.105.1) installed, not tested |
| Status | Research complete; items marked **needs manual validation** require a hands-on test with two windows and real accounts. Adversarially verified on 2026-12-02; corrections are marked "Verifier correction" and summarised in the Verification log at the end |

---

## 0. Summary

1. **Every VS Code window has its own local extension host process, but terminals do not run inside it.** One shared pty host starts the shells for all windows, using an environment that each window works out for its own terminals. Terminals and the GUI panel therefore need **different** isolation mechanisms. (F-A1, F-A4)
2. **Terminals: solved with documented, stable API.** `ExtensionContext.environmentVariableCollection` is scoped to the window's workspace and saved in workspace storage. VS Code applies the saved collection before any extension activates. It reaches every terminal in that window, including terminals created by the official extension, unless a terminal is created with `strictEnv`. VS Code applies it last, so it wins over `terminal.integrated.env.*` and over `createTerminal({env})`. With `applyAtShellIntegration` it is also applied again after the user's shell rc file. It writes no settings file and can be undone. (F-D1…F-D8)
3. **GUI panel: only separate settings sources give deterministic per-window isolation.** Each time the official extension starts a CLI process, it builds the environment from a copy of its extension host's `process.env` and lays `claudeCode.environmentVariables` on top. That setting has `machine` scope, and an absolute `CLAUDE_CONFIG_DIR` in it wins. Machine-scoped settings belong to a profile in local windows. So **one VS Code profile per account** (or one separate `--user-data-dir` instance per account) is the only documented mechanism that gives two windows open at the same time two different GUI accounts and survives a restart. (F-B4, §6.1, §7)
4. **The "window environment" idea is not reliable.** In that idea our extension sets `process.env.CLAUDE_CONFIG_DIR` in `activate()`. Since VS Code 1.77, activation events that the workbench requests while restoring a window (for example `onWebviewPanel:claudeVSCodePanel` for a restored Claude tab) run **before** `*` extensions activate. On this machine the official extension was activated by restoring its panel in 42 of 44 recent extension-host starts (20 window loads and 22 extension-host restarts). In all 42 it activated before the first `*` extension. On top of the race:
   - `process.env` is shared by every extension in the window (VS Code #325459).
   - The official extension works out some state once at activation (the IDE lock-file folder and the login-file watchers), so a late change leaves it half on the old account and half on the new one. (§6.2–§6.6)
5. **`claudeCode.claudeProcessWrapper` is not a per-window switch.** It is machine-scoped. Setting it changes several documented behaviours of the official extension. The extension's own reads inside its process (history list, login watcher, IDE lock file) would not follow a wrapper that picks the account by working folder on its own. (§6.7)
6. **Opening a window through the `code` CLI works for that window but does not last.** If `CLAUDE_CONFIG_DIR` is in the CLI's environment, that window's extension host and terminals get it, and it survives *Reload Window* (VS Code source; #108571). It is **lost when VS Code restarts and restores the window**, and the VS Code docs describe the behaviour differently. Experimental only. (F-A3, §7.3)
7. **There is no stable API to read, create or switch profiles** (#211890 closed as out-of-scope on 2025-12-15). We *can*:
   - open a folder in a named profile with `vscode.openFolder(uri, {forceNewWindow, forceProfile})` (available since 1.75; it creates an empty profile if the name is unknown);
   - recognise an "account profile" by a marker setting we write into it. (F-C1…F-C10)

**Recommendation (ranked; details in §9):**

- R1 (MVP): terminals bound per window with `environmentVariableCollection`, plus our own account-labelled terminals.
- R2 (MVP, opt-in): GUI isolation through one VS Code profile per account, with `claudeCode.environmentVariables` written into that profile.
- R3: an explicit single GUI account for the whole profile, with warnings.
- R4: separate `--user-data-dir` instances for power users.
- R5: experimental launch of a window through the CLI with the variable set.
- **Not recommended:** changing `process.env` in our extension host, a per-folder `claudeProcessWrapper`, or `terminal.integrated.env.*` in workspace settings.

---

## 1. Method, labels and safety

**Labels.**

- **VERIFIED**: official documentation, VS Code source at the installed commit, or a local experiment (the exact command is given).
- **REPORTED**: GitHub issues, pull requests or changelogs.
- **INFERRED**: reasoning from the above, including static reading of minified bundles whose behaviour was not exercised at runtime.

Each finding also carries a confidence level (High, Medium or Low).

**Sources.**

- VS Code source at the installed commit, cited as `vscode@661626d:<path>` (identifier). Base URL: `https://github.com/microsoft/vscode/blob/661626d0e72f97806550790a98fb87116c9db825/`.
- VS Code documentation (microsoft/vscode-docs `main`, fetched 2026-12-02).
- Claude Code documentation (`code.claude.com`, fetched 2026-12-02).
- GitHub issues (read-only).
- Static inspection of the official extension bundle `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/extension.js` and of the two local CLI binaries. For those, **only identifiers and behaviour are described; no code is reproduced.**

The full index is in §12.

**Safety.**

- No real Claude config folder, credential file or Keychain item was read.
- The `claude` binary was run only with `--version`, and with `auth status --json` against a fresh scratch `CLAUDE_CONFIG_DIR` in a clean environment (`env -i`, with `HOME` also pointing to scratch).
- No VS Code GUI was launched. No setting or extension was changed.
- One experiment read VS Code's own extension-host logs. Only activation lines were extracted, and they were reduced to extension ids, events and relative timings.
- `<scratch>` below stands for this task's scratch folder.

---

## 2. (a) Process model

| ID | Finding | Label / confidence | Source |
| --- | --- | --- | --- |
| F-A1 | **One local Node.js extension host per window.** VS Code starts each window's local extension host as an Electron utility process tied to that window's lifecycle (`windowLifecycleBound: true`). On this machine, 4 open windows (4 distinct `--vscode-window-config` ids) matched 4 `Code Helper (Plugin)` processes, all children of the main `Code` process. Each was the parent of its own language servers (eslint, json, …). A window can also have a web-worker extension host, and remote windows have a remote extension host on the remote machine. | VERIFIED · High | `vscode@661626d:src/vs/platform/extensions/electron-main/extensionHostStarter.ts` (`WindowUtilityProcess`, `start()`); `…/services/extensions/electron-browser/localProcessExtensionHost.ts`; LE-1; [VS Code docs: Extension Host](https://code.visualstudio.com/api/advanced-topics/extension-host) |
| F-A2 | **Where the extension host's `process.env` comes from.** It is the window's "shell environment", built from three layers:<br>1. the renderer's process env (inherited from the main process, with the window's `userEnv` applied in the preload);<br>2. the login-shell environment that the main process resolves on macOS/Linux — **skipped when the window was launched from the CLI** (`VSCODE_CLI=1`), and **resolved once per main process and cached**;<br>3. the window's `userEnv`.<br>VS Code then adds `VSCODE_ESM_ENTRYPOINT` and `VSCODE_HANDLES_UNCAUGHT_ERRORS`, and removes `DEBUG`, `NODE_OPTIONS`, `VSCODE_NODE_OPTIONS`, `LD_PRELOAD` and `DYLD_INSERT_LIBRARIES`. **Consequence:** a `CLAUDE_CONFIG_DIR` exported in the login shell's rc file reaches the extension host of *every* window launched from the Dock, and so reaches the official extension's CLI processes in every window. | VERIFIED · High | `localProcessExtensionHost.ts` (`_start()` → `IShellEnvironmentService.getShellEnv()`); `vscode@661626d:src/vs/base/parts/sandbox/electron-browser/preload.ts` (`resolveShellEnv`); `src/vs/code/electron-main/app.ts` (`vscode:fetchShellEnv`); `src/vs/platform/shell/node/shellEnv.ts` (`getResolvedShellEnv`); `src/vs/base/common/processes.ts` (`removeDangerousEnvVariables`) |
| F-A3 | **Windows opened by the `code` CLI carry the CLI's environment as a per-window layer** (`userEnv`).<br>- `src/cli.ts` sets `VSCODE_CLI=1`, and `src/vs/code/node/cli.ts` starts Code with the full CLI `process.env`.<br>- The running instance keeps that env only for CLI launches or `--preserve-env` (`launchMainService.startOpenWindow`).<br>- Window configuration = `{...initialUserEnv, ...userEnv}`.<br>- `windowImpl.updateConfiguration` **keeps the CLI env across reloads and workspace changes** (#108571).<br>- The saved window state (`IWindowState`) has **no env**, so windows restored after a VS Code restart lose it.<br>- A VS Code maintainer confirmed in #108571: "Opening a second window from an (external) terminal passes the environment variables from that terminal to the second window".<br>- **Contradiction:** the VS Code CLI docs ("Isolating VS Code instances") say a second instance inherits the env of the instance that is already running. → **needs manual validation (MV-3).** | VERIFIED (source) + REPORTED · Medium-High | `vscode@661626d:src/cli.ts`; `src/vs/code/node/cli.ts`; `src/vs/platform/launch/electron-main/launchMainService.ts`; `src/vs/platform/windows/electron-main/windowsMainService.ts` (`userEnv: {...this.initialUserEnv, ...options.userEnv}`); `windowImpl.ts` (`updateConfiguration`); `windowsStateHandler.ts` (`IWindowState`); microsoft/vscode#108571; [VS Code docs: command line](https://code.visualstudio.com/docs/configure/command-line#_isolating-vs-code-instances) |
| F-A4 | **Terminals are started by one pty host shared by all windows.** Each window's renderer computes the environment for its own terminals. Locally, one utility process (a direct child of `Code`) was the parent of all 15 `zsh` shells across the 4 windows (verifier re-run later the same day: 3 windows, 14 shells, same structure). The terminal base env comes from the window's shell environment (same layers as F-A2) when `terminal.integrated.inheritEnv` is on, which is the default (application scope). Verifier correction: when that setting is off, the base env is the shared pty host's own environment (a copy of the main process env), so a per-window CLI env (F-A3) does not reach terminals. In neither case does it come from the extension host's live `process.env`. So changing `process.env` inside an extension never reaches terminals. | VERIFIED · High | LE-1; `vscode@661626d:src/vs/workbench/contrib/terminal/browser/terminalProcessManager.ts` (`_resolveEnvironment`); `…/contrib/terminal/electron-browser/localTerminalBackend.ts` (`getShellEnvironment`, `getEnvironment`); `…/contrib/terminal/browser/terminalProfileResolverService.ts` (`useShellEnvironment` from `InheritEnv`); `src/vs/platform/terminal/common/terminalPlatformConfiguration.ts` (`terminal.integrated.inheritEnv`, default `true`); `src/vs/platform/terminal/electron-main/electronPtyHostStarter.ts` (`_createPtyHostConfiguration`) |
| F-A5 | **No marketplace-extension code runs in processes shared between windows.** Extension hosts are per window. The shared processes (main, shared process, pty host, file watcher) host core services. LE-1 also showed a `copilot-runtime` child under a shared utility process; that is a VS Code / Copilot core feature, not third-party extension code. | INFERRED · Medium-High | F-A1; LE-1 |
| F-A6 | **The official GUI panel's CLI processes are children of the window's extension host and inherit its env.** This session's own `claude` process (the bundled 2.1.334) has parent `Code Helper (Plugin)`, whose parent is `Code`. Its environment contains:<br>- `VSCODE_ESM_ENTRYPOINT=vs/workbench/api/node/extensionHostProcess` (set by VS Code only for extension hosts);<br>- `CLAUDE_CODE_ENTRYPOINT=claude-vscode` and `CLAUDE_CODE_ENABLE_TASKS=0`.<br>It contains no `ELECTRON_RUN_AS_NODE` and no `VSCODE_CWD`. This matches "copy of the extension host's `process.env`, minus two variables, plus the extension's own layer". | VERIFIED · High | LE-2 |

---

## 3. (b) Settings scopes

| Scope | Where it can be set | Honoured from workspace or folder settings? | Per VS Code profile? | Remote window |
| --- | --- | --- | --- | --- |
| `application` (and `application-machine`) | User settings only (`application-machine`: default-profile user settings or remote user settings) | No | **No.** Read from the *default* profile's `settings.json` for all profiles | `application`: inherits local value. `application-machine`: can also come from remote user settings (`REMOTE_MACHINE_SCOPES`) |
| `machine` | User settings, or remote settings | **No** (ignored) | **Yes.** Read from the current profile's `settings.json` | Only remote settings; local value **not** inherited |
| `machine-overridable` | User, workspace, folder | Yes | Yes | Not inherited |
| `window` (default) | User, workspace, remote | Workspace yes, folder no | Yes | Inherited |
| `resource` / `language-overridable` | All levels | Yes | Yes | Inherited |

| ID | Finding | Label / confidence | Source |
| --- | --- | --- | --- |
| F-B1 | Scope definitions and the behaviour table above. If no scope is declared, the default is `window`. | VERIFIED · High | [contribution points → configuration → scope](https://code.visualstudio.com/api/references/contribution-points#contributes.configuration); `vscode@661626d:src/vs/platform/configuration/common/configurationRegistry.ts` (default `ConfigurationScope.WINDOW`) |
| F-B2 | **Machine-scoped settings in `.vscode/settings.json` or `.code-workspace` are ignored.**<br>- `WORKSPACE_SCOPES` = window, resource, language-overridable, machine-overridable.<br>- `FOLDER_SCOPES` = resource, language-overridable, machine-overridable.<br>- Writing a machine setting with `ConfigurationTarget.Workspace` throws *"Unable to write {key} to Workspace Settings. This setting can be written only into User settings."*<br>- Writing to a folder fails for scopes outside `FOLDER_SCOPES`.<br>So a repository cannot redirect `claudeCode.environmentVariables` (machine scope). | VERIFIED · High | `vscode@661626d:src/vs/workbench/services/configuration/common/configuration.ts` (`WORKSPACE_SCOPES`, `FOLDER_SCOPES`); `…/common/configurationEditing.ts` (`ERROR_INVALID_WORKSPACE_CONFIGURATION_MACHINE`) |
| F-B3 | **`ConfigurationTarget.Global` writes to the active profile's `settings.json`.** It maps to `USER` / `USER_LOCAL`. There are two exceptions, which go to the **default** profile's `settings.json` instead:<br>- the key is `application` or `application-machine` scoped;<br>- the key is listed in `workbench.settings.applyToAllProfiles`. | VERIFIED · High | `extHostConfiguration.ts` (`parseConfigurationTarget`); `mainThreadConfiguration.ts`; `configurationEditing.ts` (`getConfigurationFileResource`); `configurationService.ts` (`isSettingAppliedForAllProfiles`) |
| F-B4 | **Application-scoped settings are shared by all profiles; machine scope is per profile.**<br>- `ApplicationConfiguration` reads the default profile's settings with `APPLICATION_SCOPES`.<br>- Non-default profiles read `PROFILE_SCOPES` (machine, window, resource, language-overridable, machine-overridable) from their own file.<br>- **Exception:** a profile created with "use Default Profile" for Settings (`useDefaultFlags.settings`) shares the default `settings.json`, so per-account isolation through settings breaks.<br>- The docs confirm per-profile user settings at `…/User/profiles/<profile ID>/settings.json`. | VERIFIED · High | `vscode@661626d:src/vs/workbench/services/configuration/browser/configuration.ts` (`ApplicationConfiguration`); `configuration.ts` (`APPLICATION_SCOPES`, `PROFILE_SCOPES`); `src/vs/platform/userDataProfile/common/userDataProfile.ts` (`useDefaultFlags`); [VS Code docs: Profile settings](https://code.visualstudio.com/docs/configure/settings#_profile-settings) |
| F-B5 | **In a remote window, local user or profile settings cannot provide machine-scoped values.** The scopes allowed are `LOCAL_MACHINE_SCOPES` and `LOCAL_MACHINE_PROFILE_SCOPES`, so machine settings come only from the remote machine's settings. Per-profile isolation of `claudeCode.environmentVariables` therefore works **only in local windows**. Added by the verifier: in a remote window, a `ConfigurationTarget.Global` write of a `machine`, `machine-overridable` or `application-machine` key goes to the **remote** settings file, so R2 must never write from a remote window. | VERIFIED · High | `configurationService.ts` (`getLocalUserConfigurationScopes`, `toEditableConfigurationTarget` → `USER_REMOTE`); scope table in F-B1 |
| F-B6 | `machine` and `machine-overridable` settings are excluded from Settings Sync. | VERIFIED · High | contribution-points doc (see F-B1) |
| F-B7 | Scopes of the official extension's settings (from its `package.json`):<br>- `claudeCode.environmentVariables`: **machine**;<br>- `claudeCode.claudeProcessWrapper`: **machine**;<br>- `claudeCode.useTerminal`: window;<br>- `claudeCode.disableLoginPrompt`: window;<br>- several UI settings: application. | VERIFIED · High | `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/package.json` |

---

## 4. (c) VS Code profiles

| ID | Finding | Label / confidence | Source |
| --- | --- | --- | --- |
| F-C1 | **No stable extension API to read the current profile, or to create, list or switch profiles.** `vscode.d.ts` 1.148 has no user-data-profile API. The only profile-related proposal is `profileContentHandlers` (export/import handlers), and proposed APIs cannot be used by Marketplace extensions. Feature requests were closed: #211890 "Provide API to access Profiles" (out-of-scope, 2025-12-15), #160466 (out-of-scope), #208195 "Add a Profile change event" (closed by the maintainer as won't fix: "We do not support any profile related APIs", although GitHub shows the state reason as completed), plus #226355, #203517 and #192852 (closed as not planned). | VERIFIED + REPORTED · High | `vscode@661626d:src/vscode-dts/vscode.d.ts`; `src/vscode-dts/vscode.proposed.profileContentHandlers.d.ts`; microsoft/vscode#211890, #160466, #208195 |
| F-C2 | **Built-in profile commands are Command Palette / QuickPick actions that take no arguments:**<br>- `workbench.profiles.actions.switchProfile`<br>- `.newWindowWithProfile`<br>- `.createProfile`<br>- `.createFromCurrentProfile`<br>- `.deleteProfile`<br>- `.manageProfiles`<br>- `.exportProfile`<br>- `.help`<br>- `.profileEntry.<profileId>` (switch to one profile; the id is internal)<br>- `workbench.action.openProfile.<profileName>` (opens a new **empty** window with that profile)<br>None of these is in the public commands reference, so treat them as internal. | VERIFIED · High (existence) / Medium (stability) | `vscode@661626d:src/vs/workbench/contrib/userDataProfile/browser/userDataProfile.ts`; [commands reference](https://code.visualstudio.com/api/references/commands) |
| F-C3 | **`vscode.openFolder(uri, {forceNewWindow, forceReuseWindow, noRecentEntry, forceLocalWindow, forceProfile, forceTempProfile, filesToOpen})`.**<br>- `forceProfile` / `forceTempProfile` were added by PR #170287 (fixes #156173 "Call vscode.openFolder command with profile…", milestone January 2023), so they are available from **VS Code 1.75**.<br>- The command's source metadata documents them; the published commands reference page still lists only the older options.<br>- `forceProfile` is matched **by profile name**. If no profile has that name, the main process **creates a new empty profile** (`createNamedProfile`) and associates it with the workspace.<br>- If the target folder is already open in a window, VS Code focuses that window and **does not change its profile** (no new window is created). | VERIFIED (source) · High; "already open" part VERIFIED in source (the existing-window branch of `doOpen` focuses that window and has no profile check) but not exercised at runtime (MV-5) · Medium-High | `vscode@661626d:src/vs/workbench/browser/actions/workspaceCommands.ts` (`vscode.openFolder`, `IOpenFolderAPICommandOptions`); `windowsMainService.ts` (`resolveProfileForBrowserWindow`, folder-reuse branch in `doOpen`); microsoft/vscode#156173, PR #170287 |
| F-C4 | **`code --profile <name> <folder>`**: "Opens the provided folder or workspace with the given profile and associates the profile with the workspace. If the profile does not exist, a new empty one is created." `--profile-temp` and `--preserve-env` exist but are hidden. | VERIFIED · High | LE-7 (`code --help`); `vscode@661626d:src/vs/platform/environment/node/argv.ts`; [docs: profiles → Command line](https://code.visualstudio.com/docs/configure/profiles#_command-line) |
| F-C5 | **How a workspace remembers its profile.**<br>- Every time a window opens, the main process associates its workspace (or empty-window id) with the profile it resolved. Order: forced profile (by name) → temporary profile → saved association → otherwise the "Use for New Windows" profile (`window.newWindowProfile`), else the profile of the last active window (unless that is the agents-window profile), else Default. (Verifier correction: the original text said the fallback is always Default.)<br>- **Consequence:** a folder with no saved association that is opened from an account-profile window is silently associated with that account's profile.<br>- Associations are stored with the profile list in `<userDataDir>/User/globalStorage/storage.json`, under the keys `userDataProfiles` and `profileAssociations` (`workspaces`, `emptyWindows`).<br>- Users can clear them with *Developer: Reset Workspace Profiles Associations*.<br>- This is an internal file. **We must never write it**; reading it is unsupported and fragile. | VERIFIED · High | `windowsMainService.ts` (`setProfileForWorkspace`, `resolveProfileForBrowserWindow`, `openInBrowserWindow` → `newWindowProfile` / last active window's profile); [docs: Open a new window with a profile](https://code.visualstudio.com/docs/configure/profiles#_open-a-new-window-with-a-profile); `src/vs/platform/userDataProfile/common/userDataProfile.ts` (`PROFILES_KEY`, `PROFILE_ASSOCIATIONS_KEY`); `src/vs/platform/userDataProfile/node/userDataProfile.ts`; `src/vs/platform/environment/common/environmentService.ts` (`stateResource`); [docs: Folder & workspace associations](https://code.visualstudio.com/docs/configure/profiles#_folder-workspace-associations) |
| F-C6 | **Switching the profile inside a local window restarts the extension host; it does not do a full window reload.** VS Code stops the extension hosts (another component can veto, which cancels the switch), updates the profile and starts new extension hosts. Remote windows need a reload. **All Claude GUI sessions of that window therefore restart**, because they are children of the extension host. | VERIFIED · High | `vscode@661626d:src/vs/workbench/services/userDataProfile/browser/userDataProfileManagement.ts` (`changeCurrentProfile`) |
| F-C7 | **Extensions are per profile.**<br>- Each profile has its own `extensions.json`, unless it was created with "use Default" for extensions.<br>- The list of disabled extensions is stored per profile (`StorageScope.PROFILE`); extensions can also be disabled per workspace.<br>- **"Apply Extension to all Profiles"** makes an extension available in every profile.<br>- An empty profile created through `forceProfile` / `--profile` contains only application-scoped extensions. The official extension and ours must be "applied to all profiles" or installed into each account profile. | VERIFIED · High | `userDataProfile.ts` (`extensionsResource`); `src/vs/platform/extensionManagement/common/extensionEnablementService.ts`; [docs: Apply an extension to all profiles](https://code.visualstudio.com/docs/configure/profiles#_apply-an-extension-to-all-profiles) |
| F-C8 | **Storage scope of extension state:**<br>- `globalState` is per profile (`StorageScope.PROFILE`), unless the profile shares the default's global state;<br>- `workspaceState` is per workspace;<br>- `secrets` are **application-wide**, shared by all profiles (`StorageScope.APPLICATION`, or `APPLICATION_SHARED`);<br>- `globalStorageUri` is **always the default profile's** `User/globalStorage/<extension-id>` folder, whatever the active profile. | VERIFIED · High | `vscode@661626d:src/vs/platform/extensionManagement/common/extensionStorage.ts`; `src/vs/platform/secrets/common/secrets.ts`; `localProcessExtensionHost.ts` (`globalStorageHome: …defaultProfile.globalStorageHome`); microsoft/vscode#160466 |
| F-C9 | **Profiles cannot inherit settings from another profile.** "Copy from" makes a one-time copy (#188612). So each account profile holds its own copy of the user's settings. | VERIFIED · High | [docs: Can I inherit settings…](https://code.visualstudio.com/docs/configure/profiles#_can-i-inherit-settings-from-another-profile) |
| F-C10 | VS Code 1.148 has a special "sessions/agents window" with its own built-in profile (`isSessionsWindow`, `isAgentsWindowProfile`). We have not yet checked how this window interacts with our extension and the official one. | VERIFIED (exists) / relevance unknown · Medium | `windowsMainService.ts` (`openInBrowserWindow`) |

---

## 5. (d) `ExtensionContext.environmentVariableCollection`

| ID | Finding | Label / confidence | Source |
| --- | --- | --- | --- |
| F-D1 | **Scoped to the extension and the window's workspace, and saved per workspace.** The API doc calls it "the extension's global environment variable collection **for this workspace**".<br>- Persistence: when `persistent` is true (the default), the collection is "cached for the workspace and applied to the terminal across window reloads … active immediately".<br>- Implementation: stored in **`StorageScope.WORKSPACE`** and loaded when the window starts, *before* extensions activate.<br>- Invalidation: dropped when the owning extension is no longer registered (uninstalled or disabled) or when it is cleared.<br>- Each window (different workspace) holds its own copy. | VERIFIED · High | `vscode.d.ts` (`ExtensionContext.environmentVariableCollection`, `EnvironmentVariableCollection.persistent`); `vscode@661626d:src/vs/workbench/contrib/terminal/common/environmentVariableService.ts` (constructor, `_invalidateExtensionCollections`) |
| F-D2 | **`getScoped({workspaceFolder})`** returns a separate collection that is applied "in addition to (and after)" the global one.<br>- Matching is by **workspace-folder index**.<br>- A terminal's folder is the folder that contains its `cwd`; if none does, VS Code falls back to the last active workspace root.<br>- If folders are reordered, scoped mutators can apply to the wrong folder until the extension re-applies them.<br>- `getScoped` and the mutator options are stable API since 1.82. | VERIFIED · High | `vscode.d.ts` (`GlobalEnvironmentVariableCollection.getScoped`); `vscode@661626d:src/vs/platform/terminal/common/environmentVariableCollection.ts` (`filterScope`); `…/contrib/terminal/common/terminalEnvironment.ts` (`getWorkspaceForTerminal`); vscode.d.ts at tags 1.81.0 / 1.82.0 (LE-9) |
| F-D3 | **Reaches every terminal of the window, including terminals created by other extensions, except `strictEnv` terminals** (`shouldUseEnvironmentVariableCollection = !strictEnv`).<br>Merge order:<br>1. base env;<br>2. `terminal.integrated.env.<os>`;<br>3. `createTerminal({env})`;<br>4. **extension collections, applied last**.<br>When two extensions both *replace* the same variable, the first one in the internal collection order wins and later mutators for that variable are ignored. | VERIFIED · High (order) / Medium (which extension comes first in practice) | `src/vs/platform/terminal/common/terminalEnvironment.ts`; `terminalProcessManager.ts` (`_resolveEnvironment`); `…/contrib/terminal/common/terminalEnvironment.ts` (`createTerminalEnvironment`); `environmentVariableCollection.ts` (`MergedEnvironmentVariableCollection`) |
| F-D4 | **Terminals that are already open.**<br>- A change marks them stale: *"The following extensions want to relaunch the terminal to contribute to its environment"*, with a **Relaunch Terminal** action.<br>- VS Code relaunches a terminal automatically only if all of these hold: `terminal.integrated.environmentChangesRelaunch` is on (default true); no input has been typed yet; it is not a feature terminal, not a custom pty, **not extension-owned** (every `createTerminal` terminal is extension-owned), and not reconnected or revived.<br>- *Reload Window* reconnects to the running shell process.<br>- After a VS Code restart, a revived terminal is relaunched "using its original environment".<br>**→ We never restart a running `claude` in a terminal; the user decides.** | VERIFIED · High | `vscode@661626d:src/vs/workbench/contrib/terminal/browser/terminalInstance.ts` (`_refreshEnvironmentVariableInfoWidgetState`); `…/browser/environmentVariableInfo.ts`; `src/vs/workbench/api/common/extHostTerminalService.ts` (`isExtensionOwnedTerminal: true`); [docs: terminal advanced → persistent sessions, extension environment contributions](https://code.visualstudio.com/docs/terminal/advanced) |
| F-D5 | **The user's shell rc file can override the value set at process creation.** With `applyAtShellIntegration: true`, VS Code also sends the value as `VSCODE_ENV_REPLACE` / `_PREPEND` / `_APPEND`, and the shell integration script applies it **after** sourcing the user's `.zshrc` (zsh) or `.bashrc` / `.bash_profile` (bash); fish and pwsh were not checked. The default for mutators is `{applyAtProcessCreation: true}` only. The shell-integration path works only when shell integration is active. Caveat added by the verifier: for zsh **login** shells (the macOS default), VS Code's injected login script sources the user's `.zlogin` *after* the rc stage, so a `CLAUDE_CONFIG_DIR` exported in `~/.zlogin` still overrides the collection. In bash login shells, `.bash_profile` / `.bash_login` / `.profile` are sourced before the collection is applied. | VERIFIED · High | `environmentVariableCollection.ts` (`applyToProcessEnvironment`); `vscode@661626d:src/vs/workbench/contrib/terminal/common/scripts/shellIntegration-rc.zsh`, `shellIntegration-login.zsh`, `shellIntegration-bash.sh`; `vscode.d.ts` (`EnvironmentVariableMutatorOptions`) |
| F-D6 | **The official extension already uses its own collection for terminal-to-window affinity.** It publishes `CLAUDE_CODE_SSE_PORT` (the port of its local IDE MCP server) to all terminals of its window, and reuses the saved port when it is still valid. | INFERRED (static) · High | bundle anchors: `environmentVariableCollection`, `CLAUDE_CODE_SSE_PORT` |
| F-D7 | **`terminal.integrated.env.osx` / `.linux` / `.windows`** has window scope (the default) and is `restricted`, so it applies only in trusted workspaces. A per-workspace value lives in the repository's `.vscode/settings.json` (it can be committed). An extension's environment collection overrides it. | VERIFIED · High | `vscode@661626d:src/vs/workbench/contrib/terminal/common/terminalConfiguration.ts` (`TerminalSettingId.EnvMacOs`) |
| F-D8 | **A terminal's real environment cannot be read through stable API.** `TerminalShellIntegration.env` exists only as the proposed `terminalShellEnv` API. | VERIFIED · High | `src/vscode-dts/vscode.proposed.terminalShellEnv.d.ts` |

---

## 6. (e) The official Claude Code extension and the "window environment" idea

Everything in this section that comes from the bundle is static reading of minified code (INFERRED unless a doc confirms it). Search anchors are given so the reading can be repeated on later versions. No code is reproduced.

### 6.1 How the GUI's CLI environment is built

- **Built at every process start, not cached.** Each start copies the extension host's `process.env`, removes `ELECTRON_RUN_AS_NODE` and `VSCODE_CWD`, adds the extension's flags (`CLAUDE_CODE_ENTRYPOINT=claude-vscode` and others), and lays the `claudeCode.environmentVariables` entries on top. A `CLAUDE_CONFIG_DIR` entry is applied **only when it is an absolute path**, and then it **overrides** the inherited value. `CLAUDECODE` and similar variables are removed.
  - Setting values are read through a cache that is cleared on *any* configuration change.
  - Added by the verifier: `environmentVariables` and `claudeProcessWrapper` are read only from the user/profile layer (`inspect().globalValue`, else the default). This is the same mechanism the docs describe for `initialPermissionMode`, which ignores workspace values. For machine-scoped keys this changes nothing, but our values must live in the user/profile `settings.json`. INFERRED (static) · Medium-High.
  - The docs confirm the absolute-path rule: *"A `CLAUDE_CONFIG_DIR` entry applies only when its value is an absolute path; the extension doesn't expand `~` and ignores a relative value."*
  - LE-2 confirms the inheritance from the extension host's env. That the copy is made at every start comes from static reading. LE-5 shows the underlying Node.js behaviour.
  - Label: INFERRED + VERIFIED (doc), High.
  - Source: bundle anchors `environmentVariables`, `ELECTRON_RUN_AS_NODE`, `CLAUDE_CODE_ENTRYPOINT`; [Claude docs: extension settings](https://code.claude.com/docs/en/vs-code).
- **Sign-in state.**
  - The extension runs `<binary> auth status --json` with the same environment, in the session folder.
  - It reads `apiProvider`, `orgId`/`orgName`, `projectsDirectory` and `configDirectory` from the answer.
  - When no wrapper is configured, it uses `configDirectory` to **follow the CLI's config home for its own reads**, such as the history list. LE-4 shows that CLI 2.1.334 returns `configDirectory` and `projectsDirectory`; CLI 2.1.221 did not.
  - Label: INFERRED (static) + VERIFIED (LE-4), Medium-High.
  - Source: bundle anchors `auth`, `status`, `--json`, `configDirectory`, `projectsDirectory`, `viaProcessWrapper`.
- **What makes it refresh.** It watches `claudeCode.environmentVariables` and `claudeCode.claudeProcessWrapper`. When `CLAUDE_CONFIG_DIR` changes in the setting, a wrapper is set or cleared, `CLAUDE_CONFIG_DIR` changes in Claude's settings `env` map, or a sign-in/sign-out is detected on disk, it writes a log entry and refreshes the state of every panel.
  - There is **no trigger for a change to `process.env`**; VS Code has no such event.
  - Whether CLI processes that are already running are restarted is unclear. The code asks sessions to restart when idle only after an account is replaced on disk → **needs manual validation (MV-4)**.
  - Label: INFERRED, Medium.
  - Source: bundle anchors `refreshEveryHost`, `configDirSettings`, `claudeCode.environmentVariables`, `claudeCode.claudeProcessWrapper`.

### 6.2 What the extension computes once at activation

- **IDE MCP server lock file.** The folder is `process.env.CLAUDE_CONFIG_DIR` (or `~/.claude`) plus `/ide`, computed when the server starts and when workspace folders change. It is **not** taken from the `claudeCode.environmentVariables` setting.
  - The Claude docs say: *"If `CLAUDE_CONFIG_DIR` is set, the lock file is written to `$CLAUDE_CONFIG_DIR/ide/` instead."* "Set" means the extension host's environment.
  - anthropics/claude-code#47825 reported that with the variable set only through the setting, the lock file still went to `~/.claude/ide`.
  - Label: VERIFIED (doc) + INFERRED (static) + REPORTED, High.
  - Source: bundle anchors `ide`, `.lock`, `authToken`, `workspaceFolders`; [Claude docs: IDE MCP server](https://code.claude.com/docs/en/vs-code); anthropics/claude-code#47825, #34800, #56370.
- **Watchers on the sign-in state file** (`.claude.json`). They are set up for the config folder in effect at activation, and re-evaluated only when the two settings above change.
  - Label: INFERRED, Medium.
  - Source: bundle anchor `watchGlobalClaudeFile`.
- **Consequence.** If `process.env.CLAUDE_CONFIG_DIR` changes after activation, *new* CLI processes follow the new value, but the lock file and the sign-in watchers stay on the old one. The extension ends up half on each account until the next activation.

### 6.3 Activation ordering

| ID | Finding | Label / confidence | Source |
| --- | --- | --- | --- |
| F-E1 | **Order inside the extension host at startup:**<br>1. VS Code opens the "ready" barrier.<br>2. It **waits for every activation the workbench requested during startup to finish, up to 1 s**.<br>3. It activates `*` and `workspaceContains:*` extensions.<br>4. When those finish (or after 10 s), it activates `onStartupFinished` extensions.<br>The step-2 wait was added in PR #176706 "Reorder eager extension activation" (merged 2023-03-16, milestone March 2023; issue #171135 "Explore delaying doing * activation extensions until initial activation events are finished") and ships from **1.77**: it is present at tag 1.77.0 and absent at 1.76.2. It is present in 1.94, 1.105.1 (Cursor's base) and 1.148; it is absent in 1.75–1.76. (Verifier correction: the original text said 1.78 and "absent in 1.75–1.77".) | VERIFIED · High | `vscode@661626d:src/vs/workbench/api/common/extHostExtensionService.ts` (`_startExtensionHost`, `_handleEagerExtensions`, `_activateAllStartupFinished`); PR microsoft/vscode#176706; LE-9 |
| F-E2 | **`onWebviewPanel:<viewType>` fires while a window is being restored.** The workbench requests it when it restores a webview editor of that type. Contributed views produce implicit `onView:<id>` events (since 1.74); the official extension contributes `claudeVSCodeSidebar`, `claudeVSCodeSidebarSecondary` and `claudeVSCodeSessionsList`. A restored Claude tab or a visible Claude view therefore activates the official extension **before any `*` extension**. LE-3 only observed the restored-tab (`onWebviewPanel`) case; the view case follows from the same mechanism but was not observed. | VERIFIED · High | `vscode@661626d:src/vs/workbench/api/browser/mainThreadWebviewPanels.ts` (reviver `canResolve`); [activation events docs](https://code.visualstudio.com/api/references/activation-events); official `package.json` |
| F-E3 | **Extensions activated by the same event start in parallel, with no ordering guarantee.** Module loading involves `await`s. The registry is sorted builtin → user → development, then **alphabetically by folder name**, so `anthropic.claude-code-…` sorts before `intshar.agent-workspace-manager-…`. Declaring the same activation events as the official extension does not let us run first. The only order the activator enforces is `extensionDependencies`, where a dependency activates first. Declaring a dependency on the official extension would make ours activate *after* it, and we cannot make it depend on ours. | VERIFIED · High | `extHostExtensionActivator.ts` (`activateByEvent`, `_activateExtensions`); `src/vs/workbench/services/extensions/common/extensionDescriptionRegistry.ts` (`extensionCmp`) |
| F-E4 | **Observed on this machine** (LE-3; 10 extension-host logs since 2026-11-25, 44 extension-host starts, one activation of the official extension per start):<br>- The official extension was activated **42×** by `onWebviewPanel:claudeVSCodePanel` and only **2×** by `onStartupFinished`.<br>- Of the 42 starts that restored a Claude tab, 20 were window loads (the `*` extensions logged `startup: true`). The other 22 were extension-host restarts inside an open window: the workbench replayed earlier activation events, so the `*` extensions logged `startup: false`.<br>- In **all 42**, the official extension activated **before** the first `*` extension (0.13–1.29 s earlier) and before the "Eager extensions activated" log line (0.25–5.9 s earlier).<br>- The installed competitor (activation `*`) appears in 12 starts:<br>&nbsp;&nbsp;- in the 11 starts with a restored tab, it activated *after* the official extension (typically 0.46–0.51 s later; 0.21 s in the one window load; once about 73 s later);<br>&nbsp;&nbsp;- in the 1 `onStartupFinished` start, it activated 0.50 s *before* the official extension.<br>- In the 2 starts without a restored tab, the official extension activated after the `*` extensions (0.52–0.83 s after the first `*` extension; 0.12–0.34 s after eager activation finished).<br>(Verifier correction: the original text said "all 4" restoring starts, with timings of 0.45–3.2 s and 0.23–0.52 s, and showed the competitor as a single example.) | VERIFIED (local) · High | LE-3 (re-run by the verifier) |
| F-E5 | **We can only tell whether the official extension has finished activating.** `vscode.extensions.getExtension('anthropic.claude-code')?.isActive` is true only *after* activation completes. There is no event for another extension's activation (`extensions.onDidChange` covers install, uninstall, enable and disable). We cannot tell whether it has already started CLI processes, and its exports are not documented API. | VERIFIED · High | `vscode.d.ts` (`Extension.isActive`, `extensions.onDidChange`); `extHostExtensionActivator.ts` (`isActivated`) |

### 6.4 Changing `process.env` in the extension host: documentation and risks

- **Documentation.** Nothing in the VS Code API docs covers changing `process.env` (the downloaded docs were searched). It is not an API contract. *VERIFIED (by absence) · Medium.*
- **Shared by the whole window.** Every extension in the window's extension host shares one `process.env`, and every child process an extension starts afterwards inherits it (LE-5). That includes git, language servers started later and MCP servers. Two issues show where this is heading:
  - microsoft/vscode#325459 (open, `feature-request`, `extension-host`): "Extensions can pollute process.env inherited by unrelated extensions and child processes". If VS Code isolates extensions from each other, this technique will silently stop working.
  - microsoft/vscode#320880 (closed and fixed, 2026-06): the Copilot SDK changing the shared `process.env` broke git for other extensions, and it was treated as a **bug**.
  - *REPORTED · High.*
- **Our risks** if we did it:
  1. We lose the activation race on restore (F-E1…F-E4).
  2. The official extension ends up half on each account (§6.2).
  3. Other extensions that run `claude` (for example `kuon.claude-account-profiles`, which also manages `CLAUDE_CONFIG_DIR`) would change account silently, and the result would depend on which extension wrote last.
  4. Terminals are not affected at all (F-A4).
  5. The change cannot be undone for child processes that have already started.

### 6.5 Verdict on the "window environment" mechanism

**Not reliable, and not recommended.** It works only when the official extension is activated by `onStartupFinished`. On this machine that happened in 2 of 44 activations; a restored Claude tab or visible Claude view makes it lose. Restarting the extension host does not help: activation requests recorded during startup are replayed first, as seen in LE-3, where a restarted host again activated the official extension before the `*` extension.

The useful part of this idea is **read-only**: our extension can read `process.env.CLAUDE_CONFIG_DIR` in its own extension host. That tells us which account the window *inherited* from the environment VS Code was launched with, so we can display it.

### 6.6 How the official extension invokes `claudeCode.claudeProcessWrapper`

- **Command line.** The command becomes `<wrapper> <path-to-bundled-claude> <CLI arguments…>`. The bundled binary path is the first argument when it exists. The docs say: *"Executable used to launch the Claude process. The bundled binary path is passed as an argument when present. Set this to a separately installed `claude` binary if the extension build doesn't include one for your platform."*
  - Subcommands such as `auth status --json` and `workspace-trust --json` go through the wrapper too.
  - Environment: the per-start environment from §6.1 (for `auth status`: `process.env` plus that environment).
  - Working folder: the session folder.
  - Label: VERIFIED (doc) + INFERRED (static), High.
  - Source: [Claude docs: extension settings](https://code.claude.com/docs/en/vs-code); bundle anchors `viaProcessWrapper`, `pathToClaudeCodeExecutable`, `executableArgs`.
- **Behaviour changes when a wrapper is set.**
  - Documented:
    - the extension skips the "session still open somewhere else" check;
    - it does not restore plan mode;
    - the history list includes `claude -p` / SDK sessions (from 2.1.304).
  - From static reading:
    - the default permission mode becomes `default`;
    - plugin-digest checks and an update/telemetry check are skipped;
    - **following the config home from `auth status` is disabled**. The extension clears its config-home override, so its own reads (history list, user settings) fall back to the extension host's `process.env.CLAUDE_CONFIG_DIR` or `~/.claude`. A `CLAUDE_CONFIG_DIR` in `claudeCode.environmentVariables` is still passed to the wrapper, but the history list does not follow it.
    - Verifier correction: the original text said that history reads use the `CLAUDE_CONFIG_DIR` the extension passed to the wrapper. Bundle anchors: `viaProcessWrapper`, `configDirectory`, `followMovedConfigHome`, `readSessionList`, `includeProgrammaticSessions`. INFERRED (static) · Medium.
  - Label: VERIFIED (doc) + INFERRED, High / Medium.
- **Could a wrapper choose the account from the working folder?** Technically yes: it can pick `CLAUDE_CONFIG_DIR` from its working folder and then exec its first argument. It is still a poor choice:
  1. The setting is machine-scoped, so it is one wrapper per profile for every window.
  2. It changes the behaviours listed above.
  3. The extension's own reads inside its process (history list, sign-in watcher, IDE lock file) **would not follow** the wrapper's private decision, so the UI and the sessions would disagree.
  4. We would have to ship an executable that the user points VS Code at, which adds a security surface.
  5. The docs present the setting for a different purpose.
  - Label: INFERRED, Medium-High.

### 6.7 Terminal mode and IDE lock-file discovery

- **Terminal mode (`claudeCode.useTerminal`).**
  - It creates a terminal **without** `strictEnv`, so our collection applies (F-D3) and wins over the official extension's `env` (F-D3 order).
  - It adds `CLAUDE_CONFIG_DIR` from its setting only on some launches (for example when resuming), and only when the extension host env has no different value.
  - It runs the **`claude` found on PATH**, not the bundled binary. The extension's own error text, paraphrased, says the bundled binary is used only by the panel.
  - Label: INFERRED (static), Medium.
  - Source: bundle anchors `useTerminal`, `createTerminal`, `CLAUDE_CODE_TERMINAL_TITLE`.
- **Collaborator tmux session.** The webview's "open terminal" action for this feature creates a terminal with `strictEnv: true` and a copy of the extension host env. Our collection does **not** apply there. This is a niche feature.
  - Label: INFERRED, Medium.
  - Source: bundle anchors `open_terminal`, `strictEnv`.
- **How the CLI finds the IDE lock file.** It looks in `<its config folder>/ide`, and **also `~/.claude/ide` when `CLAUDE_CONFIG_DIR` is set**. It prefers the lock whose port equals `CLAUDE_CODE_SSE_PORT`. Both local CLIs (2.1.221 and 2.1.334) have this fallback. The consequences:
  - The terminal's `claude` connects to the window's IDE server when the extension host has **no** `CLAUDE_CONFIG_DIR`, because the lock is then in `~/.claude/ide`.
  - It also connects when the extension host has the **same** value as the terminal.
  - It **fails** when the extension host inherited a *third* folder.
  - anthropics/claude-code#34800 (closed, not planned) and #4739, #12719 and #13933 describe the older behaviour, which used a hard-coded path.
  - Label: INFERRED (static on both binaries) + REPORTED, Medium-High.
  - Source: LE-6.

---

## 7. (f) Alternatives

### 7.1 One VS Code profile per account (with workspace↔profile association)

**What it is.** For each account, a profile such as "Claude · Work". Its own `settings.json` holds:

- `"claudeCode.environmentVariables": [{"name": "CLAUDE_CONFIG_DIR", "value": "<absolute path>"}]`;
- our marker setting.

Workspaces are associated with that profile.

- The official extension reads the setting when it starts each CLI process. Activation order does not matter.
- The setting is available from the moment the window opens, so a restored session that continues an interrupted step automatically (`claudeCode.continueAfterReload`, default on) runs on the correct account.
- VS Code saves the association and applies it on every open, including restarts.

**Costs.**

- No API (F-C1): the user creates or chooses the profile in VS Code's UI, or we open a folder with `forceProfile`, which creates an **empty** profile if the name is unknown.
- Both extensions must be available in the profile (F-C7).
- Settings are copied, not inherited (F-C9).
- Isolation breaks when the profile shares Default settings, or when `workbench.settings.applyToAllProfiles` lists `claudeCode.environmentVariables` (F-B3, F-B4).
- Changing a window's profile restarts its extension host (F-C6).
- It does not work in remote windows (F-B5).
- The official extension's history and sign-in reads follow the setting through `configDirectory` (§6.1). The IDE lock file stays in the inherited folder, normally `~/.claude/ide`, which the CLI also searches (§6.7). Both points **need manual validation (MV-1, MV-2)**.

### 7.2 Separate instances with `--user-data-dir`

The VS Code docs describe this exact use. Each instance "will maintain its own: environment variables, settings and preferences, installed extensions, UI state and layout". It is strong isolation for the GUI and the terminals (VERIFIED, [docs](https://code.visualstudio.com/docs/configure/command-line#_isolating-vs-code-instances)).

The costs are heavy:

- extensions must be installed again per data folder, unless `--extensions-dir` is shared;
- separate settings, recent list and Dock instance;
- launching needs a CLI command or shortcut.

This suits power users. We can generate the launch command, but we cannot manage what happens inside the second instance.

### 7.3 Window launched through the CLI with an environment variable

`CLAUDE_CONFIG_DIR=<abs> "<appRoot>/bin/code" -n <folder>`, spawned by us or typed by the user, gives that window's extension host and terminals the variable before any extension activates (F-A3). It removes the race and keeps the IDE lock file consistent. The drawbacks:

- (a) The env is **lost on a VS Code restart**: the restored window silently uses the default or inherited account, and an interrupted session may continue automatically.
- (b) If the folder is already open, the request only focuses the existing window.
- (c) The VS Code docs describe different behaviour.
- (d) It is undocumented.

At most, this can be an experimental opt-in. Our extension must detect a mismatch (binding is X, `process.env.CLAUDE_CONFIG_DIR` is not X) on every activation and warn. **Needs manual validation (MV-3).**

### 7.4 Terminal-only mode

Bind terminals with the environment collection (F-D1…F-D5), create our own account-labelled terminals with `createTerminal({name, env: {CLAUDE_CONFIG_DIR}})`, and leave the GUI alone. Optionally, the user turns on the official `claudeCode.useTerminal`, which uses the CLI on PATH (§6.7).

This is documented, stable, per window (and per folder with `getScoped`), and needs no reload. The GUI is not isolated, and our extension must **say so** rather than imply otherwise.

---

## 8. Comparison of mechanisms

| # | Mechanism | Surfaces | Per-window isolation | Documented / stable? | Reload / new window needed? | Writes settings files? | Reversible? | Can we verify the actual account? | Main risks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| M1 | `environmentVariableCollection` replaces `CLAUDE_CONFIG_DIR` (process creation + shell integration; persistent) | Terminals, incl. official terminal mode; **not** `strictEnv` terminals | **Yes**, per window/workspace; per folder via `getScoped` (index-based) | **Yes**, stable API since 1.82, docs | No. New terminals at once; untouched non-extension terminals auto-relaunch; others show a stale badge | No (VS Code workspace storage) | **Yes**: `clear()`; dropped automatically if our extension is uninstalled or disabled | Partly. We know the injected value; `claude auth status --json` with that folder shows sign-in state and `configDirectory`; the terminal's real env is unreadable | The shell rc file overrides it without shell integration; another extension replacing the variable first wins; reconnected or revived terminals keep the old env; folder-index scoping |
| M2 | Our own terminals: `createTerminal({name: "Claude · <account>", env})` | Terminals we create | **Yes**, per terminal | **Yes** | No | No | Yes (close the terminal) | As M1; the name and icon show the account | Collections are applied after `env`, so they must agree with M1 |
| M3 | **One profile per account** + `claudeCode.environmentVariables` (machine scope) in that profile | GUI (+ official terminal mode in part) | **Yes**, per window through its profile (local windows only) | **Yes** for profiles and machine scope; profile operations only through UI or `vscode.openFolder` `forceProfile` (in source metadata, not on the website) | New window or in-window profile switch (extension host restart). Changing the value: no reload; the official extension refreshes its webviews | **Yes**: the profile's `settings.json` (VS Code itself writes the association to `storage.json`) | **Yes**: remove the entry; move the workspace back to Default; delete the profile | **Yes**: `inspect()` shows the effective value and layer; the official `/status`; `auth status --json` | Profile UX and duplicated settings; extensions must exist in each profile; `applyToAllProfiles` or a "use Default settings" profile breaks it; no profile API; name-based `forceProfile` creates empty profiles; remote windows excluded |
| M4 | `claudeCode.environmentVariables` in the current/default profile (one GUI account for the whole profile) | GUI | **No**: every window of that profile | **Yes** | No; running sessions may keep the old account (MV-4) | Yes (user `settings.json`) | Yes (restore the saved previous value) | As M3 | Changes every window, so it must be explicit; easy to confuse with per-window binding |
| M5 | Change `process.env.CLAUDE_CONFIG_DIR` in our `activate()` | GUI (+ every child process of every extension in the window) | Only if we activate first, **which is not guaranteed** (lost in 42 of 42 restoring extension-host starts on this machine, LE-3) | **No**: undocumented; VS Code may isolate extensions (#325459) | Would need a reload with no restored Claude tab or view, and it is still racy | No | Partly; cannot be undone for processes already started | We see our own `process.env` and `isActive`; we cannot see whether the official extension already started CLIs | Lost race; half-old/half-new state (lock file, watchers); pollutes other extensions; conflicts with other extensions that change the env |
| M6 | Window opened by the `code` CLI with `CLAUDE_CONFIG_DIR` in its env | GUI + terminals of that window | **Yes**, while the window lives | Partly: source + #108571; the docs contradict it; `--preserve-env` hidden | New window; survives reload; **lost on restart** | No | Yes (close the window) | **Yes**: the extension host's `process.env` is readable | Silent fallback after restart (restored session may continue automatically); an already-open folder is unaffected; undocumented |
| M7 | `claudeCode.claudeProcessWrapper` choosing the account by working folder | GUI | By working folder, not by window | The setting is documented; this use is not | No | Yes (user settings + a script on disk) | Yes | The wrapper could log; the extension's own view disagrees | Changes official behaviour (docs); history, watcher and lock file do not follow; an executable we install; machine scope |
| M8 | Separate instance per account (`--user-data-dir` [+ `--extensions-dir`]) | GUI + terminals | **Yes**, per instance | **Yes** (CLI docs) | New instance | Yes (separate user-data folder) | Yes (delete the folder) | As M3 inside the instance | Heavy: separate settings, extensions and UI state; extensions installed again; two app instances |
| M9 | `terminal.integrated.env.<os>` | Terminals | Only through workspace settings | **Yes** | No | **Yes**: repository `.vscode/settings.json` or profile settings | Yes | As M1 | Writes into the repository (may be committed); trusted workspaces only; overridden by collections |
| M10 | Terminal-only operation (official `useTerminal` and/or plain `claude`) + M1/M2 | Terminal replaces the GUI | **Yes** | **Yes** | No | Only if the user changes `useTerminal` | Yes | As M1 | Loses GUI features; terminal mode uses the CLI on PATH (may differ from the bundled version) |

---

## 9. Recommendation and fallback chain

**Ranked recommendation**

1. **R1 – Terminals: M1 + M2 (MVP, on whenever a window is bound to an account).**
   - Use one `replace('CLAUDE_CONFIG_DIR', <canonical absolute path>, {applyAtProcessCreation: true, applyAtShellIntegration: true})`.
   - Set a `description` (for example "Agent Workspace Manager: Claude account '<label>' for this window") and keep `persistent = true`.
   - Use the global collection in single-folder windows. Use `getScoped` only in multi-root windows whose folders are bound differently, and re-apply on `onDidChangeWorkspaceFolders`.
   - Add an explicit "New Claude terminal (account …)" command (M2).
   - Never touch `CLAUDE_CODE_SSE_PORT` or any other variable.
2. **R2 – GUI: M3, one profile per account (MVP, opt-in "Account profiles").**
   - The user binds a profile to an account.
   - In a window running that profile, and after explicit confirmation, we write `claudeCode.environmentVariables` with `ConfigurationTarget.Global`, which lands in that profile's `settings.json`.
   - We merge with existing entries, keep the previous value so it can be reverted, and write our own machine-scoped marker (for example `agentWorkspaceManager.profileAccount`) next to it.
   - To open a workspace "as account X" we use `vscode.openFolder(uri, {forceNewWindow: true, forceProfile: '<profile name>'})`, only after the user has confirmed the profile exists and contains both extensions.
3. **R3 – One GUI account for the whole profile: M4 (fallback when the user declines profiles).**
   - Changing the GUI account affects **every window of the profile**. The confirmation names this and lists the open windows.
   - Terminals stay per window through R1.
   - The status bar shows a mismatch whenever a window's terminals and its GUI use different accounts.
4. **R4 – Power users: M8.** We document the approach and generate launch commands or shortcuts; we do not manage the other instance.
5. **R5 – Experimental, off by default: M6.**
   - Behind a setting.
   - Spawns `<vscode.env.appRoot>/bin/code -n <folder>` with the variable in the child env.
   - On every activation, checks the inherited value and warns if it was lost (for example after a restart).
   - Requires MV-3 first.

**Not recommended:** M5 (`process.env` change), M7 (wrapper choosing by working folder), M9 in workspace settings.

**Fallback chain evaluated per window at activation (`onStartupFinished`):**

1. The window's profile carries our marker for account X and `claudeCode.environmentVariables` resolves to X → **GUI = X (isolated)**, terminals = X (R1).
2. Else, the workspace is bound to X and the user has enabled "one GUI account for the profile", and that account is X → **GUI = X (shared by all windows of the profile)**, terminals = X.
3. Else, the workspace is bound to X but the GUI resolves to Y. Y comes from, in order:
   - the profile/user setting, else
   - the inherited `process.env.CLAUDE_CONFIG_DIR`, else
   - the default `~/.claude`.
   → **Terminals = X, GUI = Y; show the mismatch.** Offer explicit actions:
   - (a) open this folder in X's profile (new window);
   - (b) open a Claude terminal for X;
   - (c) switch the profile-wide GUI account (R3), with confirmation.
4. Remote window → terminals only (R1); the GUI account comes from remote machine settings. Show "GUI account not managed in remote windows".
5. The workspace is unbound (Isolated policy, no binding) → inject nothing, and only display the GUI account source we detected.

---

## 10. Needs manual validation (two windows, real accounts)

These must be run by a person with their own accounts. No automation may log in, log out or send prompts.

| ID | Experiment | Expected result if the research is right |
| --- | --- | --- |
| MV-1 | Create profiles "AWM-Test-A" and "AWM-Test-B", apply the official extension to all profiles, and put a different absolute `CLAUDE_CONFIG_DIR` in each profile's `claudeCode.environmentVariables`. Open folder P in A and folder Q in B at the same time. In each GUI run `/status`, and check the history list and `/resume`. | Each window shows its own account and only its own history (F-B4, §6.1). |
| MV-2 | In MV-1, in each window, run `claude` in a terminal that has our collection with the same folder; then `/ide` (or check auto-connect). Check where the lock file is (`~/.claude/ide` vs `<dir>/ide`). | Auto-connect works when the extension host has no inherited `CLAUDE_CONFIG_DIR` (§6.7). |
| MV-3 | With VS Code running, run `CLAUDE_CONFIG_DIR=/abs/test code -n /path/folder`. In the new window: `echo $CLAUDE_CONFIG_DIR` in a terminal, `/status` in the GUI. Then *Reload Window* and check again. Then quit and restart VS Code and check again. | Present after open and after reload; **absent** after restart (F-A3). This settles the contradiction with the docs. |
| MV-4 | While a GUI session is running, change `CLAUDE_CONFIG_DIR` in `claudeCode.environmentVariables`. | Webviews refresh. Find out whether the running CLI process keeps the old account until the session restarts (§6.1). |
| MV-5 | Run `vscode.openFolder` with `forceProfile` naming a profile that does not exist, and with a folder that is already open elsewhere. | A new **empty** profile is created (no extensions unless "applied to all profiles"); an already-open folder is only focused (F-C3). |
| MV-6 | Export `CLAUDE_CONFIG_DIR` in a *test* shell profile (for example a disposable `ZDOTDIR`), once in `.zshrc` and once in `.zlogin`, then open terminals with our collection, with and without shell integration. | With shell integration our value wins over `.zshrc`, but a value exported in `.zlogin` (login shells) still wins. Without shell integration the rc file wins (F-D5). |
| MV-7 | Repeat MV-1 and MV-3 in Cursor (VS Code base 1.105.1). | Same semantics. The reorder logic is present in 1.105.1 (LE-9); profiles and the official extension still need checking. |
| MV-8 | With a Claude tab restored at startup, open *Developer: Show Running Extensions* / the extension-host log. | The official extension activates through `onWebviewPanel` before `*` extensions, as in LE-3. This reproduces the race on another machine. |

---

## 11. Local experiments (exact commands, sanitized)

| ID | Command | Result |
| --- | --- | --- |
| LE-1 | `ps -ax -o pid=,ppid=,command= \| grep -i "Visual Studio Code.app"`, reduced to process type flags (no paths); then, for each `Code Helper` utility process, a count of child process names: `ps -ax -o ppid=,comm= \| awk -v p=<pid> '$1==p {print $2}'` | 4 windows ↔ 4 `Code Helper (Plugin)` extension hosts (each the parent of its own language servers); 1 shared utility process is the parent of all 15 `zsh` terminals. Verifier re-run later the same day: 3 window configs ↔ 3 extension hosts; one utility process was the parent of all 14 integrated-terminal `zsh` shells. One more `zsh` under an extension host belonged to a CLI tool shell, not a terminal |
| LE-2 | `env \| cut -d= -f1 \| grep -E "^(CLAUDE\|VSCODE\|ELECTRON)"`; `echo $VSCODE_ESM_ENTRYPOINT $CLAUDE_CODE_ENTRYPOINT`; `ps -o pid=,ppid=,comm= -p $PPID` (and its parents) | The session's `claude` (bundled 2.1.334) → `Code Helper (Plugin)` → `Code`. Env has `VSCODE_ESM_ENTRYPOINT=vs/workbench/api/node/extensionHostProcess` and `CLAUDE_CODE_ENTRYPOINT=claude-vscode`; no `ELECTRON_RUN_AS_NODE` and no `VSCODE_CWD`. Values of sensitive variables were not printed |
| LE-3 | `find "$HOME/Library/Application Support/Code/logs" -name exthost.log -newermt 2026-11-25 -print0 \| xargs -0 grep -h "_doActivateExtension"`, reduced to extension id, `startup` flag and activation event; per-log ordering with `grep -n -E "_doActivateExtension (kuon\|Anthropic)\|Eager extensions activated\|Extension host with pid"`. Verifier re-run: `python3 -I <scratch>/tools/exthost_order2.py "$HOME/Library/Application Support/Code/logs"`. It splits each log at `Extension host with pid N started` and prints, for each start, the relative times of the official activation, the first `*` activation, the competitor's activation and "Eager extensions activated" | 44 starts in 10 logs. Official extension: 42× `onWebviewPanel:claudeVSCodePanel` (20 window loads, 22 extension-host restarts with replayed events), 2× `onStartupFinished`. With a restored tab (42 of 42): official first, 0.13–1.29 s before the first `*` extension and 0.25–5.9 s before "Eager extensions activated". Without one (2): `*` first, official 0.12–0.34 s after eager activation finished. (Verifier correction: the original result said 0.23–0.52 s / 0.45–3.2 s, for 4 restores) |
| LE-4 | `env -i HOME=<scratch>/exp-authstatus-bundled/home PATH=/usr/bin:/bin CLAUDE_CONFIG_DIR=<scratch>/exp-authstatus-bundled/cfg ~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/resources/native-binary/claude --version` and `… auth status --json` | `2.1.334 (Claude Code)`. Not signed in, exit code 1. JSON includes `apiProvider`, `analyticsDisabled`, `projectsDirectory`, `configDirectory`, `loginExpiresAt`, `consoleProfileSignInOffered`. It created `cfg/.claude.json` and `cfg/backups/.claude.json.backup.<ts>` |
| LE-5 | `node <scratch>/exp-node-env/env-timing.js` (copies `process.env` early, changes it, starts `/bin/sh` three ways) | Early copy → variable unset; `{...process.env}` at start time → new value; default env → new value |
| LE-6 | `python3 -I <scratch>/tools/ctx.py <file> '<regex>' <before> <after> <max>` (prints the text around a match) over `extension.js` 2.1.334 (anchors listed in §6) and over both CLI binaries with the pattern `"\.claude","ide"\)` | Behaviour described in §6. Both CLIs search `<config>/ide` plus `~/.claude/ide` when `CLAUDE_CONFIG_DIR` is set |
| LE-7 | `"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --version` / `--help` | `1.148.0`, commit `661626d…`, arm64. Help text for `--profile` (creates if missing), `--user-data-dir`, `-n` |
| LE-8 | `python3 -I -c "…json.load(open('/Applications/Cursor.app/Contents/Resources/app/product.json'))…"` | Cursor 3.7.12, `vscodeVersion` 1.105.1 |
| LE-9 | `curl -sS https://raw.githubusercontent.com/microsoft/vscode/<tag>/src/vs/workbench/api/common/extHostExtensionService.ts \| grep -c "wait for all activation events that came in during workbench startup"` for tags 1.75.0–1.92.0, 1.94.0, 1.105.1; same idea for `vscode.d.ts` (`getScoped`, `applyAtShellIntegration`) at 1.80.0, 1.81.0, 1.82.0, 1.94.0 | Activation reorder present from **1.77.0** (absent in 1.75.0, 1.76.0 and 1.76.2). Verifier correction: the original result said "from 1.78.0 (absent in 1.75–1.77)"; a re-run of the same `grep` at tag 1.77.0 finds the wait. `getScoped` and mutator options present from 1.82.0 (absent in 1.80.0 and 1.81.0) |

---

## 12. Source index

**VS Code source** at `https://github.com/microsoft/vscode/blob/661626d0e72f97806550790a98fb87116c9db825/`:

- Extension hosts:
  - `src/vs/platform/extensions/electron-main/extensionHostStarter.ts`
  - `src/vs/workbench/services/extensions/electron-browser/localProcessExtensionHost.ts`
  - `src/vs/workbench/api/common/extHostExtensionService.ts`
  - `src/vs/workbench/api/common/extHostExtensionActivator.ts`
  - `src/vs/workbench/services/extensions/common/extensionDescriptionRegistry.ts`
  - `src/vs/workbench/services/extensions/common/abstractExtensionService.ts`
  - `src/vs/workbench/api/browser/mainThreadWebviewPanels.ts`
- Environment:
  - `src/vs/base/parts/sandbox/electron-browser/preload.ts`
  - `src/vs/code/electron-main/app.ts`
  - `src/vs/platform/shell/node/shellEnv.ts`
  - `src/vs/base/common/processes.ts`
  - `src/cli.ts`
  - `src/vs/code/node/cli.ts`
  - `src/vs/platform/launch/electron-main/launchMainService.ts`
  - `src/vs/platform/windows/electron-main/windowsMainService.ts`
  - `src/vs/platform/windows/electron-main/windowImpl.ts`
  - `src/vs/platform/windows/electron-main/windowsStateHandler.ts`
- Configuration:
  - `src/vs/workbench/services/configuration/common/configuration.ts`
  - `src/vs/workbench/services/configuration/browser/configurationService.ts`
  - `src/vs/workbench/services/configuration/browser/configuration.ts`
  - `src/vs/workbench/services/configuration/common/configurationEditing.ts`
  - `src/vs/workbench/api/common/extHostConfiguration.ts`
  - `src/vs/workbench/api/browser/mainThreadConfiguration.ts`
  - `src/vs/platform/configuration/common/configurationRegistry.ts`
- Profiles:
  - `src/vs/platform/userDataProfile/common/userDataProfile.ts`
  - `src/vs/platform/userDataProfile/node/userDataProfile.ts`
  - `src/vs/platform/environment/common/environmentService.ts`
  - `src/vs/workbench/services/userDataProfile/browser/userDataProfileManagement.ts`
  - `src/vs/workbench/contrib/userDataProfile/browser/userDataProfile.ts`
  - `src/vs/workbench/browser/actions/workspaceCommands.ts`
  - `src/vs/platform/environment/node/argv.ts`
- Extension state:
  - `src/vs/platform/extensionManagement/common/extensionStorage.ts`
  - `src/vs/platform/secrets/common/secrets.ts`
  - `src/vs/platform/extensionManagement/common/extensionEnablementService.ts`
- Terminals:
  - `src/vs/workbench/contrib/terminal/common/environmentVariableService.ts`
  - `src/vs/platform/terminal/common/environmentVariableCollection.ts`
  - `src/vs/platform/terminal/common/terminalEnvironment.ts`
  - `src/vs/workbench/contrib/terminal/browser/terminalProcessManager.ts`
  - `src/vs/workbench/contrib/terminal/common/terminalEnvironment.ts`
  - `src/vs/workbench/contrib/terminal/browser/terminalInstance.ts`
  - `src/vs/workbench/contrib/terminal/browser/environmentVariableInfo.ts`
  - `src/vs/workbench/api/common/extHostTerminalService.ts`
  - `src/vs/workbench/contrib/terminal/common/terminalConfiguration.ts`
  - `src/vs/workbench/contrib/terminal/common/scripts/shellIntegration-rc.zsh`
  - `src/vs/workbench/contrib/terminal/common/scripts/shellIntegration-bash.sh`
- API typings:
  - `src/vscode-dts/vscode.d.ts`
  - `src/vscode-dts/vscode.proposed.profileContentHandlers.d.ts`
  - `src/vscode-dts/vscode.proposed.terminalShellEnv.d.ts`

**VS Code docs:**

- https://code.visualstudio.com/docs/configure/profiles
- https://code.visualstudio.com/docs/configure/settings#_profile-settings
- https://code.visualstudio.com/docs/configure/command-line
- https://code.visualstudio.com/api/references/activation-events
- https://code.visualstudio.com/api/references/contribution-points#contributes.configuration
- https://code.visualstudio.com/api/references/commands
- https://code.visualstudio.com/api/advanced-topics/extension-host
- https://code.visualstudio.com/docs/terminal/advanced
- https://code.visualstudio.com/api/references/vscode-api#ExtensionContext

**Claude Code docs:**

- https://code.claude.com/docs/en/vs-code: extension settings table (`environmentVariables`, `claudeProcessWrapper`, `useTerminal`), IDE MCP server lock file, wrapper-specific behaviours, terminal mode
- https://code.claude.com/docs/en/env-vars: `CLAUDE_CONFIG_DIR` ("Useful for running multiple accounts side by side…", absolute path in settings, ignored in project/local settings)

**GitHub issues and pull requests (read-only):**

- microsoft/vscode:
  - #176706, #171135: `*` activation delayed (1.77)
  - #170287, #156173: `vscode.openFolder` `forceProfile`
  - #211890, #160466, #208195, #226355, #203517, #192852: profile API requests
  - #188612: profile settings inheritance (via docs)
  - #325459, #320880: `process.env` pollution
  - #108571: per-window CLI env kept
- anthropics/claude-code:
  - #30538: extension ignores `CLAUDE_CONFIG_DIR` (open)
  - #47825: `/resume` with the env setting
  - #34800, #56370, #57443, #4739, #12719, #13933: IDE lock-file folder

**Local artefacts (static inspection only; nothing reproduced):**

- `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/{package.json, README.md, extension.js, resources/native-binary/claude}`
- the Claude Code CLI 2.1.221 npm package binary (`bin/claude.exe`)

---

## 13. Design implications for Agent Workspace Manager

1. **Two surfaces, two mechanisms, two status indicators.** Show the terminal account (our collection) and the GUI account (detected source) separately in the status bar, with a mismatch warning. Never imply that the GUI is isolated when it is not.
2. **Activation: keep `onStartupFinished`** (already in `package.json`), plus implicit command and view events. Do **not** use `*`: it gives no GUI guarantee (F-E1…F-E4) and costs startup time. Saved collections already cover terminals created before we activate (F-D1).
3. **Never change the extension host's `process.env`.** Not for `CLAUDE_CONFIG_DIR`, not for anything (§6.4–§6.5). Reading it is fine and useful, to detect the account the window inherited from its launch environment.
4. **Environment collection rules (R1):**
   - one canonical value;
   - both apply options set;
   - `description` set;
   - `persistent = true`;
   - global collection by default, `getScoped` only for mixed multi-root;
   - re-apply on folder changes;
   - `clear()` when unbound or when the policy turns off;
   - never touch `CLAUDE_CODE_SSE_PORT` (the official extension owns it, F-D6).
5. **Canonical paths.**
   - Always store and use one absolute, normalized string per account, with no trailing separator and no `~` (the official extension ignores values that are not absolute).
   - Use the identical string in the collection, the settings and our registry. The official extension compares resolved paths, while other components (for example credential lookup, covered by the authentication research area) may depend on the exact string.
   - Display labels separately from paths.
6. **Profile mode (R2) safeguards:**
   - write only while running *in* the target profile, after explicit confirmation;
   - merge `claudeCode.environmentVariables` entries rather than replacing them;
   - keep the previous value so it can be reverted;
   - write a machine-scoped marker;
   - refuse and explain when `workbench.settings.applyToAllProfiles` contains either key, or when the marker shows up in more than one profile (shared Default settings);
   - in onboarding, guide the user to "Apply Extension to all Profiles" for both extensions.
7. **No profile API means:**
   - recognise account profiles by our marker setting;
   - open workspaces in them with `vscode.openFolder` + `forceProfile` (by name, which creates an empty profile when the name is unknown, so confirm first);
   - for an in-window switch, send the user to VS Code's own "Switch Profile…" UI;
   - optionally invoke `workbench.profiles.actions.switchProfile`, an internal command, only as a convenience.
   - Never read or write `storage.json`.
   - VS Code silently associates a folder that has no saved association with the profile of the window it is opened from, or with the "Use for New Windows" profile (F-C5). On every activation, check that the workspace binding and the profile's marker agree, and show a mismatch instead of assuming either one.
8. **Shared state across profiles:**
   - keep the account registry and workspace bindings in a file under `globalStorageUri`, which is the same for every profile (F-C8), written atomically and watched for changes from other windows;
   - do not rely on `globalState`, which is per profile, for anything that must be shared;
   - `secrets` are not needed: we store no credentials.
9. **Our own path/binding settings use `machine` scope.** A repository's `.vscode/settings.json` then cannot redirect accounts (F-B2), and the values are not synced to other machines (F-B6). A profile synced to another machine arrives without a binding, so prompt there.
10. **Diagnostics at activation.** Detect and show:
    - inherited `process.env.CLAUDE_CONFIG_DIR`;
    - `claudeCode.environmentVariables` (which layer, absolute or not);
    - `claudeCode.claudeProcessWrapper` set (warn that GUI binding may be bypassed; with a wrapper, the official history list also stops following the profile's `CLAUDE_CONFIG_DIR`, §6.6);
    - other extensions that manage `CLAUDE_CONFIG_DIR` (for example `kuon.claude-account-profiles`, whose collection could win, F-D3);
    - remote window (F-B5);
    - untrusted workspace (the official extension does not run there: `capabilities.untrustedWorkspaces.supported: false`);
    - shell-integration status;
    - `terminal.integrated.inheritEnv` turned off (then a CLI-launched window's environment does not reach its terminals, F-A4).
11. **Never switch silently.**
    - A binding change affects only *new* terminals and sessions.
    - Offer explicit "Relaunch terminal", "Open in account profile" and "Switch GUI account for this profile" actions, each with a confirmation that names what changes.
    - Tell the user that running sessions keep their account.
    - Never trigger sign-in or sign-out, and never restart Claude processes ourselves.
12. **Verification command.** "Verify account" runs `claude auth status --json` as a child process with an explicit env (the window's canonical `CLAUDE_CONFIG_DIR`, `CLAUDECODE` removed) and shows `loggedIn`, `authMethod` and `configDirectory`.
    - It only runs against registered account folders. It creates `.claude.json` and a backup in an empty folder (LE-4); side effects in folders already in use are for the authentication research area.
    - It never runs inside the user's terminal.
13. **IDE integration hygiene.** Recommend launching VS Code without `CLAUDE_CONFIG_DIR` in its environment. If it is inherited, warn that the IDE lock file goes to that folder, and that terminals bound to other accounts may not connect automatically until MV-2 confirms behaviour.
14. **Multi-root windows.** Terminals can follow folders (`getScoped`); the GUI cannot. Default policy: one account per window. Show a warning when folders are bound to different accounts.
15. **Cursor and other VS Code forks.** Do not assume parity until MV-7. Our engine (`^1.94.0`) has every API used here (`getScoped` and mutator options since 1.82, the activation reorder since 1.77).

---

## 14. Open questions

1. When `claudeCode.environmentVariables` changes, does a running GUI session keep its account, restart when idle, or switch immediately? (MV-4)
2. Does the 2.1.334 history list and `/resume` follow a per-profile `CLAUDE_CONFIG_DIR`? Issue #47825 reported that it did not; static reading suggests it was fixed (MV-1).
3. Do CLI-launched windows really keep their own environment while VS Code is running, despite the VS Code docs' statement? (MV-3)
4. Can onboarding create usable account profiles without an API (empty profile vs "copy from current"; extensions applied to all profiles)? Is a name-based `forceProfile` acceptable UX? (MV-5)
5. Cursor parity (VS Code base 1.105.1): profiles, environment collections, the official extension's behaviour. (MV-7)
6. Remote windows (SSH, WSL, Dev Containers): is "terminals only, GUI follows the remote machine's settings" acceptable for the MVP, or should remote be out of scope?
7. How do our extension and the official extension behave in VS Code 1.14x's special sessions/agents window, which has its own built-in profile? (F-C10)
8. Precedence between `CLAUDE_CONFIG_DIR` in Claude's own settings `env` map (which the official extension watches) and `claudeCode.environmentVariables`. Which wins for the GUI, and can a redirect inside a config folder defeat our binding?
9. Credential lookup may depend on the exact `CLAUDE_CONFIG_DIR` string. This needs confirmation by the authentication research area, because it decides our canonicalisation rule.
10. Side effects of `claude auth status --json` in config folders already in use (backups, locks): authentication research area.
11. If VS Code isolates `process.env` per extension (#325459), how will environment *inherited* from VS Code's launch environment be affected (not only changes made by extensions)? Monitor the issue.
12. The official terminal-mode terminals are extension-owned, so they never auto-relaunch after a binding change; they only show the stale badge. Is that acceptable UX, or should our "Relaunch" action list them?
13. How does the GUI on this machine get its account today (setting or launch environment)? This was not inspected, for privacy; onboarding must detect it and show it instead of overriding it.
14. Is calling internal workbench commands (`workbench.profiles.actions.*`) acceptable for the Marketplace and for stability?
15. Multi-root workspaces with folders bound to different accounts: block, warn, or let the GUI follow the first folder?

---

## Verification log

A second agent adversarially verified this document on 2026-12-02.

**Method.** Every claim was re-checked against:

- VS Code source at commit `661626d`, fetched as raw files from GitHub, plus a tag bisect for version claims;
- the VS Code and Claude Code docs, fetched 2026-12-02;
- GitHub issues and pull requests, read-only with `gh`;
- static reading of the 2.1.334 extension bundle and both CLI binaries (identifiers only; nothing reproduced);
- re-runs of the safe local experiments in the verifier's own scratch folder (`<scratch>`).

No real Claude config folder or credential file was read. `claude` was run only with `--version` and `auth status --json`, under `env -i` with a scratch `HOME` and a scratch `CLAUDE_CONFIG_DIR`.

| Claim | Verdict | Evidence (one line) |
| --- | --- | --- |
| C1: process model (F-A1, F-A4) | Confirmed | `extensionHostStarter.ts` starts a `WindowUtilityProcess` with `windowLifecycleBound: true`, and `electronPtyHostStarter.ts` starts one pty host owned by the main process. LE-1 re-run: 3 windows ↔ 3 hosts, and one utility process is the parent of all 14 terminal shells. Nuance added to F-A4 for `inheritEnv` off. |
| C2: activation ordering (F-E1–F-E3) | Partially correct | The mechanism is confirmed: in `_startExtensionHost` the host waits ≤1 s, then runs `_handleEagerExtensions`, then `onStartupFinished` (after eager activation or 10 s); `extensionCmp` sorts by bucket, then folder name. But the wait ships from **1.77**, not 1.78: it is present at tag 1.77.0 and absent at 1.76.2 (PR #176706 merged 2023-03-16, March 2023 milestone). Fixed in §0, F-E1, LE-9, §12 and §13. |
| C3: LE-3 log observation (F-E4) | Partially correct | The counts reproduce exactly (42 `onWebviewPanel`, 2 `onStartupFinished`). But there were 42 restoring extension-host starts (20 window loads + 22 restarts), not 4, and the official extension was first in all 42 (0.13–1.29 s before the first `*`). The competitor activated after it in 11 starts and before it in 1. Timings were corrected in §0, F-E4 and LE-3. |
| C4: GUI CLI environment (§6.1) | Confirmed | The docs settings table has the absolute-path / no-`~` rule, and `package.json` gives scope `machine`. The bundle's env builder copies `process.env`, drops `ELECTRON_RUN_AS_NODE` and `VSCODE_CWD`, overlays the setting, applies an absolute `CLAUDE_CONFIG_DIR` last, and is rebuilt on every call (about 20 call sites). The LE-2 re-run matches. |
| C5: machine scope (F-B2–F-B5) | Confirmed | `PROFILE_SCOPES`, `WORKSPACE_SCOPES`, `FOLDER_SCOPES`, `getLocalUserConfigurationScopes`, `ERROR_INVALID_WORKSPACE_CONFIGURATION_MACHINE`, and `getConfigurationFileResource` with `isSettingAppliedForAllProfiles`. Added: in remote windows, `Global` writes of machine keys go to `USER_REMOTE`. |
| C6: profiles API (F-C1–F-C3) | Confirmed | `vscode.d.ts` has no profile API, and #211890 was closed 2025-12-15 as `*out-of-scope`. The profile actions take only the accessor. `forceProfile` first appears at tag 1.75.0 (absent at 1.74.3). Name match or `createNamedProfile` is followed by `setProfileForWorkspace`, and the existing-window branch only focuses the window. Related fix: F-C5's fallback profile. |
| C7: environment collection (F-D1–F-D3, F-D5) | Confirmed | `vscode.d.ts` wording ("for this workspace", `persistent`, `getScoped` "in addition to (and after)"). The service constructor loads from `StorageScope.WORKSPACE`. The collection is skipped only for `strictEnv`. Merge order: `createTerminalEnvironment`, then the collections. The rc scripts apply `VSCODE_ENV_*` after the user's rc file, and `filterScope` compares the folder `index`. `.zlogin` caveat added. |
| C8: stale terminals (F-D4) | Confirmed | `_refreshEnvironmentVariableInfoWidgetState` sets the auto-relaunch conditions; `createTerminal` sets `isExtensionOwnedTerminal: true`; the terminal docs describe reconnect on reload and revive "using its original environment". |
| C9: IDE lock file (§6.2, §6.7) | Confirmed | The docs IDE MCP server section has the lock-file rule. In the bundle, the lock folder is the host's `process.env.CLAUDE_CONFIG_DIR` or `~/.claude`, plus `ide`, and `CLAUDE_CODE_SSE_PORT` is set through `environmentVariableCollection.replace`. Both CLIs search `<config>/ide`, plus `~/.claude/ide` when the variable is set. #47825 and #34800 match the description. |
| C10: `process.env` mutation (§6.4) | Confirmed | A vscode-docs code search found only unrelated reads of `process.env`. #325459 is open; #320880 was closed as completed on 2026-06-22 (`bug`, milestone 1.127.0). The LE-5 re-run reproduced the result. |
| C11: wrapper (§6.6) | Confirmed | The three documented wrapper behaviours are confirmed in the docs. The bundle builds `<wrapper> <bundled path> <args>` and also sends `auth status --json` and `workspace-trust` through it. Related fix in §6.6: with a wrapper, history reads fall back to the host env. |
| C12: CLI window environment (F-A3) | Confirmed | `src/cli.ts` sets `VSCODE_CLI=1`. `launchMainService` keeps `userEnv` only for CLI launches or `--preserve-env`, and `windowImpl.updateConfiguration` preserves it (#108571; the maintainer quote is accurate). `IWindowState` has no env, and the CLI docs say otherwise. |
| C13: extension state across profiles (F-C8) | Confirmed | `globalStorageHome` comes from the default profile (`extHostStoragePaths.ts` joins the extension id to it). `globalState` uses `StorageScope.PROFILE`; secrets use `APPLICATION` or `APPLICATION_SHARED`. #160466 was closed as out-of-scope. |
| C14: `auth status --json` (LE-4) | Confirmed | Bundled 2.1.334 re-run: 8 keys, including `configDirectory`, `projectsDirectory`, `loginExpiresAt` and `consoleProfileSignInOffered`; exit code 1; it created `cfg/.claude.json` and `cfg/backups/.claude.json.backup.<ts>`. CLI 2.1.221 returned only 3 keys and also left a `.claude.json.lock`. |

**Other corrections made while skimming:**

- scope table: the `application-machine` row;
- F-B5: where writes go in remote windows;
- F-C1: the closing reason of #208195;
- F-C3: the label of the "already open" part;
- F-C5: the fallback profile and the implicit association;
- F-D5 and MV-6: the `.zlogin` caveat;
- F-E2: the view case was not observed;
- F-E3: `extensionDependencies`;
- §6.1: settings are read from the user/profile layer;
- §6.6: history reads when a wrapper is set;
- §13 items 7 and 10: the mismatch check, the wrapper note and the `inheritEnv` diagnostic.

**Not re-verified** (left as the author's static reading or inference):

- §6.1: the list of refresh triggers;
- §6.6: the secondary wrapper effects (permission-mode default, plugin-digest and telemetry checks);
- §6.7: terminal-mode and tmux details;
- F-A5.
