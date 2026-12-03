# VS Code Extension API: Capabilities, Testing and Publishing (Phase 00 Research)

|                               |                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| Project                       | Agent Workspace Manager (`intshar.agent-workspace-manager`), Intshar Marketing Agency     |
| Phase                         | 00: Discovery & Technical Validation                                                      |
| Area                          | VS Code extension API capabilities, testing and publishing rules                          |
| Date                          | 2026-12-02                                                                                |
| Engine floor under evaluation | `"engines": { "vscode": "^1.94.0" }` (same as the official Claude Code extension 2.1.334) |
| Status                        | Research input for architecture and specifications. Not a decision record.                |

---

## 0. Scope, method and evidence conventions

**Evidence labels** (used on every non-trivial finding):

- **VERIFIED**: an official document, VS Code source code at a tag, the JavaScript that ships inside a VS Code build, or a local experiment (listed in section 16).
- **REPORTED**: GitHub issues, forums, changelogs, blog posts, Marketplace listings.
- **INFERRED**: a conclusion drawn from evidence that was not tested end to end.

Each label also carries a confidence level: **High**, **Medium** or **Low**.

**Method**

- **Official docs.** I read the docs as raw Markdown from `microsoft/vscode-docs` at commit `706adf1` (2026-12-02); the pages are stamped `DateApproved: 12/2/2026`. Citations use the public URLs on `code.visualstudio.com`.
- **Source code.** Citations use the git tag **`1.94.0`** (the engine floor) unless they say `main`.
- **Shipped JavaScript.** I inspected the shipped code of:
  - **VS Code 1.148.0**, installed at `/Applications/Visual Studio Code.app` (commit `661626d`, built 2026-11-24).
  - **VS Code 1.94.0**, downloaded into the scratch folder (commit `d78a74b`, built 2024-10-02).
- **API minimum versions.** I compared `@types/vscode` `index.d.ts` across every published `1.x.0` from 1.30.0 to 1.146.0: 94 versions (experiment E1).
  - "≤1.30" means the API is already present in the oldest version I scanned.
  - The `@types/vscode` 1.46–1.74 files use 4-space indentation instead of tabs. The scan script handles both.

**Conventions and safety**

- **`$SCRATCH`** stands for `/private/tmp/claude-501/<project-slug>/<session-id>/scratchpad/vscode-platform`. Every experiment file was written there. The only other file written is this document.
- **Personal paths** are written as `~`.
- **No `claude` binary was executed.** No Claude config folder, Keychain item or VS Code setting was read or modified.
- **No VS Code GUI instance was launched.** On macOS that would write Saved Application State and preferences outside the scratch folder. Runtime checks therefore used `ELECTRON_RUN_AS_NODE=1`, which runs Electron as plain Node and opens no window, plus inspection of the shipped code.

---

## 1. Executive summary

1. **Runtime at the floor** **[VERIFIED · High]**
   - **VS Code 1.94.0**: Electron 30.5.1, Node 20.16.0, Chromium 124.0.6367.243, `NODE_MODULE_VERSION` 123 (E2).
   - **VS Code 1.148.0**: Electron 43.8.10, Node 24.22.1.
   - **Bundling consequence:** bundle with esbuild using `platform: 'node'`, `format: 'cjs'` and **`target: 'node20'`**.
   - Without an explicit target, esbuild keeps `using` declarations as written. Those are a **SyntaxError on 1.94** (E3, E4).
2. **Every UI and platform API we need exists at 1.94** **[VERIFIED · High]** (E1). Examples:
   - TreeView badges (1.72), `LogOutputChannel` (1.74), `vscode.l10n` (1.73).
   - QuickPick separators (1.64) and item icons (1.81), InputBox validation severities (1.68).
   - Terminal shell-integration API (1.93), scoped environment-variable collections (1.82).

   **Not available at 1.94:**
   - `QuickPick.prompt` and `QuickPickItem.resourceUri` (1.108).
   - `QuickInputButton.location` (1.109).
   - `TerminalOptions.shellIntegrationNonce` (1.104).
   - `TerminalState.shell` (1.99).
   - `QuickPickItem.tooltip` (still a proposed API).

3. **Arabic depends on a language pack** **[VERIFIED · High]**
   - VS Code loads `package.nls.ar.json` and `l10n/bundle.l10n.ar.json` only when the display language resolves to `ar` through an **installed language pack**.
   - Microsoft ships no Arabic pack. A community pack exists (`Arabic-language.vscode-ar`, about 23.9k installs).
   - Without that pack, `vscode.env.language` is `en` and our Arabic files are ignored.
   - VS Code never mirrors its layout right-to-left (RTL). **[REPORTED · High]**
4. **Workspace Trust**
   - Since 1.126, new folders open in Restricted Mode with no startup prompt. **[VERIFIED · High]**
   - In both 1.94 and 1.148, **creating a terminal process in an untrusted folder triggers VS Code's trust request**. **[VERIFIED · High, shipped code]**
   - The official Claude extension declares `untrustedWorkspaces.supported: false`.
5. **Terminal environment precedence** **[VERIFIED · High]**
   - Extension `environmentVariableCollection` mutators are applied **after** `TerminalOptions.env`, so they win.
   - They are skipped only when `strictEnv: true`.
   - Persistent collections are cached **per workspace**.
   - Terminals the user has not interacted with yet are relaunched automatically when a collection changes.
6. **Machine-scoped settings** **[VERIFIED · High]**
   - Settings with `machine` scope, including the official `claudeCode.environmentVariables`, **cannot be written to workspace or folder settings**. VS Code reports "can be written only into User settings".
   - They are excluded from Settings Sync.
   - `WorkspaceConfiguration.update()` with no target writes to Workspace or Folder settings, never to Global.
7. **Per-window process environment**
   - A window's extension host environment is layered: the process environment, then the resolved login-shell environment, then a per-window "user environment". **[VERIFIED · High]**
   - The `code` command-line launcher forwards **its own environment** to the windows it opens. **[VERIFIED · High]**
   - `vscode.openFolder` has no environment option. **[VERIFIED · High]**
   - The official extension reads its config root from the extension host's `process.env.CLAUDE_CONFIG_DIR` each time it needs it. **[VERIFIED · Medium]**
   - So the only clean way to give one window its own account for the official extension is to control how that window is launched. **[INFERRED · Medium]**
8. **Storage** **[VERIFIED · High]**
   - `globalState` is stored in **profile** scope, and `globalStorageUri` sits under the current VS Code profile.
   - `workspaceState` is stored in workspace scope.
   - Only keys passed to `setKeysForSync` leave the machine through Settings Sync.
9. **Testing**
   - `@vscode/test-cli` 0.0.15 and `@vscode/test-electron` 3.1.0 require **Node ≥ 22**.
   - They isolate `user-data` and `extensions` under `.vscode-test/` and **always pass `--disable-workspace-trust`**.
   - On macOS and Linux, VS Code **imports the developer's login-shell environment into the test instance** unless `--force-disable-user-env` is passed. That is a real-account leakage risk for this project. **[VERIFIED (source code) · High; not executed end to end]**
10. **Packaging and publishing**

- **vsce 4.1.1 rules** **[VERIFIED · High]** (E5, E6):
  - README images must use HTTPS and may not be SVG, except approved badge hosts.
  - The icon may not be SVG.
  - `@types/vscode` may not be newer than `engines.vscode`.
  - `.env` files and detected secrets are blocked.
  - Use either `.vscodeignore` or the `files` field, not both.
  - `pricing` must be `Free` or `Trial`.
  - In non-interactive CI it continues past the `*`-activation and missing-repository warnings.
- **Authentication:** publish with **GitHub Actions Trusted Publishing** (`vsce publish --oidc`, vsce ≥ 4.0.0).
- **The global PAT retirement date is contested:**
  - VS Code docs: retired 2026-12-01. **[VERIFIED]**
  - Azure DevOps blog, update dated 10/23: postponed to **2027-01-27**. **[REPORTED]**

11. **Categories** **[VERIFIED · High]**

- VS Code's own manifest list (1.94 and 1.148): `AI, Azure, Chat, Data Science, Debuggers, Extension Packs, Education, Formatters, Keymaps, Language Packs, Linters, Machine Learning, Notebooks, Programming Languages, SCM Providers, Snippets, Testing, Themes, Visualization, Other`.
- The manifest documentation page still lists an older subset.
- vsce does not validate categories. The Marketplace rejects more than 30 tags.

12. **Forks** **[VERIFIED · High]**, with Open VSX **[REPORTED · High]**

- Cursor 3.7.12 reports `env.appName` = `Cursor` and `env.uriScheme` = `cursor`.
- It is built on VS Code 1.105.1, so `^1.94.0` installs.
- It uses its own gallery, backed by Open VSX.

---

## 2. Runtime baseline and bundling

| VS Code       | Electron | Node    | Chromium       | NODE_MODULE_VERSION | Evidence                                                                                                                                                                                                                                    |
| ------------- | -------- | ------- | -------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.94.0        | 30.5.1   | 20.16.0 | 124.0.6367.243 | 123 (N-API 9)       | E2, plus `.npmrc` `target="30.5.1"` and `remote/.npmrc` `target="20.16.0"` at tag 1.94.0 ([.npmrc](https://github.com/microsoft/vscode/blob/1.94.0/.npmrc), [remote/.npmrc](https://github.com/microsoft/vscode/blob/1.94.0/remote/.npmrc)) |
| 1.148.0       | 43.8.10  | 24.22.1 | 150.0.7871.250 | 148 (N-API 10)      | E2                                                                                                                                                                                                                                          |
| Cursor 3.7.12 | n/a      | n/a     | n/a            | n/a                 | `vscodeVersion: 1.105.1` in its `product.json` (E11)                                                                                                                                                                                        |

- **[VERIFIED · High] Built-in JavaScript objects follow Chromium's V8 version, not stock Node.** Node APIs such as `fs` follow Node 20.16.
  - In 1.94, `Promise.withResolvers`, `Object.groupBy` and `Set.prototype.union` all exist (E3).
  - `using` declarations raise `SyntaxError: Unexpected identifier` in 1.94 and work in 1.148 (E3).
- **[INFERRED · Medium] The remote VS Code Server runs plain Node 20.16.0** (`remote/.npmrc`). That applies to SSH, WSL and container windows.
  - Stock Node 20 lacks those ES2024 built-ins.
  - Our extension is a `workspace` extension, so in a remote window it runs on that server. Do not rely on ES2024 built-ins without a feature check.
- **[VERIFIED · High] esbuild 0.28.2 behaviour** (E4):
  - With no `target`, it emits `using` unchanged.
  - With `--target=node20`, it rewrites `using` into helper code.
  - It never adds polyfills for runtime APIs: `Promise.withResolvers()` passes through untouched.
  - Type-checking against `@types/node@20` is the real guard. The repository pins `@types/node` 20.19.43, whose typings include APIs added after 20.16; review them case by case. **[INFERRED · Medium]**
- **[VERIFIED · High] The official esbuild recipe** ([bundling doc](https://code.visualstudio.com/api/working-with-extensions/bundling-extension)):
  - Options: `bundle: true`, `format: 'cjs'`, `platform: 'node'`, `external: ['vscode']`, `minify: production`, `sourcemap: !production`, `sourcesContent: false`, `outfile: 'dist/extension.js'`.
  - Type checking runs separately with `tsc --noEmit`, because "esbuild simply strips off all type declarations without doing any type checks."
- **[VERIFIED · High] Packaging a bundled extension** ([publishing doc](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)):
  - Packages listed under `devDependencies` are left out automatically.
  - With a bundle, package with `vsce package --no-dependencies`, which the repository already does.
- **Recommended build settings for the 1.94 floor** **[INFERRED · High]**
  - Use `target: 'node20'`, `format: 'cjs'`, `platform: 'node'` and `external: ['vscode']`.
  - Production builds: `minify: true` with `keepNames: true`, and no source map shipped.
  - Development builds: linked source maps.

---

## 3. Activation events

Source: [activation events reference](https://code.visualstudio.com/api/references/activation-events).

- **[VERIFIED · High] `onStartupFinished`** fires "some time after VS Code starts up. This is similar to the `*` activation event, but it will not slow down VS Code startup. Currently, this event is emitted after all the `*` activated extensions have finished activating."
- **[VERIFIED · High] Implicit activation since 1.74.** From VS Code 1.74.0, the following no longer need an explicit `onCommand:`, `onView:`, `onCustomEditor:`, `onAuthenticationRequest:` or `onLanguage:` entry:
  - contributed **commands**, **views**, custom editors, authentication providers and languages.
  - vsce 4.1.1 also treats these as implicit when `engines.vscode` ≥ 1.74 (`validateManifestForPackaging` in `@vscode/vsce/out/package.js`).
- **[VERIFIED · High] `workspaceContains:<glob>`** activates the extension when an opened folder contains at least one matching file.
- **[VERIFIED · High] Walkthrough contributions generate `onWalkthrough:<id>` automatically.** This is the `activationEventsGenerator` of the walkthroughs extension point, in both the 1.94 and 1.148 bundles (E8).
- **[VERIFIED · High] Why `*` is discouraged**
  - The docs: "please use this activation event in your extension only when no other activation events combination works."
  - vsce 4.1.1 prints _"Using '\*' activation is usually a bad idea as it impacts performance … Use --allow-star-activation to bypass."_
  - In an interactive terminal vsce asks for confirmation. When stdout is not a terminal, its prompt helper `util.read` answers `y` automatically, so CI only gets a warning (E6).
- **[INFERRED · Medium] Activation order is not guaranteed.**
  - No API orders two `onStartupFinished` extensions. Only `*` extensions are guaranteed to finish before `onStartupFinished` ones.
  - The competitor `kuon.claude-account-profiles` uses `"*"`, plausibly to run before the official extension.
  - Our design must not depend on ordering against `anthropic.claude-code`.
- **Recommendation**
  - Declare only `"activationEvents": ["onStartupFinished"]`, because the status bar must show the current binding soon after startup.
  - Leave commands, views and the walkthrough to implicit activation.
  - Keep `activate()` cheap and defer file-system scans.

---

## 4. Native UI surfaces

### 4.1 View containers and views

- **[VERIFIED · High] Required fields.** `contributes.viewsContainers.activitybar` and `.panel` entries need `id`, `title` and `icon` ([contribution points](https://code.visualstudio.com/api/references/contribution-points#contributes.viewsContainers)).
  - Icon spec: "Icons should be 24x24 and centered … single color … It is recommended that icons be in SVG."
  - The 1.94 schema text adds that icons are centered on a 50x40 block with fill colour `rgb(215, 218, 224)`.
- **[VERIFIED · High] Icons can be files or codicons.** Both container `icon` and view `icon` accept a file path **or** a product-icon reference `$(codicon-id)` (`ThemeIcon.fromString`, see [viewsExtensionPoint.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/workbench/api/browser/viewsExtensionPoint.ts)).
  - SVG files inside the package are allowed. Only the Marketplace `icon` and README images are restricted (section 15).
- **[VERIFIED · High] UX rules** ([activity bar](https://code.visualstudio.com/api/ux-guidelines/activity-bar) and [views](https://code.visualstudio.com/api/ux-guidelines/views) guidelines):
  - Do not duplicate an existing icon.
  - Do not open a webview from an Activity Bar item.
  - Give every view an icon.
  - Keep the number of views and the length of their names to a minimum.
  - Prefer Tree Views over webviews.
- **[VERIFIED · High] Moving views.** Users can drag views into the Panel or the Secondary Side Bar. `contextualTitle` is used when a view leaves its container.

### 4.2 TreeView API

| API                                                                                                            | Min VS Code | Notes                                                         |
| -------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------- |
| `window.createTreeView` / `registerTreeDataProvider`, `TreeView.reveal`, `TreeDataProvider.getParent`          | ≤1.30       | `reveal` needs `getParent`                                    |
| `TreeItem.id`, `.contextValue`, `.description`, `.resourceUri`, `.iconPath` (incl. `ThemeIcon`)                | ≤1.30       |                                                               |
| `TreeViewOptions.canSelectMany`                                                                                | 1.38        |                                                               |
| `TreeView.message`                                                                                             | 1.39        | A non-empty message suppresses welcome content                |
| `TreeView.title` (writable)                                                                                    | 1.41        |                                                               |
| `TreeItem.accessibilityInformation`, `AccessibilityInformation.role`                                           | 1.47        |                                                               |
| `TreeView.description`                                                                                         | 1.50        |                                                               |
| `new ThemeIcon(id, color)`                                                                                     | 1.51        | "The color is currently only used in TreeItem" (1.94 typings) |
| `TreeItem.tooltip: string \| MarkdownString`, `TreeItemLabel` (highlights), `TreeDataProvider.resolveTreeItem` | 1.52        | Tooltips can be resolved lazily                               |
| `TreeViewOptions.dragAndDropController`                                                                        | 1.66        |                                                               |
| `TreeView.badge: ViewBadge { value: number; tooltip: string }`                                                 | 1.72        | Set to `undefined` to clear                                   |
| `TreeItem.checkboxState`, `TreeView.onDidChangeCheckboxState`, `manageCheckboxStateManually`                   | 1.80        |                                                               |

Evidence: E1 (typings diff). Docs: [tree view guide](https://code.visualstudio.com/api/extension-guides/tree-view).

**[VERIFIED · High] UX** ([views guideline](https://code.visualstudio.com/api/ux-guidelines/views)):

- Do not use tree items as buttons that fire commands.
- Avoid deep nesting.
- Do not add more than three actions to an item.

**[INFERRED · Medium]** A view's badge is also shown on its container's Activity Bar icon. Use badges only for "needs attention" counts.

### 4.3 Menus, `contextValue` and inline actions

- **[VERIFIED · High] Menu locations** ([tree view guide](https://code.visualstudio.com/api/extension-guides/tree-view#view-actions)):
  - `view/title`: entries in group `navigation` become toolbar icons; the rest go into the `…` menu.
  - `view/item/context`: entries in group `inline` become inline icons; the rest go into the context menu.
- **[VERIFIED · High] Targeting specific items.** Set `TreeItem.contextValue` on the item and match it with `viewItem` in the `when` clause, for example `"view == awm.accounts && viewItem == account"`.
- **[VERIFIED · High] When-clause operators** ([when-clause contexts](https://code.visualstudio.com/api/references/when-clause-contexts)):
  - `==` and `!=`.
  - `=~` regular expressions. Flags are allowed. There is no `!=~` operator; negate with `!(…)`.
  - `in` and `not in`, matched against arrays or objects set with `setContext`.
  - Numeric comparisons such as `<` require spaces around the operator.
- **[VERIFIED · High] Context keys relevant to us:**
  - Trust and workspace: `isWorkspaceTrusted`, `workbenchState`, `workspaceFolderCount`, `virtualWorkspace`.
  - Platform: `isWeb`, `isMac`, `isWindows`, `isLinux`.
  - Views: `view`, `viewItem`, `focusedView`.
  - Settings and custom keys: `config.<settingId>`, and custom keys set with `setContext`.
- **[INFERRED · High] Pattern for items with several states.** Encode the facets in one string, for example `contextValue = "account;bound;signedIn"`. Then match a single facet with `viewItem =~ /(^|;)bound(;|$)/`.

### 4.4 Welcome views (`viewsWelcome`)

- **[VERIFIED · High] Fields and behaviour** ([contribution points](https://code.visualstudio.com/api/references/contribution-points#contributes.viewsWelcome)):
  - Fields: `view`, `contents` and `when`.
  - Content only appears in an empty tree, meaning one with no children **and** no `TreeView.message`.
  - "Command links that are on a line by themselves are displayed as a button."
- **[VERIFIED · High] Extra fields in 1.94** (E8):
  - The extension point also reads `enablement`, which is the precondition for buttons.
  - `group` is only accepted from extensions that enable the proposed API `contribViewsWelcome`, so it is **not usable from the Marketplace**.
- **[VERIFIED · High] UX rules:**
  - Prefer links to buttons, and use buttons only for primary actions.
  - No promotion.
  - Keep content short and avoid generic "read more" link text.

### 4.5 Status bar

| API                                                                                               | Min VS Code |
| ------------------------------------------------------------------------------------------------- | ----------- |
| `StatusBarItem.command: string \| Command`                                                        | 1.44        |
| `StatusBarItem.accessibilityInformation`                                                          | 1.47        |
| `StatusBarItem.backgroundColor`                                                                   | 1.53        |
| `window.createStatusBarItem(id, alignment?, priority?)`, `StatusBarItem.id`, `StatusBarItem.name` | 1.57        |
| `StatusBarItem.tooltip: string \| MarkdownString`                                                 | 1.59        |

- **[VERIFIED · High] Only two background colours are allowed.**
  - The typings say: "only the following colors are supported: `new ThemeColor('statusBarItem.errorBackground')`, `new ThemeColor('statusBarItem.warningBackground')`."
  - The extension host enforces this with an `ALLOWED_BACKGROUND_COLORS` map and forces the matching `errorForeground` or `warningForeground`. This is the same in 1.94 and 1.148 (E8).
- **[VERIFIED · High] Command objects.** When `command` is a `Command` object, "only the `command` and `arguments` are used by the editor".
- **[VERIFIED · High] Icons in text.** `text` supports `$(icon-name)`. The `~spin` animation works only on `sync`, `loading` and `gear` ([icons-in-labels](https://code.visualstudio.com/api/references/icons-in-labels)).
- **[VERIFIED · High] UX rules** ([status bar guideline](https://code.visualstudio.com/api/ux-guidelines/status-bar)):
  - Items about the whole workspace go on the left. Secondary or contextual items go on the right.
  - Use short labels, no custom colours, and at most one icon and one item.
  - Error and warning backgrounds are "a last resort".

### 4.6 QuickPick and InputBox

| API                                                                                                               | Min VS Code   | Notes                                                           |
| ----------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------- |
| `window.createQuickPick`, `window.createInputBox`, `QuickInputButtons.Back`, `QuickInputButton.tooltip`           | ≤1.30         | Multi-step flows: `step`, `totalSteps`, `title`                 |
| `QuickPickOptions.title`                                                                                          | 1.56          |                                                                 |
| `QuickPickItem.buttons`, `QuickPick.onDidTriggerItemButton`, `QuickPick.keepScrollPosition`                       | 1.63          | Item buttons render **only** with `createQuickPick()` (typings) |
| `QuickPickItemKind.Separator` / `QuickPickItem.kind`                                                              | 1.64          |                                                                 |
| `InputBoxValidationMessage`, `InputBoxValidationSeverity` (Info/Warning/Error), `validateInput` may return either | 1.68          | A plain string is treated as an error message                   |
| `QuickPickItem.iconPath` (Uri / light-dark / `ThemeIcon`)                                                         | 1.81          |                                                                 |
| `QuickPick.prompt`, `QuickPickItem.resourceUri`                                                                   | **1.108**     | Not available at the floor                                      |
| `QuickInputButton.location`                                                                                       | **1.109**     | Not available at the floor                                      |
| `QuickPickItem.tooltip`                                                                                           | proposed only | Not available                                                   |

- **[VERIFIED · High] Behaviour details** (1.94 typings):
  - `picked` only works with `showQuickPick` when `canPickMany` is set.
  - `label`, `description` and `detail` support `$(icon)` syntax.
- **[VERIFIED · High] UX rules** ([quick picks guideline](https://code.visualstudio.com/api/ux-guidelines/quick-picks)):
  - Use separators for groups and titles for multi-step flows.
  - Offer a "create new" item where it fits.
  - Do not build long wizards out of quick picks.
- **[INFERRED · Medium]** Only `Error` severity prevents accepting the value. `Info` and `Warning` are hints.

### 4.7 Notifications and modal confirmation dialogs

- **[VERIFIED · High] API:**
  - `showWarningMessage(message, { modal: true, detail }, ...items)`. `modal` exists since ≤1.30 and `detail` since 1.58.
  - The typings note that `detail` "is only shown for modal messages".
  - `MessageItem.isCloseAffordance` (≤1.30) marks the item triggered by Escape or cancel.
  - The returned promise resolves to `undefined` when the user dismisses the dialog.
- **[VERIFIED · High] UX rules** ([notifications guideline](https://code.visualstudio.com/api/ux-guidelines/notifications)):
  - Notifications:
    - Notify only when necessary, one at a time.
    - Add a "Do not show again" option.
    - No promotion, and no feedback requests on first install.
  - Modal dialogs:
    - Use them only for immediate input on user-initiated actions.
    - Never for multi-step confirmation.
    - Never for actions the user did not explicitly start.

### 4.8 Progress

- **[VERIFIED · High] Locations.** `window.withProgress` (≤1.30) supports `ProgressLocation.Notification`, `Window` (status bar) and `SourceControl`, plus `{ viewId }` (1.44) to show progress on our own view. Set `cancellable: true` to get a `CancellationToken`.
- **[VERIFIED · High] UX:**
  - Show background progress discreetly in the status bar. Use a progress notification only as a last resort.
  - Include a link to the logs and a cancel action.
  - Never leave a notification spinning.

### 4.9 Walkthroughs

- **[VERIFIED · High] Schema** (same in the 1.94 and 1.148 bundles, E8; docs: [contribution points](https://code.visualstudio.com/api/references/contribution-points#contributes.walkthroughs)):
  - Walkthrough fields: `id`, `title`, `description`, optional `icon`, `featuredFor` (glob patterns), `when`, `steps[]`.
  - Required step fields: `id`, `title`, `media`.
  - Other step fields: `description`, `completionEvents[]` and `when`. The description is Markdown with bold, underline, code and links, including `command:` links.
  - `media` is exactly one of:
    - `{ image, altText }`, where `image` is a string or `{ light, dark, hc, hcLight }`;
    - `{ svg, altText }`;
    - `{ markdown }`.
  - `button` and `doneOn` are deprecated.
- **[VERIFIED · High] Completion events**
  - Documented: `onCommand:`, `onSettingChanged:`, `onContext:`, `extensionInstalled:`, `onView:`, `onLink:`.
  - The 1.94 and 1.148 schema snippets also offer `onExtensionInstalled:` and `onStepSelected`.
  - Default: a step is checked when one of its buttons is clicked, or, if it has no buttons, when it is opened.
- **[VERIFIED · High] Walkthroughs open automatically on install** when both hold (shipped code, 1.94 and 1.148):
  - the window had focus;
  - `workbench.welcomePage.walkthroughs.openOnInstall` is on (the default).
- **[VERIFIED · High] Opening a walkthrough from code.**
  - Call `workbench.action.openWalkthrough` with the ID `'<publisher>.<name>#<walkthroughId>'` and an optional `toSide` flag.
  - Step IDs follow the pattern `<extId>#<walkthroughId>#<stepId>` (shipped code).
- **[VERIFIED · High] UX** ([walkthroughs guideline](https://code.visualstudio.com/api/ux-guidelines/walkthroughs)):
  - Use few steps and a single walkthrough.
  - Give each step a verb-led action.
  - Make images work in every theme; theme-coloured SVGs are preferred.

### 4.10 `LogOutputChannel`

- **[VERIFIED · High] API.**
  - `window.createOutputChannel(name, { log: true })` returns a `LogOutputChannel` (1.74) with `trace`, `debug`, `info`, `warn`, `error`, `logLevel` and `onDidChangeLogLevel`.
  - The channel's level defaults to `env.logLevel` (1.74).
  - `ExtensionContext.logUri` (1.49) gives a per-extension log folder.
- **Logging rule for us:** never log tokens or e-mail addresses, and write home paths as `~`.

### 4.11 Codicons and theme colours

- **[VERIFIED · High] Where codicons work.**
  - `$(id)` works in status bar text, `QuickPickItem` label, description and detail, and `MarkdownString` with `supportThemeIcons` (1.42).
  - `ThemeIcon` works for tree items, quick-pick `iconPath` and terminal `iconPath`.
- **[VERIFIED · High] Codicons we are likely to use all exist in VS Code 1.94** (E8): `account`, `person`, `terminal`, `history`, `archive`, `shield`, `lock`, `unlock`, `key`, `workspace-trusted`, `workspace-untrusted`, `arrow-swap`, `plug`, `vm`, `versions`, `organization`, `link-external`, `circle-filled`, `pass`, `sync`.
- **[VERIFIED · High] Terminal colours.** For `TerminalOptions.color`, the typings recommend `terminal.ansi*` theme keys.

### 4.12 Accessibility

- **[VERIFIED · High] API.** `AccessibilityInformation { label; role? }` is available on `TreeItem` and `StatusBarItem` (1.47). The typings say to set `role` only in special cases.
- **[REPORTED · Medium] VS Code's core accessibility guidelines** ([wiki](https://github.com/microsoft/vscode/wiki/Accessibility-Guidelines)) are written for core UI, not extensions:
  - Every action must be reachable by keyboard.
  - Aria labels put the most important information first.
  - Contrast must be at least 4.5:1, with 7:1 as the goal in high-contrast themes.
  - New features should be tested with a screen reader.
- **[INFERRED · High] How we apply them:**
  - Every tree action also exists as a Command Palette command.
  - Never show state by colour or icon alone. Put text such as "Bound", "Not signed in" or "Restricted Mode" in `description`, `tooltip` and the aria label.
  - Keep modal text self-contained.

---

## 5. Localization (l10n) and right-to-left (RTL) support

### 5.1 Mechanics

- **[VERIFIED · High] Manifest strings.**
  - `%key%` placeholders in `package.json` are resolved from `package.nls.json` and `package.nls.<lang>.json`.
  - Lookup order: `package.nls.<language>.json`, then the same name with the region removed (for example `ar-sa` becomes `ar`), then `package.nls.json` (`findMessageBundles` in [extensionsScannerService.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/platform/extensionManagement/common/extensionsScannerService.ts)).
  - The workspace-trust guide asks for `capabilities.untrustedWorkspaces.description` to be localized through `package.nls.json`.
- **[VERIFIED · High] Code strings.**
  - `vscode.l10n.t()` (1.73) has three overloads: positional `{0}`, named `{name}`, and `{ message, args, comment }`. Related members: `l10n.bundle` and `l10n.uri`.
  - The manifest field `"l10n": "./l10n"` (a relative path, 1.73) makes VS Code load `<l10n>/bundle.l10n.<language>.json`.
  - When the current language is the default `en`, **no bundle is loaded** and the source string is used ([extHostLocalizationService.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/workbench/api/common/extHostLocalizationService.ts)). An English `bundle.l10n.json` is therefore not needed at runtime.
- **[VERIFIED · High] String extraction with `@vscode/l10n-dev` 0.0.35** (E7):
  - `npx @vscode/l10n-dev export --outDir ./l10n ./src` writes `bundle.l10n.json`.
  - Only **literal** strings are extracted. A `vscode.l10n.t(variable)` call was silently skipped (4 of 5 strings extracted).
  - When a comment is given, the key becomes `"<message>/<comment>"`.
  - `generate-pseudo` produces `qps-ploc` bundles for testing. `generate-xlf` and `import-xlf` support translator workflows.
  - See the [l10n-dev README](https://github.com/microsoft/vscode-l10n/tree/main/l10n-dev) and the [l10n sample](https://github.com/microsoft/vscode-extension-samples/tree/main/l10n-sample).

### 5.2 How VS Code picks the display language

- **[VERIFIED · High] What the docs say** ([display language doc](https://code.visualstudio.com/docs/configure/locales)):
  - English is the default.
  - Other languages come from Language Pack extensions. VS Code suggests a pack that matches the operating-system language.
  - **Configure Display Language** writes `locale` to `~/.vscode/argv.json`. `--locale` sets it for one session.
  - Quote: "You must have the appropriate Language Pack installed … If the matching Language Pack is not installed, VS Code will display English."
- **[VERIFIED · High] How the source implements it** ([nls.js@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/base/node/nls.js); `main` is unchanged in `src/vs/base/node/nls.ts`):
  - `resolveNLSConfiguration` returns `resolvedLanguage: 'en'` when any of these holds:
    - the user locale starts with `en` or is `pseudo`;
    - no language packs are installed;
    - no installed pack matches the locale.
  - `platform.language` is set to `resolvedLanguage`.
  - The extension host sets `env.language = appLanguage = platform.language` ([localProcessExtensionHost.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/workbench/services/extensions/electron-sandbox/localProcessExtensionHost.ts)).
  - Result: **with no `ar` pack installed and selected, `env.language` is `en` and our Arabic files are never read**. This holds for `package.nls.ar.json` too, because the manifest scanner also uses `platform.language` (`cachedExtensionScanner.ts@1.94.0`).
- **[VERIFIED · High] Available language packs** (E10, `vsce search`):
  - Microsoft packs: `cs, de, es, fr, it, ja, ko, pl, pt-BR, ru, tr, zh-hans, zh-hant, bg, hu, qps-ploc`. **There is no Arabic pack.**
  - Community pack `Arabic-language.vscode-ar`:
    - version 1.125.3, last updated 2026-10-03;
    - 23,873 installs;
    - category "Language Packs";
    - contributes `ar` translations (tags `__lp-ar_*`).
- **[REPORTED · High] Requests and problems with Arabic UI**:
  - [microsoft/vscode-loc#1866](https://github.com/microsoft/vscode-loc/issues/1866) (open) and [#2185](https://github.com/microsoft/vscode-loc/issues/2185) (closed 2026-03) ask for official Arabic.
  - [#1946](https://github.com/microsoft/vscode-loc/issues/1946) (open) reports broken menu layout under an Arabic or Hebrew UI on Windows.

### 5.3 Right-to-left (RTL)

- **[REPORTED · High] The workbench is never mirrored right-to-left.** Bidirectional work is tracked for years in open issues:
  - [#11770](https://github.com/microsoft/vscode/issues/11770) "Support for RTL languages" (2016, open);
  - [#86667](https://github.com/microsoft/vscode/issues/86667) (open);
  - [#4994](https://github.com/microsoft/vscode/issues/4994) (open);
  - [#246116](https://github.com/microsoft/vscode/issues/246116) (2025, Arabic rendering in the editor);
  - [#273696](https://github.com/microsoft/vscode/issues/273696) (2025, chat).
- **[INFERRED · Medium] Mixed text can reorder visually.** Arabic labels render with Chromium's bidi algorithm inside left-to-right widgets, so mixing Arabic with paths, account IDs or numbers can scramble the visual order.
  - Keep identifiers in separate fields (`description`, `detail`, tooltip).
  - Wrap left-to-right runs inside Arabic sentences in Unicode isolates (U+2068 FSI … U+2069 PDI).

---

## 6. Workspace Trust and virtual workspaces

- **[VERIFIED · High] Manifest declaration** ([workspace trust guide](https://code.visualstudio.com/api/extension-guides/workspace-trust)). `capabilities.untrustedWorkspaces` takes one of:
  - `{ supported: true }`
  - `{ supported: false, description }`
  - `{ supported: 'limited', description, restrictedConfigurations?: string[] }`

  Details:
  - For settings listed in `restrictedConfigurations`, VS Code "will only return the user-defined value of the setting in Restricted Mode". A configuration change event fires when trust is granted.
  - An extension that declares nothing is treated as not supporting Restricted Mode, and is disabled there.

- **[VERIFIED · High] Runtime API.**
  - `workspace.isTrusted` and `workspace.onDidGrantWorkspaceTrust` (1.56), plus the context key `isWorkspaceTrusted`.
  - There is **no** event for losing trust.
  - The guide warns: "A command can still be called even if it is not presented in the UI, so you should block execution … in your extension code."
- **[VERIFIED · High] New folders open in Restricted Mode.**
  - Since **1.126**, `security.workspace.trust.startupPrompt` defaults to `never` (it was `once`) ([v1.126 notes](https://code.visualstudio.com/updates/v1_126)).
  - New folders now open in Restricted Mode with a banner and no dialog.
  - On 1.94 the old default `once` still shows a dialog the first time a folder is opened.
- **[VERIFIED · High] Terminals require trust** (shipped code of 1.94 and 1.148).
  - When a folder is open, creating a terminal process calls `requestWorkspaceTrust` with the message _"Creating a terminal process requires executing code"_. If trust is not granted, the terminal exits.
  - Since 1.109 the opt-in setting `terminal.integrated.allowInUntrustedWorkspace` (default `false`, itself `restricted`) skips this check ([v1.109 notes](https://code.visualstudio.com/updates/v1_109); [user doc](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust#_terminal)).
  - This affects any `createTerminal` call we make.
- **[VERIFIED · High] Empty windows** (no folder open) are trusted by default (`security.workspace.trust.emptyWindow`).
- **[VERIFIED · High] The official Claude extension** declares `untrustedWorkspaces: { supported: false, … }`, so it is disabled until the folder is trusted (its `package.json`, E11).
- **[VERIFIED · High] `capabilities.virtualWorkspaces`** takes `true`, `false` or `{ supported: false | 'limited', description }`. The default is `true` ([virtual workspaces guide](https://code.visualstudio.com/api/extension-guides/virtual-workspaces)).
  - Our manifest's `false` is correct, because we need the local file system and processes.
  - The object form with a localized `description` would explain why to the user.

---

## 7. Where the extension runs: remote, web and fork detection

- **[VERIFIED · High] `extensionKind` semantics** ([extension host doc](https://code.visualstudio.com/api/advanced-topics/extension-host)):
  - `["workspace"]`: run where the workspace is.
  - `["ui"]`: must run locally.
  - Ordered pairs express a preference.
  - An extension with `main` and no `browser` defaults to `['workspace']` (`deduceExtensionKind` in [extensionManifestPropertiesService.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/workbench/services/extensions/common/extensionManifestPropertiesService.ts)).
- **[VERIFIED · High] The official extension and ours run in the same place.**
  - The official Claude extension declares no `extensionKind`, so it runs as `workspace` (E11).
  - Our manifest's `["workspace"]` puts both on the remote host in SSH, WSL and container windows. Local accounts and config folders are **not** visible there; the remote host has its own `claude` and its own config folders.
  - Without a `browser` entry, the extension is unavailable on vscode.dev and github.dev.
- **[VERIFIED · High] Detection APIs** (1.94 typings):

| API                       | Min   | Values / meaning                                                                                                                                                                  |
| ------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env.remoteName`          | 1.36  | `undefined` when there is no remote extension host. Doc examples: `wsl`, `ssh-remote`. "defined in all extension hosts (local and remote) in case a remote extension host exists" |
| `Extension.extensionKind` | 1.36  | `ExtensionKind.UI` or `ExtensionKind.Workspace`: where this extension actually runs                                                                                               |
| `env.uiKind`              | 1.40  | `UIKind.Desktop` / `UIKind.Web`                                                                                                                                                   |
| `env.appHost`             | 1.60  | `'desktop'` on desktop. On the web, the embedder (`'github.dev'`, `'codespaces'`) or `'web'`                                                                                      |
| `env.appName`             | ≤1.30 | Product `nameLong` (set in the extension host from `productService.nameLong`)                                                                                                     |
| `env.uriScheme`           | 1.34  | `vscode`, `vscode-insiders`, `cursor`, …                                                                                                                                          |
| `vscode.version`          | ≤1.30 | Host version string. In Cursor this is the underlying VS Code version                                                                                                             |

- **[VERIFIED · High] Local `product.json` values** (E11):

  | Host          | `nameLong`           | `urlProtocol` | Gallery                                                                            |
  | ------------- | -------------------- | ------------- | ---------------------------------------------------------------------------------- |
  | VS Code 1.148 | "Visual Studio Code" | `vscode`      | Visual Studio Marketplace                                                          |
  | Cursor 3.7.12 | "Cursor"             | `cursor`      | `https://marketplace.cursorapi.com/_apis/public/gallery` (`vscodeVersion` 1.105.1) |

- **[REPORTED · High] Cursor uses Open VSX** as its extension library (Cursor team, 2025-06-25, [forum thread](https://forum.cursor.com/t/extension-marketplace-changes-transition-to-openvsx/109138)).
- **[REPORTED · Medium] Windsurf** can be detected by a case-insensitive `appName` substring check for "windsurf" ([coder/vscode-coder#696](https://github.com/coder/vscode-coder/issues/696)). It was not installed locally, so this is unverified.
- **[INFERRED · High] Detection policy.**
  - Match case-insensitively on both `appName` and `uriScheme`.
  - Use the result for diagnostics and for picking the command-line launcher name (`code` vs `cursor`; both `bin/code` and `bin/cursor` ship in Cursor.app).
  - Never gate core features on fork detection.
- **[INFERRED · Medium] The Agents window.** VS Code 1.148's `product.json` holds a `sessionsWindowAllowedExtensions` allow-list for the separate "Agents" window. Neither our extension nor `anthropic.claude-code` is on it, so our UI will not appear there.
- **[VERIFIED · Medium] Cross-host lookups.** Stable `extensions.getExtension` only sees extensions in the **same** extension host. The cross-host form is the proposed `extensionsAny` API ([vscode.proposed.extensionsAny.d.ts](https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.proposed.extensionsAny.d.ts), issue #145307). Detecting the official extension works while both are `workspace` extensions.

---

## 8. Configuration

**[VERIFIED · High] Scopes** ([contribution points: scope](https://code.visualstudio.com/api/references/contribution-points#contributes.configuration)). The default scope is `window`.

| Scope                  | Workspace override | Folder override | Remote inherits local user value | Settings Sync  |
| ---------------------- | ------------------ | --------------- | -------------------------------- | -------------- |
| `application`          | No                 | No              | Yes                              | Synced         |
| `machine`              | No                 | No              | No (set in remote settings)      | **Not synced** |
| `machine-overridable`  | Yes                | Yes             | No                               | **Not synced** |
| `window`               | Yes                | No              | Yes                              | Synced         |
| `resource`             | Yes                | Yes             | Yes                              | Synced         |
| `language-overridable` | Yes                | Yes             | Yes                              | Synced         |

- **[VERIFIED · High] `ignoreSync`.** Setting `"ignoreSync": true` keeps any setting out of Settings Sync ([doc](https://code.visualstudio.com/api/references/contribution-points#contributes.configuration)). Machine scopes are never synced regardless.
- **[VERIFIED · High] Property keys accepted at 1.94** (1.94 shipped code):
  - `scope`, `enum`, `enumDescriptions`, `markdownEnumDescriptions`, `enumItemLabels`.
  - `markdownDescription`, `deprecationMessage`, `markdownDeprecationMessage`.
  - `editPresentation`, `order`, `ignoreSync`.
  - JSON-schema keywords: `default`, `minimum`, `maximum`, `pattern`, `patternErrorMessage`, `format`, `minItems`, `maxItems`, …
  - The 1.148 schema adds `deprecationMessageSeverity`, `keywords`, `tags` and `agentsWindow`.
  - `` `#setting.id#` `` inside Markdown fields renders a link to that setting. `$ref` is unsupported.
- **[VERIFIED · High] `inspect(key)`** returns `key`, `defaultValue`, `globalValue`, `workspaceValue`, `workspaceFolderValue`, the language variants (`defaultLanguageValue`, `globalLanguageValue`, `workspaceLanguageValue`, `workspaceFolderLanguageValue`) and `languageIds` (1.42).
  - Use it to detect conflicts across layers, for example `claudeCode.environmentVariables` set both globally and elsewhere.
  - Remote-settings and policy layers are not exposed separately; see the open questions.
- **[VERIFIED · High] `update(section, value, target?, overrideInLanguage?)`** (1.94 typings):
  - `target`:
    - `true` writes Global;
    - `false` writes Workspace;
    - `undefined` or `null` writes **WorkspaceFolder** if the setting is resource-scoped, **otherwise Workspace**, never Global.
  - Pass `undefined` as the value to remove a setting.
  - It throws for:
    - unregistered keys;
    - a `window` setting written to a folder;
    - Workspace or Folder targets when no workspace is open.
- **[VERIFIED · High] Error and warning texts** (1.148 NLS table, E9):
  - "Unable to write {0} to Workspace Settings. This setting can be written only into User settings." (for `application` and `machine` scopes)
  - "Unable to write to Folder Settings because {0} does not support the folder resource scope."
  - "Unable to write to {0} because {1} is not a registered configuration."
  - The Settings editor warns that a machine setting "can only be applied in user settings in local window or in remote settings in remote window", and that a restricted setting "can only be applied in a trusted workspace".
- **[VERIFIED · High] Change events.** Use `onDidChangeConfiguration(e => e.affectsConfiguration(section, scope?))`. The `ConfigurationScope` overload exists since 1.42.
- **[VERIFIED · High] Official extension settings** (E11):
  - `claudeCode.environmentVariables` and `claudeCode.claudeProcessWrapper` are `machine`-scoped.
  - `claudeCode.useTerminal` has the default `window` scope.
- **[INFERRED · High] Consequence.** There is exactly **one** value of `claudeCode.environmentVariables` per machine (per remote host in remote windows). It applies to every window and **cannot be bound per workspace**.

---

## 9. Terminals and environment-variable collections

**Terminal options** (min versions from E1; docs from 1.94 typings):

| `TerminalOptions` field                                       | Min       | Notes                                                                    |
| ------------------------------------------------------------- | --------- | ------------------------------------------------------------------------ |
| `name`, `shellPath`, `shellArgs`, `cwd`, `env`                | ≤1.30     | `env` values may be `string \| null \| undefined`                        |
| `strictEnv`                                                   | 1.31      | "the complete environment must be provided as nothing will be inherited" |
| `hideFromUser`                                                | 1.36      | Hidden terminals are not restored                                        |
| `message`                                                     | 1.57      | Written to the terminal, not to the process                              |
| `iconPath` (incl. `ThemeIcon`)                                | 1.58      |                                                                          |
| `color: ThemeColor`                                           | 1.60      | `terminal.ansi*` keys recommended                                        |
| `location` (`TerminalLocation.Panel`/`Editor`, split options) | 1.64      |                                                                          |
| `isTransient`                                                 | 1.65      | Opts out of persistent-session restore on reload or restart              |
| `shellIntegrationNonce`                                       | **1.104** | Not available at the floor                                               |

- **[VERIFIED · High] Environment precedence** (`_resolveEnvironment` in [terminalProcessManager.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/workbench/contrib/terminal/browser/terminalProcessManager.ts)). VS Code applies these layers in order:
  1. The base environment: the window's environment, or the resolved shell environment.
  2. `terminal.integrated.env.<platform>`.
  3. `TerminalOptions.env`.
  4. **Extension environment-variable collections**, which are applied last and so override `TerminalOptions.env`.

  Collections are skipped only when `strictEnv` is true. The predicate is `!shellLaunchConfig.strictEnv` in both bundles (E8).

- **[VERIFIED · High] `ExtensionContext.environmentVariableCollection`** (1.46):
  - **`persistent`** (default `true`): "cached for the workspace and applied to the terminal across window reloads". It is stored under `terminal.integrated.environmentVariableCollectionsV2` in **workspace** storage (1.94 and 1.148 shipped code).
  - **`description`** (1.80): shown in the terminal UI.
  - **`getScoped({ workspaceFolder })`** (1.82): applied after the global collection.
  - **`EnvironmentVariableMutatorOptions`** (1.82): `applyAtProcessCreation`, which is the default, and `applyAtShellIntegration`.
  - "An extension can only make a single change to any one variable."
- **[VERIFIED · High] Relaunch on change.** `terminal.integrated.environmentChangesRelaunch` (default `true` in 1.94 and 1.148) relaunches terminals that "have not been interacted with yet" when an extension changes its collection. Other terminals are marked as having a stale environment.
- **[VERIFIED · Medium] The official extension's own collection** sets `CLAUDE_CODE_SSE_PORT`, the IDE integration port, not `CLAUDE_CONFIG_DIR` (E14). We must never touch that variable.
- **[VERIFIED · High] Shell-integration API** (1.93):
  - Objects and events: `Terminal.shellIntegration`, `window.onDidChangeTerminalShellIntegration`, `TerminalShellIntegration.executeCommand(commandLine)` and `executeCommand(executable, args)` (arguments are escaped automatically), `window.onDidStartTerminalShellExecution` / `onDidEndTerminalShellExecution`, and `TerminalShellExecution.read()`.
  - `TerminalShellExecutionEndEvent.exitCode` is `number | undefined`. The typings say `undefined` means "the shell either did not report an exit code … depending on the use case, it may be best to treat this as a failure".
  - The pattern the typings recommend is to fall back to `sendText` if shell integration does not activate within about 3 seconds.
  - Supported shells ([shell integration doc](https://code.visualstudio.com/docs/terminal/shell-integration)): bash, fish, pwsh and zsh on Linux and macOS; Git Bash and pwsh on Windows. **cmd.exe is not supported.**
- **[VERIFIED · High] Exit status.** `window.onDidCloseTerminal` with `Terminal.exitStatus` (1.43) gives `{ code, reason }`; `reason` exists since 1.71. `code` is `undefined` when the user force-closes the terminal.
- **[VERIFIED · High] Interaction state.** `Terminal.state.isInteractedWith` and `window.onDidChangeTerminalState` exist since 1.61. `TerminalState.shell` needs **1.99**.

---

## 10. Window environment, opening windows, and the official extension's environment

- **[VERIFIED · High] Layering.** The window environment is "`process.env` < `shellEnv` < `userEnv`" (comment on `shellEnv()` in [globals.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/base/parts/sandbox/electron-sandbox/globals.ts)).
  - **`shellEnv`** is the resolved login-shell environment, used when the app was not started from a terminal.
  - **`userEnv`** is "instance specific environment, e.g. if the user started the program from a terminal and changed certain variables".
  - The local extension host environment is built from this shell environment ([localProcessExtensionHost.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/workbench/services/extensions/electron-sandbox/localProcessExtensionHost.ts)).
- **[VERIFIED · High] When login-shell resolution is skipped.** It is skipped with `--force-disable-user-env`, on Windows, or when `VSCODE_CLI` is set ([shellEnv.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/platform/shell/node/shellEnv.ts)). The flag exists in both the 1.94 and 1.148 bundles (E8).
- **[VERIFIED · High] The `code` launcher forwards its environment to new windows.**
  - The launcher sets `VSCODE_CLI=1` (1.148 `out/cli.js`).
  - The running instance keeps a second launch's environment as the new window's `userEnv` "only if that second instance was spawned from the CLI or used the `--preserve-env` flag" ([launchMainService.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/platform/launch/electron-main/launchMainService.ts), referencing issue #194736).
  - New windows receive `{ ...initialUserEnv, ...userEnv }` ([windowsMainService.ts@1.94.0](https://github.com/microsoft/vscode/blob/1.94.0/src/vs/platform/windows/electron-main/windowsMainService.ts)).
  - **[INFERRED · Medium] Consequence:** running `<appRoot>/bin/code --new-window <folder>` with `CLAUDE_CONFIG_DIR=<dir>` in its environment should give **that window's** extension host, and so the official extension, that config folder.
  - Known caveats:
    - If the folder is already open, VS Code focuses the existing window.
    - Whether the environment survives an app restart is unverified.
  - The `bin/code` launcher sits under `env.appRoot` (`/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`; Cursor also ships `bin/cursor`).
- **[VERIFIED · High] `vscode.openFolder(uri?, options?)`.**
  - Documented options ([built-in commands](https://code.visualstudio.com/api/references/commands)): `forceNewWindow`, `forceReuseWindow`, `noRecentEntry`. The boolean form means `forceNewWindow`.
  - **Implemented but undocumented** in 1.94 and 1.148 (E8): `forceLocalWindow`, `forceProfile` (a profile name), `forceTempProfile`. 1.148 also accepts `filesToOpen`.
  - **There is no environment option.**
  - "Opening in the same window will shut down the current extension host process and start a new one."
- **[VERIFIED · High] `vscode.newWindow`** takes `{ reuseWindow }`.
- **[INFERRED · High] All local extensions in a window share `process.env`.** They run in one local extension host process per window ([extension host doc](https://code.visualstudio.com/api/advanced-topics/extension-host)).
  - The experimental `extensions.experimental.affinity` setting (present in 1.94 and 1.148) can split them into separate processes.
  - So mutating `process.env` silently changes the environment of every other extension in that host.
- **[VERIFIED · Medium] How the official extension uses the environment** (E14; minified bundle, identifiers only):
  - It resolves its config root on each call as `process.env.CLAUDE_CONFIG_DIR`, falling back to `~/.claude`.
  - It writes IDE lock files to `<root>/ide/<port>.lock`. Each lock file records the `env.appName` value and the window's workspace folders.
  - It spawns `claude` with a copy of `process.env` overlaid with `claudeCode.environmentVariables`; this behaviour comes from the brief's established facts.

---

## 11. State, storage, Settings Sync and profiles

- **[VERIFIED · High] Storage scopes** (1.148 shipped code: `storageService.get(extId, global ? 0 : 1)`; [StorageScope](https://github.com/microsoft/vscode/blob/main/src/vs/platform/storage/common/storage.ts) defines `PROFILE = 0`, `WORKSPACE = 1`):
  - `ExtensionContext.globalState` lives in **profile** scope.
  - `workspaceState` lives in **workspace** scope.
  - A warning is logged when one extension's state exceeds **512 KB** (`LARGE_STATE_WARNING_THRESHOLD`).
- **[VERIFIED · High] Sync is opt-in per key.** `globalState.setKeysForSync(keys)` (1.51) syncs **only** the listed keys ([common capabilities](https://code.visualstudio.com/api/extension-capabilities/common-capabilities#data-storage)). Not calling it keeps every key local.
- **[VERIFIED · High] `globalStorageUri`** (1.49) points to `<profile.globalStorageHome>/<extensionId>`.
  - A non-default profile has its own `globalStorage` folder, unless the profile was created to share global state with the default profile (`useDefaultFlags.globalState`) (1.148 shipped code).
  - `storageUri` (1.49) is per workspace and is `undefined` in an empty window.
- **[VERIFIED · High] `ExtensionContext.secrets`** (1.53) uses Electron `safeStorage` and is not synced. **We have no use for it**, because we never handle credentials.
- **[VERIFIED · High] What Settings Sync syncs** ([Settings Sync doc](https://code.visualstudio.com/docs/configure/settings-sync)):
  - User settings, "except settings with the `machine` or `machine-overridable` scope and settings that you exclude".
  - UI state, installed extensions, and up to 20 profiles.
  - Nothing is synced to or from remote windows.
- **[INFERRED · Medium] Profiles** (another agent covers them in depth):
  - User settings, installed extensions, `globalState` and `globalStorage` are **per profile**.
  - `application`-scoped settings and "Apply Setting/Extension to all Profiles" cross profiles.
  - `workspaceState` appears to be shared across profiles, because workspace storage is not part of the profile layout.
  - If a user switches profile, our extension may not even be installed in that profile.
- **[INFERRED · Medium] Remote windows.** In a remote window, a `workspace` extension's storage URIs point into the remote server's data folder.
- **[VERIFIED · High] Watching files outside the workspace** (1.94 typings for `createFileSystemWatcher`; `RelativePattern` with a `Uri` base since 1.64):
  - A simple pattern such as `*.jsonl` watches **non-recursively**. A pattern containing `**` watches recursively, which is "quite resource intense".
  - "Symbolic links are not automatically followed … unless the path to watch itself is a symbolic link."
  - `files.watcherExclude` applies only to recursive watchers.

---

## 12. Commands and the extensions API

- **[VERIFIED · High] Workbench commands present in both 1.94 and 1.148** (shipped code, E8):
  - `workbench.action.reloadWindow`
  - `workbench.action.restartExtensionHost`
  - `workbench.action.openWalkthrough`
  - `workbench.action.openSettings`
  - `workbench.trust.manage`
  - `workbench.extensions.action.showReleasedVersion`
- **[VERIFIED · High] Opening external links.** `env.openExternal(uri)` (1.31) returns `Thenable<boolean>`. It opens the browser, the mail client, or VS Code itself for its `uriScheme`. `env.asExternalUri` exists since 1.40.
- **[VERIFIED · High] Inspecting other extensions.**
  - `extensions.getExtension('anthropic.claude-code')` (≤1.30) gives `packageJSON.version`, `isActive`, `extensionKind` (1.36) and `exports`.
  - `extensions.onDidChange` (1.31) fires "when extensions are installed, uninstalled, enabled or disabled".
  - `extensions.all` lists every extension.
- **[VERIFIED · High] Custom context keys** are set with `commands.executeCommand('setContext', key, value)`, where `value` may be an array or object for use with `in`.
- **[INFERRED · High] URI handlers.** `window.registerUriHandler` only receives URIs addressed to our own extension ID. We do not need one, and we must never intercept OAuth flows.

---

## 13. API minimum-version matrix

Evidence: E1 (`$SCRATCH/types/apimin-result.txt`). "Floor OK" means the API is present in the 1.94.0 typings.

| Area        | API                                                                                                                               | Min                        | Floor OK |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------- |
| Tree        | `createTreeView`, `TreeItem.{id,contextValue,description,resourceUri,iconPath}`, `reveal`, `getParent`                            | ≤1.30                      | ✔        |
| Tree        | `canSelectMany` / `TreeView.message` / `TreeView.title`                                                                           | 1.38 / 1.39 / 1.41         | ✔        |
| Tree        | `TreeItem.accessibilityInformation`, `AccessibilityInformation.role`                                                              | 1.47                       | ✔        |
| Tree        | `TreeView.description` / `ThemeIcon(id, color)`                                                                                   | 1.50 / 1.51                | ✔        |
| Tree        | Markdown tooltip, `TreeItemLabel`, `resolveTreeItem`                                                                              | 1.52                       | ✔        |
| Tree        | drag and drop / `TreeView.badge` / checkboxes                                                                                     | 1.66 / 1.72 / 1.80         | ✔        |
| Status bar  | `command` as `Command` / `accessibilityInformation` / `backgroundColor`                                                           | 1.44 / 1.47 / 1.53         | ✔        |
| Status bar  | `createStatusBarItem(id,…)`, `name` / Markdown tooltip                                                                            | 1.57 / 1.59                | ✔        |
| Quick input | `createQuickPick`, `createInputBox`, `QuickInputButtons.Back`                                                                     | ≤1.30                      | ✔        |
| Quick input | `QuickPickOptions.title` / item buttons, `keepScrollPosition` / separators                                                        | 1.56 / 1.63 / 1.64         | ✔        |
| Quick input | InputBox severities / `QuickPickItem.iconPath`                                                                                    | 1.68 / 1.81                | ✔        |
| Quick input | `QuickPick.prompt`, `QuickPickItem.resourceUri` / `QuickInputButton.location` / `QuickPickItem.tooltip`                           | 1.108 / 1.109 / proposed   | ✘        |
| Messages    | modal, `isCloseAffordance`, `withProgress` / `{viewId}` progress / `detail`                                                       | ≤1.30 / 1.44 / 1.58        | ✔        |
| Output      | `createOutputChannel(name, languageId)` / `LogOutputChannel`, `env.logLevel`, `onDidChangeLogLevel`                               | 1.66 / 1.74                | ✔        |
| l10n, trust | `workspace.isTrusted`, `onDidGrantWorkspaceTrust` / `l10n.*`, `MarkdownString.isTrusted.enabledCommands`                          | 1.56 / 1.73                | ✔        |
| Env         | `appName`, `appRoot`, `language` / `openExternal` / `uriScheme`                                                                   | ≤1.30 / 1.31 / 1.34        | ✔        |
| Env         | `remoteName`, `ExtensionKind` / `shell` / `uiKind`, `asExternalUri`                                                               | 1.36 / 1.37 / 1.40         | ✔        |
| Env         | `isTelemetryEnabled`, `isNewAppInstall` / `appHost` / `onDidChangeShell`                                                          | 1.55 / 1.60 / 1.83         | ✔        |
| Extensions  | `getExtension` / `onDidChange`                                                                                                    | ≤1.30 / 1.31               | ✔        |
| Config      | `ConfigurationTarget`, `onDidChangeConfiguration` / language-aware `inspect`, `ConfigurationScope`, scoped `affectsConfiguration` | ≤1.30 / 1.42               | ✔        |
| Terminal    | `env`, `onDidCloseTerminal` / `strictEnv` / `hideFromUser` / `exitStatus`                                                         | ≤1.30 / 1.31 / 1.36 / 1.43 | ✔        |
| Terminal    | env collection, `persistent` / `message` / `iconPath` / `color`                                                                   | 1.46 / 1.57 / 1.58 / 1.60  | ✔        |
| Terminal    | `state.isInteractedWith`, `onDidChangeTerminalState` / `location` / `isTransient` / `exitStatus.reason`                           | 1.61 / 1.64 / 1.65 / 1.71  | ✔        |
| Terminal    | collection `description` / `getScoped`, mutator options / shell-integration API                                                   | 1.80 / 1.82 / 1.93         | ✔        |
| Terminal    | `TerminalState.shell` / `shellIntegrationNonce`                                                                                   | 1.99 / 1.104               | ✘        |
| State       | `workspace.fs` / `Uri.joinPath` / `extensionMode` / `globalStorageUri`, `storageUri`, `logUri`                                    | 1.37 / 1.45 / 1.47 / 1.49  | ✔        |
| State       | `setKeysForSync` / `secrets` / `context.extension` / `Memento.keys()`                                                             | 1.51 / 1.53 / 1.55 / 1.58  | ✔        |
| Misc        | `RelativePattern(Uri)` / `window.tabGroups` / `WindowState.active`                                                                | 1.64 / 1.67 / 1.89         | ✔        |

---

## 14. Testing

### 14.1 Tooling facts

- **[VERIFIED · High] Versions in the repository:** `@vscode/test-cli` 0.0.15 (the `vscode-test` command, Mocha only) and `@vscode/test-electron` 3.1.0. Both declare `"engines": { "node": ">=22" }`. The test-electron README still says "Node >= 16", which is out of date.
- **[VERIFIED · High] Configuration file.** The runner looks for `.vscode-test.js`, `.mjs` or `.cjs` relative to the current working directory ([testing doc](https://code.visualstudio.com/api/working-with-extensions/testing-extension); `@vscode/test-cli/out/config.d.cts`).
  - **Required:** `files`.
  - **Common options:**
    - `version` (`'stable'` by default, or `'insiders'`, `'1.94.0'`, or a commit);
    - `extensionDevelopmentPath`, `workspaceFolder`, `mocha`, `label`, `srcDir`;
    - `launchArgs`, `env`, `installExtensions`, `skipExtensionDependencies`.
  - **Other options:**
    - `useInstallation: { fromMachine } | { fromPath }`;
    - `download: { reporter, timeout }`;
    - `desktopPlatform`;
    - top-level `coverage: { include, exclude, reporter, includeAll, output }`.
- **[VERIFIED · High] Command-line flags** (E12): `--label`, `--code-version` (overrides the version), `--install-extensions`, `--coverage`, `--grep`, `--bail`, `--list-configuration`, `--timeout`, `--reporter`, …
- **[VERIFIED · High] Arguments always added by `runTests`** (`@vscode/test-electron/out/runTest.js` 3.1.0; upstream `lib/runTest.ts` on `main` 2026-11-29 still adds them):
  - `--no-sandbox`, `--disable-gpu-sandbox`, `--disable-updates`, `--skip-welcome`, `--skip-release-notes`, `--no-cached-data`, **`--disable-workspace-trust`**, plus the `--extensionTestsPath` and `--extensionDevelopmentPath` arguments.
  - Unless set explicitly or `reuseMachineInstall` is used: `--extensions-dir=<root>/.vscode-test/extensions` and `--user-data-dir=<root>/.vscode-test/user-data`.
- **[VERIFIED · High] Version inference.** When `version` is omitted, test-electron picks the newest stable release that satisfies `engines.vscode`. For `^1.94.0` that is the latest stable. To test the floor, pin `version: '1.94.0'` (test-electron changelog 2.3.0; `fetchTargetInferredVersion`).

### 14.2 Isolation hazards specific to this project

- **[VERIFIED (source code) · High; not executed end to end] Real login-shell variables leak into test windows.**
  - test-electron starts VS Code directly, not through the `code` launcher, so `VSCODE_CLI` is not set.
  - On macOS and Linux, VS Code therefore **resolves the developer's login shell** and puts that environment above `process.env` (section 10).
  - Any `CLAUDE_CONFIG_DIR` exported from the developer's shell profile could reach the test extension host and override the test's own `env`.
  - **Mitigation:** add `--force-disable-user-env` to `launchArgs`, and set `env.CLAUDE_CONFIG_DIR` explicitly to a temporary folder.
- **[INFERRED · High] Keep the official extension out of local runs.** Never install `anthropic.claude-code` into local test runs. Its startup activation would run `claude` processes, and the brief notes that on macOS the default Keychain item can be found regardless of `HOME`.
- **[VERIFIED · High] Restricted Mode cannot be tested with the stock runner.**
  - Because `runTests` always passes `--disable-workspace-trust`, the testing doc's sample `untrustedWorkspaceTests` configuration (which only isolates `--user-data-dir`) will still run trusted.
  - Restricted Mode tests need a custom launcher that spawns the VS Code executable without that flag. On 1.94 they also need `"security.workspace.trust.startupPrompt": "never"` in the test user's `settings.json` **[INFERRED · Medium]**.
  - This conflicts with the doc **[VERIFIED from source; doc conflict]**.

### 14.3 Platform behaviour and CI

- **[VERIFIED · High] macOS.**
  - Tests open a real window; no virtual display is needed.
  - The doc warns about the error "Running extension tests from the command line is currently only supported if no other instance of Code is running".
  - That check runs only when the new process connects to an existing instance's IPC handle. The handle is derived from `userDataPath` and the version (`mainIPCHandle` in the 1.148 `mainImpl.js`).
  - With the test runner's isolated `--user-data-dir`, tests should run while the developer's VS Code is open. **[INFERRED · Medium, not executed here]**
- **[VERIFIED · High] Headless Linux** ([CI doc](https://code.visualstudio.com/api/working-with-extensions/continuous-integration)):
  - GitHub Actions: `xvfb-run -a npm test`.
  - Azure Pipelines: start `/usr/bin/Xvfb :99 -screen 0 1024x768x24 &` and set `DISPLAY=:99.0`.
  - Windows and macOS runners run the tests directly.
- **[VERIFIED · High] Download size.** The VS Code 1.94.0 macOS arm64 archive is 132,415,270 bytes (HTTP HEAD, E2). Cache `.vscode-test/` per version in CI. vsce excludes `**/.vscode-test/**` from packages by default.
- **[VERIFIED · High] Debugging in a clean environment.** `--profile-temp` gives a clean temporary profile when debugging, and `--disable-extensions` disables everything except the extension under test (testing doc).

**Suggested `.vscode-test.mjs`** (sketch, original to this document; untested here):

```js
import { defineConfig } from '@vscode/test-cli';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratchConfig = mkdtempSync(join(tmpdir(), 'awm-test-cfg-'));
const common = {
  files: 'out/test/e2e/**/*.test.js',
  workspaceFolder: './tests/fixtures/workspace-a',
  mocha: { ui: 'tdd', timeout: 20000 },
  launchArgs: ['--disable-extensions', '--force-disable-user-env'],
  env: { CLAUDE_CONFIG_DIR: scratchConfig, CLAUDECODE: '' },
};
export default defineConfig([
  { label: 'floor', version: '1.94.0', ...common },
  { label: 'stable', version: 'stable', ...common },
]);
```

**CI matrix** (sketch):

- **Jobs:** `{ macos-latest, windows-latest, ubuntu-latest } × { floor, stable }`.
- **Node:** 22.
- **Steps:** `npm ci`, then `npm run verify`, then `npm run test:e2e` (prefixed with `xvfb-run -a` on Linux).
- **Packaging check:** run `vsce package --no-dependencies` and **fail if the output contains `WARNING`**, because non-interactive vsce never stops on warnings (E6).
- **Localization smoke test:** run the extension in the pseudo-locale.
  - Generate `qps-ploc` bundles with `@vscode/l10n-dev generate-pseudo`.
  - Set `installExtensions: ['MS-CEINTL.vscode-language-pack-qps-ploc']` and `launchArgs: ['--locale=qps-ploc']`.
  - This setup is **[INFERRED · Medium]**. Whether `--disable-extensions` disables the language pack is an open question.

---

## 15. Packaging and publishing

### 15.1 vsce 4.1.1 checks observed locally (E5)

| Probe                                                | Result                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| README image `http://…png`                           | ERROR "Images in README.md must come from an HTTPS source"                                 |
| README image `https://example.com/a.svg`             | ERROR "SVGs are restricted in README.md; please use other file image formats, such as PNG" |
| README badge `https://img.shields.io/…svg`           | OK (approved badge host)                                                                   |
| `"icon": "icon.svg"`                                 | ERROR "SVGs can't be used as icons"                                                        |
| README still contains template text                  | ERROR "It seems the README.md still contains template text"                                |
| Relative image with a non-GitHub/GitLab `repository` | ERROR "Couldn't detect the repository … use --baseContentUrl and --baseImagesUrl"          |
| `.env` included                                      | ERROR ".env files should not be packaged" (secretlint)                                     |
| Both `.vscodeignore` and `files`                     | ERROR "VSCE does not support combining both strategies"                                    |
| `"pricing": "Paid"`                                  | ERROR "Pricing can only be "Free" or "Trial""                                              |
| `@types/vscode` 1.95.0 with `engines` `^1.94.0`      | ERROR "@types/vscode 1.95.0 greater than engines.vscode ^1.94.0"                           |
| `"activationEvents": ["*"]` (non-TTY)                | WARNING, then the package is built (E6)                                                    |
| Unknown category `"Accounts"`, or 35 keywords        | Package built (vsce does not validate either)                                              |
| `--pre-release` with `^1.94.0`                       | Package built (requires engines ≥ 1.63)                                                    |

Other rules from the vsce source:

- **[VERIFIED · High]** It warns when `repository` is missing, and blocks the publisher `vscode-samples`.
- **[VERIFIED · High]** It does not check icon pixel size; it only requires that the icon exists and is not SVG.
- **[VERIFIED · High]** The publishing doc requires an icon of "a PNG file of at least 128x128px". The manifest doc says "at least 128x128 pixels (256x256 for Retina screens)".

### 15.2 Manifest presentation fields

- **[VERIFIED · High] `categories`.**
  - VS Code's own list, identical in 1.94 and 1.148 (E8): `AI, Azure, Chat, Data Science, Debuggers, Extension Packs, Education, Formatters, Keymaps, Language Packs, Linters, Machine Learning, Notebooks, Programming Languages, SCM Providers, Snippets, Testing, Themes, Visualization, Other`.
  - The [manifest doc](https://code.visualstudio.com/api/references/extension-manifest) still omits `AI`, `Azure` and `Chat`.
  - `Language Packs` is reserved for display-language extensions.
  - The official Claude extension uses `["AI", "Chat"]`.
- **[VERIFIED · High] `keywords`.** "This list is currently limited to 30 keywords." The Marketplace rejects packages with "You exceeded the number of allowed tags of 30".
  - vsce adds generated tags to the user's keywords, for example `__sponsor_extension` or tags derived from the description, which use up some of the 30 places.
- **[VERIFIED · High] `pricing`** must be `Free` or `Trial` (case-sensitive; needs vsce ≥ 2.10.0). The other presentation fields:
  - `preview: true`: shows a Preview flag.
  - `galleryBanner: { color, theme: 'dark' | 'light' }`.
  - `qna`: `'marketplace'` (the default), a URL, or `false`.
  - `markdown`: `'github'` or `'standard'`.
  - `sponsor: { url }` (vsce ≥ 2.9.1).
  - `badges[]` must use HTTPS. SVG badges are allowed only from the approved hosts: `img.shields.io`, `badgen.net`, `github.com` (workflows only), `dev.azure.com`, `vsmarketplacebadges.dev`, `codecov.io`, …
  - `bugs`, `homepage`, `repository` and `license` feed the Marketplace "Resources" links. With a `LICENSE` file, use `"license": "SEE LICENSE IN <file>"`, or an SPDX ID.
- **[VERIFIED · High] Pre-release versions** (`vsce package|publish --pre-release`, VS Code ≥ 1.63):
  - Versions must be `major.minor.patch`. Semver pre-release tags are not supported.
  - Pre-release and release builds need different versions.
  - Recommended: an even minor for releases and an odd minor for pre-releases.
- **[VERIFIED · High] Uniqueness.** `name` and `displayName` must each be unique on the Marketplace. The publisher ID cannot be changed after it is created.

### 15.3 Files, scanning and integrity

- **[VERIFIED · High] Choosing files.**
  - Use either `.vscodeignore` (glob patterns; an allow-list with `**` followed by `!` re-includes works) **or** the `files` field.
  - Built-in default ignores include `package-lock.json`, `.editorconfig`, `.prettierrc*`, `.github`, `**/.git/**`, `**/*.vsix`, `**/.vscode-test/**`, ….
  - `vsce ls` prints the file list and warns when neither strategy is configured.
- **[VERIFIED · High] Marketplace protections** ([runtime security doc](https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security)):
  - malware scanning on every version;
  - dynamic detection in a sandbox;
  - monitoring for unusual usage;
  - **name-squatting protection** against official publishers and popular extensions;
  - a block list (blocked extensions are uninstalled automatically);
  - **signing of every package**, verified at install;
  - **secret scanning**, which blocks publishing.
- **[VERIFIED · High] Publisher trust dialog.** Since VS Code **1.97**, installing a third-party publisher's extension for the first time shows a "trust this publisher" dialog. Installs from the command line do not mark the publisher as trusted.
- **[REPORTED · High] Impersonation.** Names "easily mistaken for a popular publisher are automatically prevented", and copycat repository links or logos are under review ([Security and Trust blog, 2025-06-11](https://developer.microsoft.com/blog/security-and-trust-in-visual-studio-marketplace/)).
- **[REPORTED · Medium] Brand names.** The Azure DevOps publishing page (for Azure DevOps extensions, not VS Code ones) says "Don't use brand names in the name of your extension". We already avoid "Claude" in `name` and `displayName`; mentioning it in keywords and descriptions is a separate, lower-risk choice.

### 15.4 Publisher, verification and authentication

- **[VERIFIED · High] Creating a publisher.** Create it at `https://marketplace.visualstudio.com/manage`.
- **[VERIFIED · High] Verification** needs:
  - **at least one extension on the Marketplace for 6 months**;
  - a domain registered **at least 6 months ago**, that is not a subdomain, serves HTTPS and answers HEAD with 200;
  - a DNS TXT record;
  - a review of up to 5 business days.

  Changing the publisher display name revokes the badge.

- **[VERIFIED · High] Recommended authentication** ([publishing doc](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#secure-automated-publishing-to-visual-studio-marketplace)):
  - **GitHub Actions Trusted Publishing:**
    - Create a policy on the publisher's Trusted Publishing page with the repository owner, repository, workflow file and an optional environment.
    - The job needs `permissions: id-token: write`; it then runs `npx @vscode/vsce publish --oidc`.
    - The Marketplace credential lasts 15 minutes. Each GitHub OIDC token can be exchanged once.
    - Private repositories must run the workflow within 48 hours of creating the policy.
  - **Azure Pipelines with Microsoft Entra ID** (workload identity federation): `vsce publish --azure-credential`, vsce ≥ 2.26.1.
  - Other CI providers are not supported.
- **[REPORTED · High] Trusted Publishing announcement.**
  - It was announced on 2026-10-28 ([blog](https://developer.microsoft.com/blog/trusted-publishing-visual-studio-marketplace/)), and the announcement says "Existing PAT-based publishing continues to work".
  - vsce gained `--oidc` in **4.0.0** (#1291, 2026-09-14). The flag became visible in `--help` in 4.1.0 (#1348). vsce 4 requires Node ≥ 22 (#1308).
- **[VERIFIED vs REPORTED · conflict] When global PATs stop working.**
  - The VS Code publishing doc says: "On December 1, 2026, global Personal Access Tokens (PATs) in Azure DevOps are retired."
  - The Azure DevOps post ([retirement of global PATs](https://devblogs.microsoft.com/devops/retirement-of-global-personal-access-tokens-in-azure-devops/), published 2025-12-12) disagrees:
    - Update 03/05 cancelled the March 15 block on creating new tokens.
    - Update 10/23: "This retirement has been postponed to avoid disruption during the December holiday season", and the post now lists **2027-01-27** as the date tokens stop working.
  - Classic PAT publishing still needs an "All accessible organizations" token with the **Marketplace (Manage)** scope.
  - The CI doc page still shows a `VSCE_PAT` recipe, which is out of date.
- **[REPORTED · High] Open VSX.** For Cursor, and plausibly Windsurf and VSCodium, publish to Open VSX. That is a separate registry with its own namespace and token; out of scope here.
- **[VERIFIED · Medium] Name availability** (E10, read-only Marketplace queries):
  - `intshar.agent-workspace-manager` returns "not found".
  - No exact `displayName` "Agent Workspace Manager" appears in the top 100 search results.
  - The niche is crowded: 12 or more "Claude account switcher" listings.

---

## 16. Local experiment log

All commands ran on macOS 26.5 arm64 with Node 24.11.1. `$SCRATCH` is defined in section 0, and output files live there.

| ID  | What                            | Exact command(s)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Key output                                                                                                                                          |
| --- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | API minimum versions            | `curl -sS -L "https://registry.npmjs.org/@types/vscode/-/vscode-$v.tgz" \| tar -xzOf - vscode/index.d.ts > $SCRATCH/types/d/$v.d.ts` for every `1.x.0` from 1.30.0 to 1.146.0; then `node $SCRATCH/scripts/apimin.js $SCRATCH/types/d $SCRATCH/scripts/checks.json`                                                                                                                                                                                                                                                                                                                                                                    | `$SCRATCH/types/apimin-result.txt` (sections 4 to 13). The 1.94.0 typings match the repository's `node_modules/@types/vscode` byte for byte (`cmp`) |
| E2  | Runtime versions                | `env -i HOME=$SCRATCH/home ELECTRON_RUN_AS_NODE=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Code" -p 'JSON.stringify({node:process.versions.node,electron:process.versions.electron,chrome:process.versions.chrome,modules:process.versions.modules})'`; the same with `"$SCRATCH/vscode-1.94.0/Visual Studio Code.app/Contents/MacOS/Electron"`, which was downloaded with `curl -L https://update.code.visualstudio.com/1.94.0/darwin-arm64/stable` (HEAD shows `Content-Length: 132415270`)                                                                                                                              | 1.148: 24.22.1 / 43.8.10 / 150.0.7871.250 / 148. 1.94: 20.16.0 / 30.5.1 / 124.0.6367.243 / 123                                                      |
| E3  | JavaScript features at runtime  | the same binaries with `-p 'typeof Promise.withResolvers'` (also `Object.groupBy`, `Set.prototype.union`) and `-e 'new Function("{ using x = null; }")'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Built-ins are present on both. `using`: SyntaxError on 1.94, supported on 1.148                                                                     |
| E4  | esbuild lowering                | `node_modules/.bin/esbuild in.ts --bundle --platform=node --format=cjs --external:vscode [--target=node20]` (esbuild 0.28.2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `using` is kept without a target and rewritten with `node20`. No runtime polyfills                                                                  |
| E5  | vsce rules                      | `bash $SCRATCH/scripts/vsce-variants.sh $SCRATCH/vsce-exp` (vsce 4.1.1; each variant runs `vsce package --no-dependencies < /dev/null`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Table in 15.1                                                                                                                                       |
| E6  | vsce prompt behaviour in CI     | `vsce package --no-dependencies < /dev/null` with `"activationEvents":["*"]`; source `@vscode/vsce/out/util.js` `read()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Warning printed, then DONE. `read()` returns `'y'` when stdout is not a TTY                                                                         |
| E7  | String extraction               | `node node_modules/@vscode/l10n-dev/dist/cli.js export --outDir ./out ./src` on a five-call sample                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 4 strings extracted, the dynamic key skipped, `message/comment` key format                                                                          |
| E8  | Shipped-code inspection         | `node $SCRATCH/scripts/grepb.js <file> '<needle>'` on `…/out/vs/workbench/workbench.desktop.main.js`, `…/out/vs/workbench/api/node/extensionHostProcess.js`, `…/out/mainImpl.js` (1.148) and `…/out/main.js` (1.94). Needles: categories list, `extensionPoint:"viewsWelcome"`, `featuredFor:{`, `openOnInstall`, `id:"vscode.openFolder"`, `ALLOWED_BACKGROUND_COLORS`, `environmentVariableCollectionsV2`, `strictEnv`, `allowInUntrustedWorkspace`, `requestWorkspaceTrust({message`, `environmentChangesRelaunch`, `getExtensionStateRaw(`, `globalStorageHome:`, `force-disable-user-env`, `mainIPCHandle`, codicon registrations | Sections 3 to 14                                                                                                                                    |
| E9  | Localized messages lookup       | `node -e '…'` over `/Applications/Visual Studio Code.app/Contents/Resources/app/out/nls.messages.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Configuration write errors and setting warnings (section 8)                                                                                         |
| E10 | Marketplace queries (read-only) | `vsce search "language pack"`, `vsce search "arabic language pack"`, `vsce show Arabic-language.vscode-ar`, `vsce show intshar.agent-workspace-manager`, `vsce search "Agent Workspace Manager" --json`, `vsce search "claude account"`                                                                                                                                                                                                                                                                                                                                                                                                | Sections 5.2 and 15.4                                                                                                                               |
| E11 | Product and manifest identity   | `node -p "require('<App>/Contents/Resources/app/product.json').nameLong"` for VS Code and Cursor; `node -e` over `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/package.json` (engines, capabilities, categories, `extensionKind`, setting scopes)                                                                                                                                                                                                                                                                                                                                                                   | Sections 6 to 8                                                                                                                                     |
| E12 | test-cli options                | `node node_modules/@vscode/test-cli/out/bin.mjs --help` (run from `$SCRATCH`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Section 14                                                                                                                                          |
| E13 | Source at tags                  | `curl https://raw.githubusercontent.com/microsoft/vscode/1.94.0/<path>` for `nls.js`, `extHostLocalizationService.ts`, `extensionsScannerService.ts`, `cachedExtensionScanner.ts`, `localProcessExtensionHost.ts`, `extensionManifestPropertiesService.ts`, `viewsExtensionPoint.ts`, `terminalProcessManager.ts`, `shellEnv.ts`, `globals.ts`, `launchMainService.ts`, `windowsMainService.ts`                                                                                                                                                                                                                                        | Sections 5 to 10                                                                                                                                    |
| E14 | Official extension identifiers  | `node -e` counting and locating `environmentVariableCollection`, `CLAUDE_CONFIG_DIR`, `ide` and `.lock` in `~/.vscode/extensions/anthropic.claude-code-2.1.334-darwin-arm64/extension.js` (read-only; behaviour described, nothing copied)                                                                                                                                                                                                                                                                                                                                                                                             | Sections 9 and 10                                                                                                                                   |

---

## 17. Source index

**VS Code documentation** (vscode-docs at commit `706adf1`, 2026-12-02):

- References:
  - <https://code.visualstudio.com/api/references/activation-events>
  - <https://code.visualstudio.com/api/references/contribution-points>
  - <https://code.visualstudio.com/api/references/extension-manifest>
  - <https://code.visualstudio.com/api/references/when-clause-contexts>
  - <https://code.visualstudio.com/api/references/commands>
  - <https://code.visualstudio.com/api/references/icons-in-labels>
  - <https://code.visualstudio.com/api/references/theme-color>
- Extension guides:
  - <https://code.visualstudio.com/api/extension-guides/tree-view>
  - <https://code.visualstudio.com/api/extension-guides/workspace-trust>
  - <https://code.visualstudio.com/api/extension-guides/virtual-workspaces>
- Working with extensions:
  - <https://code.visualstudio.com/api/working-with-extensions/testing-extension>
  - <https://code.visualstudio.com/api/working-with-extensions/continuous-integration>
  - <https://code.visualstudio.com/api/working-with-extensions/publishing-extension>
  - <https://code.visualstudio.com/api/working-with-extensions/bundling-extension>
- UX guidelines:
  - <https://code.visualstudio.com/api/ux-guidelines/overview> and the pages for views, status-bar, notifications, quick-picks, walkthroughs, activity-bar, settings and context-menus
- Advanced topics and capabilities:
  - <https://code.visualstudio.com/api/advanced-topics/extension-host>
  - <https://code.visualstudio.com/api/advanced-topics/remote-extensions>
  - <https://code.visualstudio.com/api/extension-capabilities/common-capabilities>
- User docs:
  - <https://code.visualstudio.com/docs/configure/locales>
  - <https://code.visualstudio.com/docs/configure/settings-sync>
  - <https://code.visualstudio.com/docs/configure/profiles>
  - <https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security>
  - <https://code.visualstudio.com/docs/editing/workspaces/workspace-trust>
  - <https://code.visualstudio.com/docs/terminal/shell-integration>
- Release notes: <https://code.visualstudio.com/updates/v1_109>, <https://code.visualstudio.com/updates/v1_126>

**VS Code source** (tag `1.94.0` unless noted):

- `src/vs/base/node/nls.js`
- `src/vs/workbench/api/common/extHostLocalizationService.ts`
- `src/vs/platform/extensionManagement/common/extensionsScannerService.ts`
- `src/vs/workbench/services/extensions/electron-sandbox/{localProcessExtensionHost,cachedExtensionScanner}.ts`
- `src/vs/workbench/services/extensions/common/extensionManifestPropertiesService.ts`
- `src/vs/workbench/api/browser/viewsExtensionPoint.ts`
- `src/vs/workbench/contrib/terminal/browser/terminalProcessManager.ts`
- `src/vs/platform/shell/node/shellEnv.ts`
- `src/vs/base/parts/sandbox/electron-sandbox/globals.ts`
- `src/vs/platform/launch/electron-main/launchMainService.ts`
- `src/vs/platform/windows/electron-main/windowsMainService.ts`
- `main`: `src/vs/platform/storage/common/storage.ts`, `src/vscode-dts/vscode.proposed.extensionsAny.d.ts`, `src/vs/base/node/nls.ts`

**Tooling** (read from the repository's `node_modules`):

- `@vscode/vsce` 4.1.1: README, `out/package.js`, `out/validation.js`, `out/util.js`
- vsce releases v4.0.0 and v4.1.0 (`gh release view -R microsoft/vscode-vsce`)
- `@vscode/test-cli` 0.0.15: README, `out/config.d.cts`
- `@vscode/test-electron` 3.1.0: README, CHANGELOG, `out/runTest.js`, `out/util.js`, `out/download.js`
- `@vscode/l10n-dev` 0.0.35: README
- [l10n-sample](https://github.com/microsoft/vscode-extension-samples/tree/main/l10n-sample)

**Microsoft blogs and Learn**:

- <https://devblogs.microsoft.com/devops/retirement-of-global-personal-access-tokens-in-azure-devops/>
- <https://developer.microsoft.com/blog/trusted-publishing-visual-studio-marketplace/>
- <https://developer.microsoft.com/blog/security-and-trust-in-visual-studio-marketplace/>
- <https://learn.microsoft.com/azure/devops/extend/publish/overview#publish-with-oidc-trusted-publishing>

**Issues and forums**:

- microsoft/vscode #11770, #86667, #4994, #246116, #273696, #145307
- microsoft/vscode-loc #1866, #1946, #2185
- coder/vscode-coder #696
- [Cursor forum: transition to Open VSX](https://forum.cursor.com/t/extension-marketplace-changes-transition-to-openvsx/109138)
- [VS Code accessibility guidelines wiki](https://github.com/microsoft/vscode/wiki/Accessibility-Guidelines)

---

## 18. Design implications for Agent Workspace Manager

1. **Build and engine**
   - Keep `^1.94.0` with `@types/vscode` pinned to 1.94.x; vsce blocks newer typings.
   - Bundle with esbuild using `target: 'node20'`, `format: 'cjs'`, `platform: 'node'`, `external: ['vscode']`.
   - Type-check with `@types/node` 20.
   - Do not use ES2024 built-ins on code paths that might run on a remote server without a feature check.
   - Tooling and CI need Node 22 or newer.
   - Feature-detect newer APIs such as `QuickPick.prompt` and `TerminalState.shell` instead of raising the floor.
2. **Activation**
   - Use `onStartupFinished` only. Never `*`.
   - Rely on implicit activation for commands, views and the walkthrough.
   - Keep `activate()` light.
   - Make no assumption about activation order relative to `anthropic.claude-code`.
3. **Native UI layout**
   - One Activity Bar container with a custom single-colour SVG. Do not reuse the `account` codicon, which would duplicate the Accounts item.
   - Two tree views: Accounts and Workspaces/History.
   - Encode item state as `contextValue` facets matched with `=~` when-clauses, with at most three inline actions per item.
   - Use `viewsWelcome` (no `group`) for first-run and empty states.
   - Use `TreeView.message` for Restricted Mode and remote notices.
   - Use `TreeView.badge` only for "attention needed" counts.
4. **Status bar**
   - One left-aligned item, `$(account) <label>`, with `name`, a full-sentence `accessibilityInformation`, and a Markdown tooltip.
   - Clicking it runs a `Command` with arguments that opens a QuickPick.
   - Use `warningBackground` only for a broken binding, such as a bound folder that no longer exists.
5. **Interaction patterns**
   - Account pickers: `createQuickPick` with separators, `iconPath` and item buttons.
   - Labels and paths: InputBox with `InputBoxValidationMessage` severities.
   - Switch, unbind and remove: a **modal** `showWarningMessage` with `detail`, and only when the user started the action. Never switch automatically.
   - Long operations: progress shown in our view (`{ viewId }`).
   - Logging: a `LogOutputChannel` that redacts sensitive values.
   - Onboarding: one walkthrough of at most five steps, using our own SVG and Markdown media with `altText`. Remember that it opens automatically on install.
6. **Per-window binding options**, in order of how cleanly they fit the "deliberate, never silent" rule:
   - **(a) Terminals.**
     - Use the workspace-persistent `environmentVariableCollection` to set `CLAUDE_CONFIG_DIR` (with a `description`) for every terminal in the bound workspace.
     - One-off terminals for a different account need `strictEnv: true`, because collections override `TerminalOptions.env`. Alternatively, do not use a collection at all.
     - Use `isTransient: true` so old-account processes are not restored after a reload.
     - Untouched terminals relaunch automatically when the binding changes.
   - **(b) The official extension.**
     - Offer "Reopen this folder in a new window as account X", implemented by spawning `<env.appRoot>/bin/code` (or `bin/cursor`) with `--new-window <folder>` and `CLAUDE_CONFIG_DIR` in the child's environment.
     - This is the only route that sets the official extension's `process.env` without hacks.
     - It must be validated in Phase 01 (open questions 1 and 2).
   - **(c) Writing `claudeCode.environmentVariables`.** That setting is `machine`-scoped, so a write is global to every window on the machine. Do it only after explicit modal consent with clear wording, and never as a per-workspace mechanism; that is impossible anyway.
   - **(d) Never mutate the shared extension-host `process.env`.** It is unsupported, depends on timing, and changes other extensions silently.
7. **Workspace Trust**
   - Declare `untrustedWorkspaces: { supported: "limited", description: "%…%", restrictedConfigurations: [...] }`. List every non-`machine` setting that affects execution under `restrictedConfigurations`.
   - In Restricted Mode, keep the account and registry views read-only. Disable launching Claude, terminals and resume, and show a `workbench.trust.manage` link.
   - Check `workspace.isTrusted` at every execution point, because commands remain callable even when hidden.
   - Expect VS Code's own trust prompt whenever we create a terminal in an untrusted folder.
8. **Settings policy**
   - Every path or executable setting uses `scope: "machine"`, which is not synced and cannot be set by a workspace.
   - Never put account paths in synced settings. Use `ignoreSync` for any other local-only values.
   - Always pass an explicit `ConfigurationTarget`, because the default writes to Workspace.
   - Use `inspect()` to show where `claudeCode.environmentVariables` sets `CLAUDE_CONFIG_DIR` (Global vs Remote) and warn about conflicts rather than silently overriding.
9. **State**
   - Never call `setKeysForSync` for paths.
   - Keep state under 512 KB per extension.
   - Decide, together with the profiles research, whether the canonical account registry lives in profile-scoped `globalState` / `globalStorageUri` or in a profile-independent local file. Profiles currently hide `globalState` between profiles.
   - Store workspace bindings keyed by workspace URI.
10. **Remote, web and forks**
    - Keep `extensionKind: ["workspace"]`, which matches the official extension.
    - Show a "this registry belongs to remote host X" notice based on `env.remoteName`.
    - No web build.
    - Detect forks by `appName` and `uriScheme` for diagnostics and to choose the launcher name. Plan an Open VSX release for Cursor and Windsurf users.
11. **Localization**
    - Route all code strings through `vscode.l10n.t` with literal keys and translator comments, and all manifest strings through `%key%`.
    - Ship `package.nls.ar.json` and `l10n/bundle.l10n.ar.json`.
    - The README must say that Arabic UI requires an Arabic language pack (only a community pack exists).
    - Product decision: optionally add an in-extension language override through `@vscode/l10n`. Manifest strings would still stay English.
    - Isolate left-to-right runs in Arabic strings, and assume no RTL layout.
    - Run a pseudo-locale smoke test in CI.
12. **Testing**
    - Unit-test pure logic with vitest.
    - Integration tests use `@vscode/test-cli` with a `floor` (1.94.0) and `stable` matrix across macOS, Windows and Linux (Linux under `xvfb-run`).
    - Always pass `--force-disable-user-env` and `--disable-extensions`, and set `CLAUDE_CONFIG_DIR` explicitly to a temporary folder.
    - Never install the official Claude extension in local runs.
    - Restricted Mode needs a custom launcher, because `runTests` forces `--disable-workspace-trust`.
13. **Publishing**
    - GitHub Actions Trusted Publishing (`vsce publish --oidc`, vsce ≥ 4.0.0) from the start, with no PAT stored anywhere.
    - Treat any vsce `WARNING` as a CI failure.
    - README images: HTTPS PNG only.
    - Icon: a 256x256 PNG.
    - `pricing: "Free"`.
    - Categories chosen from the shipped list, for example `["AI", "Other"]` (product decision).
    - Keep keywords at 20 or fewer to leave room for generated tags.
    - Pre-releases on odd minor versions.
    - Apply for publisher verification once the 6-month conditions are met.
    - Keep "Claude" out of `name` and `displayName`; name-squatting checks and impersonation policy apply.
14. **Privacy**
    - No telemetry.
    - No URI handler.
    - No credential APIs (`secrets`, `authentication`).
    - Logs are local and redacted.

---

## 19. Open questions

1. **Does a CLI-launched window keep its account?** When the extension spawns `code --new-window <folder>` with `CLAUDE_CONFIG_DIR=X`, does that window's extension host, and so the official extension, reliably see `X`? Does it survive Reload Window and a full app restart (window restore)? How do Windows `code.cmd`, Cursor's `bin/cursor` and launching from the integrated terminal (`TERM_PROGRAM=vscode`) behave? This needs a Phase 01 GUI experiment against an isolated `--user-data-dir` instance, with the user's consent.
2. **IDE integration across config folders** (for the CLI-integration research). Does the `claude` CLI look for IDE lock files only under `<its CLAUDE_CONFIG_DIR>/ide/`? If so, a terminal session whose config folder differs from the window's extension-host config folder would not connect to the IDE. That would argue for binding the window environment and the terminal environment together.
3. **Which date applies to global PATs**, 2026-12-01 (VS Code docs) or 2027-01-27 (Azure DevOps blog update)? Can a brand-new extension's **first** publish go through Trusted Publishing, or does it need one manual upload or PAT publish?
4. **Trust revocation.** When trust is revoked during a session, does `workspace.isTrusted` flip to `false` in a running extension host, or is a reload needed? There is no revocation event in the API.
5. **Restricted Mode test harness.** Does a custom launcher without `--disable-workspace-trust` plus `startupPrompt: never` give deterministic Restricted Mode tests on 1.94 and on the current stable release?
6. **Language-pack test setup.** Does `--disable-extensions` disable a language pack installed through `installExtensions` (affecting `qps-ploc` and `ar` locale tests)? Is the community Arabic pack acceptable to recommend in our README?
7. **Arabic override.** Should Agent Workspace Manager offer its own Arabic override when no Arabic pack is installed? That gives a partly Arabic UI with English command titles; it is a product and UX decision.
8. **Profiles** (for the profiles research). Where should the canonical account registry live so that switching VS Code profile never "loses" accounts? Is `workspaceState` truly shared across profiles?
9. **`inspect()` in remote windows.** How does it report values from remote settings? Is there a way to tell a value set in Remote settings from one set in User settings, so our conflict warnings are accurate?
10. **Category choice.** Will the Marketplace accept `AI` for an account and workspace manager, and does it affect discoverability or review? Product call: `["AI", "Other"]` vs `["Other"]`.
11. **Windsurf and other forks.** What are the exact `env.appName` and `uriScheme` values and the launcher name (`bin/windsurf`?)? Unverified locally.
12. **`environmentChangesRelaunch` with interacted terminals.** When the binding changes while a terminal running `claude` has been interacted with, what does VS Code show (stale-environment indicator), and should we warn before changing the collection?
13. **Activation order.** Is there any supported way to know whether the official extension has already spawned processes with an old environment, so that a switch can warn about "sessions still running under account Y"? `extensions.getExtension(...).isActive` only says it is active.
