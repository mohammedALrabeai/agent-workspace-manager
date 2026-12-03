/**
 * Scriptable fake of the `vscode` module for vitest (aliased in vitest.config.ts).
 * It implements only what the extension uses; tests drive it through `fake` (state + answer queues).
 * Real extension-host behaviour is covered separately by the @vscode/test-cli end-to-end suite.
 */

type Listener<T> = (e: T) => unknown;

export class Disposable {
  constructor(private readonly fn: () => void = () => undefined) {}
  static from(...items: Array<{ dispose(): unknown }>): Disposable {
    return new Disposable(() => items.forEach((i) => i.dispose()));
  }
  dispose(): void {
    this.fn();
  }
}

export class EventEmitter<T> {
  private listeners = new Set<Listener<T>>();
  event = (listener: Listener<T>): Disposable => {
    this.listeners.add(listener);
    return new Disposable(() => this.listeners.delete(listener));
  };
  fire(value: T): void {
    for (const l of [...this.listeners]) l(value);
  }
  dispose(): void {
    this.listeners.clear();
  }
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly fsPath: string,
    readonly path: string,
  ) {}
  static file(p: string): Uri {
    return new Uri('file', p, p.replace(/\\/g, '/'));
  }
  static parse(value: string): Uri {
    const m = /^([a-z][a-z0-9+.-]*):(.*)$/i.exec(value);
    return m ? new Uri(m[1] ?? 'file', m[2] ?? '', m[2] ?? '') : Uri.file(value);
  }
  static joinPath(base: Uri, ...parts: string[]): Uri {
    return Uri.file([base.fsPath, ...parts].join('/'));
  }
  with(change: { scheme?: string; path?: string }): Uri {
    return new Uri(
      change.scheme ?? this.scheme,
      change.path ?? this.fsPath,
      change.path ?? this.path,
    );
  }
  toString(): string {
    return `${this.scheme}://${this.path}`;
  }
}

export class ThemeIcon {
  constructor(
    readonly id: string,
    readonly color?: ThemeColor,
  ) {}
}
export class ThemeColor {
  constructor(readonly id: string) {}
}
export class MarkdownString {
  value: string;
  isTrusted?: boolean | { enabledCommands: string[] };
  supportThemeIcons?: boolean;
  supportHtml?: boolean;
  constructor(value = '', supportThemeIcons = false) {
    this.value = value;
    this.supportThemeIcons = supportThemeIcons;
  }
  appendMarkdown(v: string): this {
    this.value += v;
    return this;
  }
  appendText(v: string): this {
    this.value += v.replace(/[\\`*_{}[\]()#+\-.!]/g, '\\$&');
    return this;
  }
}

export enum TreeItemCollapsibleState {
  None = 0,
  Collapsed = 1,
  Expanded = 2,
}
export class TreeItem {
  label?: string | { label: string };
  id?: string;
  description?: string | boolean;
  tooltip?: string | MarkdownString;
  iconPath?: ThemeIcon | Uri;
  contextValue?: string;
  command?: { command: string; title: string; arguments?: unknown[] };
  resourceUri?: Uri;
  accessibilityInformation?: { label: string; role?: string };
  constructor(
    label: string | { label: string },
    public collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None,
  ) {
    this.label = label;
  }
}

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}
export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}
export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}
export enum ExtensionMode {
  Production = 1,
  Development = 2,
  Test = 3,
}

export enum UIKind {
  Desktop = 1,
  Web = 2,
}
export enum QuickPickItemKind {
  Separator = -1,
  Default = 0,
}
export enum ViewColumn {
  Active = -1,
  One = 1,
}
export enum EnvironmentVariableMutatorType {
  Replace = 1,
  Append = 2,
  Prepend = 3,
}
export enum TerminalExitReason {
  Unknown = 0,
  Shutdown = 1,
  Process = 2,
  User = 3,
  Extension = 4,
}

// ---------------------------------------------------------------------------------------------
// Scriptable state
// ---------------------------------------------------------------------------------------------

interface ScopedSetting {
  defaultValue?: unknown;
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
}

export interface FakeTerminal {
  name: string;
  options: Record<string, unknown>;
  sentText: string[];
  shown: boolean;
  disposed: boolean;
  exitStatus?: { code: number | undefined; reason: TerminalExitReason };
  show(preserveFocus?: boolean): void;
  sendText(text: string, addNewLine?: boolean): void;
  dispose(): void;
}

export interface EnvironmentVariableMutatorOptions {
  applyAtProcessCreation?: boolean;
  applyAtShellIntegration?: boolean;
}

class EnvCollection {
  readonly map = new Map<string, { value: string; type: EnvironmentVariableMutatorType }>();
  /** Mutator options passed to replace/append/prepend (undefined when none were given). */
  readonly options = new Map<string, EnvironmentVariableMutatorOptions | undefined>();
  persistent = true;
  description: string | MarkdownString | undefined;
  replace(variable: string, value: string, options?: EnvironmentVariableMutatorOptions): void {
    this.map.set(variable, { value, type: EnvironmentVariableMutatorType.Replace });
    this.options.set(variable, options);
  }
  append(variable: string, value: string, options?: EnvironmentVariableMutatorOptions): void {
    this.map.set(variable, { value, type: EnvironmentVariableMutatorType.Append });
    this.options.set(variable, options);
  }
  prepend(variable: string, value: string, options?: EnvironmentVariableMutatorOptions): void {
    this.map.set(variable, { value, type: EnvironmentVariableMutatorType.Prepend });
    this.options.set(variable, options);
  }
  get(variable: string): { value: string; type: EnvironmentVariableMutatorType } | undefined {
    return this.map.get(variable);
  }
  delete(variable: string): void {
    this.map.delete(variable);
    this.options.delete(variable);
  }
  clear(): void {
    this.map.clear();
    this.options.clear();
  }
  forEach(
    cb: (
      variable: string,
      mutator: { value: string; type: EnvironmentVariableMutatorType },
    ) => void,
  ): void {
    this.map.forEach((m, v) => cb(v, m));
  }
  getScoped(_scope: unknown): EnvCollection {
    return this;
  }
}

/** Record of a fake extension; extensionPath/extensionUri exist only when the test provides a path. */
export interface FakeExtension {
  id: string;
  isActive: boolean;
  packageJSON: Record<string, unknown>;
  extensionPath?: string;
  extensionUri?: Uri;
}

/**
 * Queued answer for a QuickPick of window.createQuickPick: press a button of one item instead of
 * accepting an item (see itemButtonPress).
 */
export interface ItemButtonPress {
  readonly kind: 'item-button-press';
  /** Chooses the item (among the quick pick's `items`) whose button is pressed. */
  readonly item: (item: unknown) => boolean;
  /** Chooses the button among that item's `buttons`. */
  readonly button: (button: unknown) => boolean;
}

export function itemButtonPress(
  item: (item: unknown) => boolean,
  button: (button: unknown) => boolean,
): ItemButtonPress {
  return { kind: 'item-button-press', item, button };
}

function isItemButtonPress(value: unknown): value is ItemButtonPress {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'item-button-press'
  );
}

function buttonsOf(item: unknown): readonly unknown[] {
  const buttons: unknown =
    typeof item === 'object' && item !== null ? (item as { buttons?: unknown }).buttons : undefined;
  return Array.isArray(buttons) ? (buttons as readonly unknown[]) : [];
}

/**
 * QuickPick created through window.createQuickPick. show() consumes the next queued answer (FIFO, shared
 * with show*Message/showQuickPick/showInputBox):
 *  - undefined: the pick is dismissed (onDidHide);
 *  - an ItemButtonPress: the chosen button of the chosen item is pressed (onDidTriggerItemButton); a
 *    button that cannot be found is reported as an empty object;
 *  - an array: those items are selected and accepted (canSelectMany);
 *  - anything else: that item is selected and accepted (onDidAccept).
 * hide() fires onDidHide like VS Code does; every instance is recorded in fake.state.quickPicks.
 */
export class FakeQuickPick<T = unknown> {
  title: string | undefined;
  placeholder: string | undefined;
  value = '';
  matchOnDescription = false;
  matchOnDetail = false;
  canSelectMany = false;
  ignoreFocusOut = false;
  busy = false;
  enabled = true;
  items: readonly T[] = [];
  activeItems: readonly T[] = [];
  selectedItems: readonly T[] = [];
  buttons: readonly unknown[] = [];
  shown = false;
  disposed = false;
  private readonly acceptEmitter = new EventEmitter<void>();
  private readonly hideEmitter = new EventEmitter<void>();
  private readonly itemButtonEmitter = new EventEmitter<{ button: unknown; item: T }>();
  private readonly valueEmitter = new EventEmitter<string>();
  private readonly activeEmitter = new EventEmitter<readonly T[]>();
  private readonly selectionEmitter = new EventEmitter<readonly T[]>();
  private readonly buttonEmitter = new EventEmitter<unknown>();
  readonly onDidAccept = this.acceptEmitter.event;
  readonly onDidHide = this.hideEmitter.event;
  readonly onDidTriggerItemButton = this.itemButtonEmitter.event;
  readonly onDidChangeValue = this.valueEmitter.event;
  readonly onDidChangeActive = this.activeEmitter.event;
  readonly onDidChangeSelection = this.selectionEmitter.event;
  readonly onDidTriggerButton = this.buttonEmitter.event;

  show(): void {
    this.shown = true;
    const answer = nextAnswer();
    if (answer === undefined) {
      this.hide();
      return;
    }
    if (isItemButtonPress(answer)) {
      const item = this.items.find((candidate) => answer.item(candidate));
      const button = buttonsOf(item).find((candidate) => answer.button(candidate)) ?? {};
      this.itemButtonEmitter.fire({ button, item: item as T });
      return;
    }
    this.selectedItems = Array.isArray(answer) ? (answer as T[]) : [answer as T];
    this.selectionEmitter.fire(this.selectedItems);
    this.acceptEmitter.fire();
  }

  hide(): void {
    this.hideEmitter.fire();
  }

  dispose(): void {
    this.disposed = true;
  }
}

/** Output channel created through window.createOutputChannel (show() calls record preserveFocus). */
export interface FakeOutputChannelRecord {
  name: string;
  options: unknown;
  shown: Array<boolean | undefined>;
  disposed: boolean;
}

function freshState() {
  return {
    settings: new Map<string, ScopedSetting>(),
    /** Per-folder settings: folder fsPath -> full key -> workspaceFolderValue (see fake.setFolderSetting). */
    folderSettings: new Map<string, Map<string, unknown>>(),
    settingWrites: [] as Array<{
      key: string;
      value: unknown;
      target: ConfigurationTarget;
      folder?: string;
    }>,
    failSettingWrites: false,
    workspaceFolders: undefined as Array<{ uri: Uri; name: string; index: number }> | undefined,
    workspaceFile: undefined as Uri | undefined,
    isTrusted: true,
    remoteName: undefined as string | undefined,
    uiKind: UIKind.Desktop,
    appName: 'Visual Studio Code',
    appHost: 'desktop',
    language: 'en',
    extensions: new Map<string, FakeExtension>(),
    outputChannels: [] as FakeOutputChannelRecord[],
    commands: new Map<string, (...args: unknown[]) => unknown>(),
    executedCommands: [] as Array<{ command: string; args: unknown[] }>,
    messages: [] as Array<{
      level: 'info' | 'warning' | 'error';
      message: string;
      items: string[];
      modal: boolean;
    }>,
    /** Queue of answers for show*Message, showQuickPick, showInputBox (FIFO). `undefined` = dismissed. */
    answers: [] as unknown[],
    terminals: [] as FakeTerminal[],
    /** Quick picks created through window.createQuickPick, in creation order. */
    quickPicks: [] as FakeQuickPick[],
    statusBarItems: [] as Array<Record<string, unknown>>,
    treeProviders: new Map<string, unknown>(),
    openedExternal: [] as string[],
    clipboard: '',
    outputLines: [] as string[],
    envCollection: new EnvCollection(),
  };
}

const DEFAULT_VSCODE_VERSION = '1.94.0';

/** `vscode.version` (live binding; change it with fake.setVersion, fake.reset restores the default). */
export let version = DEFAULT_VSCODE_VERSION;

export const fake = {
  state: freshState(),
  reset(): void {
    this.state = freshState();
    version = DEFAULT_VSCODE_VERSION;
    onDidChangeConfigurationEmitter.dispose();
    onDidGrantWorkspaceTrustEmitter.dispose();
    onDidChangeWorkspaceFoldersEmitter.dispose();
    onDidCloseTerminalEmitter.dispose();
    onDidChangeExtensionsEmitter.dispose();
  },
  setSetting(key: string, scoped: ScopedSetting): void {
    this.state.settings.set(key, scoped);
  },
  queueAnswers(...answers: unknown[]): void {
    this.state.answers.push(...answers);
  },
  setWorkspaceFolders(paths: string[] | undefined, workspaceFile?: string): void {
    this.state.workspaceFolders = paths?.map((p, index) => ({
      uri: Uri.file(p),
      name: p.split(/[\\/]/).pop() ?? p,
      index,
    }));
    this.state.workspaceFile = workspaceFile ? Uri.file(workspaceFile) : undefined;
  },
  installExtension(id: string, version: string, isActive = false, extensionPath?: string): void {
    this.state.extensions.set(id.toLowerCase(), {
      id,
      isActive,
      packageJSON: { version },
      ...(extensionPath === undefined
        ? {}
        : { extensionPath, extensionUri: Uri.file(extensionPath) }),
    });
  },
  /** Sets the workspaceFolderValue of `key` (full key) for one folder (fsPath), or removes it (undefined). */
  setFolderSetting(folder: string, key: string, value: unknown): void {
    const values = this.state.folderSettings.get(folder) ?? new Map<string, unknown>();
    if (value === undefined) values.delete(key);
    else values.set(key, value);
    this.state.folderSettings.set(folder, values);
  },
  setVersion(value: string): void {
    version = value;
  },
  /** Fires extensions.onDidChange (install, uninstall, enable, disable). */
  fireExtensionsChange(): void {
    onDidChangeExtensionsEmitter.fire();
  },
  fireWorkspaceFoldersChange(event: unknown = { added: [], removed: [] }): void {
    onDidChangeWorkspaceFoldersEmitter.fire(event);
  },
  /** Trusts the workspace and fires workspace.onDidGrantWorkspaceTrust. */
  grantWorkspaceTrust(): void {
    this.state.isTrusted = true;
    onDidGrantWorkspaceTrustEmitter.fire();
  },
  fireConfigurationChange(affected: string[]): void {
    onDidChangeConfigurationEmitter.fire({
      affectsConfiguration: (section: string) =>
        affected.some((a) => a === section || a.startsWith(`${section}.`)),
    });
  },
  closeTerminal(
    terminal: FakeTerminal,
    code: number | undefined,
    reason = TerminalExitReason.Process,
  ): void {
    terminal.exitStatus = { code, reason };
    onDidCloseTerminalEmitter.fire(terminal);
  },
};

function nextAnswer(): unknown {
  return fake.state.answers.length ? fake.state.answers.shift() : undefined;
}

const onDidChangeConfigurationEmitter = new EventEmitter<{
  affectsConfiguration(section: string): boolean;
}>();
const onDidGrantWorkspaceTrustEmitter = new EventEmitter<void>();
const onDidChangeWorkspaceFoldersEmitter = new EventEmitter<unknown>();
const onDidCloseTerminalEmitter = new EventEmitter<FakeTerminal>();
const onDidChangeExtensionsEmitter = new EventEmitter<void>();

// ---------------------------------------------------------------------------------------------
// API surface
// ---------------------------------------------------------------------------------------------

function format(message: string, args: unknown[]): string {
  return message.replace(/\{(\d+)\}/g, (_m, i: string) => String(args[Number(i)] ?? `{${i}}`));
}

export const l10n = {
  t(message: string | { message: string; args?: unknown[] }, ...args: unknown[]): string {
    if (typeof message === 'string') return format(message, args);
    return format(message.message, message.args ?? []);
  },
  bundle: undefined,
  uri: undefined,
};

/** Folder path of a configuration scope (a Uri or a WorkspaceFolder); undefined for no scope. */
function scopeFolder(scope: unknown): string | undefined {
  if (scope instanceof Uri) return scope.fsPath;
  if (typeof scope === 'object' && scope !== null && 'uri' in scope && scope.uri instanceof Uri) {
    return scope.uri.fsPath;
  }
  return undefined;
}

function configuration(section?: string, scope?: unknown) {
  const full = (key: string) => (section ? `${section}.${key}` : key);
  const folder = scopeFolder(scope);
  // A per-folder value (fake.setFolderSetting) wins; otherwise the unscoped workspaceFolderValue applies.
  const folderValue = (key: string) =>
    folder === undefined ? undefined : fake.state.folderSettings.get(folder)?.get(full(key));
  return {
    get<T>(key: string, defaultValue?: T): T | undefined {
      const s = fake.state.settings.get(full(key));
      const v =
        folderValue(key) ??
        s?.workspaceFolderValue ??
        s?.workspaceValue ??
        s?.globalValue ??
        s?.defaultValue;
      return (v === undefined ? defaultValue : v) as T | undefined;
    },
    has(key: string): boolean {
      return fake.state.settings.has(full(key));
    },
    inspect<T>(key: string) {
      const s = fake.state.settings.get(full(key));
      return {
        key: full(key),
        defaultValue: s?.defaultValue as T | undefined,
        globalValue: s?.globalValue as T | undefined,
        workspaceValue: s?.workspaceValue as T | undefined,
        workspaceFolderValue: (folderValue(key) ?? s?.workspaceFolderValue) as T | undefined,
      };
    },
    async update(
      key: string,
      value: unknown,
      target: ConfigurationTarget | boolean = ConfigurationTarget.Workspace,
    ) {
      if (fake.state.failSettingWrites) throw new Error('Unable to write settings (fake failure)');
      const t =
        target === true
          ? ConfigurationTarget.Global
          : target === false
            ? ConfigurationTarget.Workspace
            : target;
      if (t === ConfigurationTarget.WorkspaceFolder && folder !== undefined) {
        fake.setFolderSetting(folder, full(key), value);
        fake.state.settingWrites.push({ key: full(key), value, target: t, folder });
        fake.fireConfigurationChange([full(key)]);
        return;
      }
      const s = { ...(fake.state.settings.get(full(key)) ?? {}) };
      if (t === ConfigurationTarget.Global) s.globalValue = value;
      else if (t === ConfigurationTarget.Workspace) s.workspaceValue = value;
      else s.workspaceFolderValue = value;
      fake.state.settings.set(full(key), s);
      fake.state.settingWrites.push({ key: full(key), value, target: t });
      fake.fireConfigurationChange([full(key)]);
    },
  };
}

export const workspace = {
  getConfiguration: (section?: string, scope?: unknown) => configuration(section, scope),
  get workspaceFolders() {
    return fake.state.workspaceFolders;
  },
  get workspaceFile() {
    return fake.state.workspaceFile;
  },
  get name() {
    return fake.state.workspaceFolders?.[0]?.name;
  },
  get isTrusted() {
    return fake.state.isTrusted;
  },
  onDidChangeConfiguration: onDidChangeConfigurationEmitter.event,
  onDidGrantWorkspaceTrust: onDidGrantWorkspaceTrustEmitter.event,
  onDidChangeWorkspaceFolders: onDidChangeWorkspaceFoldersEmitter.event,
  async openTextDocument(options: { content?: string; language?: string }) {
    return { getText: () => options.content ?? '', languageId: options.language ?? 'plaintext' };
  },
};

function pushMessage(level: 'info' | 'warning' | 'error', message: string, rest: unknown[]) {
  const options =
    rest[0] && typeof rest[0] === 'object' && !Array.isArray(rest[0])
      ? (rest[0] as { modal?: boolean })
      : undefined;
  const items = rest.filter((r): r is string => typeof r === 'string');
  fake.state.messages.push({ level, message, items, modal: Boolean(options?.modal) });
  return Promise.resolve(nextAnswer());
}

export const window = {
  showInformationMessage: (message: string, ...rest: unknown[]) =>
    pushMessage('info', message, rest),
  showWarningMessage: (message: string, ...rest: unknown[]) =>
    pushMessage('warning', message, rest),
  showErrorMessage: (message: string, ...rest: unknown[]) => pushMessage('error', message, rest),
  showQuickPick: (_items: unknown, _options?: unknown) => Promise.resolve(nextAnswer()),
  createQuickPick<T = unknown>(): FakeQuickPick<T> {
    const quickPick = new FakeQuickPick<T>();
    fake.state.quickPicks.push(quickPick as FakeQuickPick);
    return quickPick;
  },
  showInputBox: (_options?: unknown) => Promise.resolve(nextAnswer()),
  showOpenDialog: (_options?: unknown) => Promise.resolve(nextAnswer()),
  showSaveDialog: (_options?: unknown) => Promise.resolve(nextAnswer()),
  async showTextDocument(_doc: unknown) {
    return undefined;
  },
  createOutputChannel(name: string, options?: unknown) {
    const record: FakeOutputChannelRecord = { name, options, shown: [], disposed: false };
    fake.state.outputChannels.push(record);
    const append = (level: string) => (line: string) =>
      fake.state.outputLines.push(`${level} ${line}`);
    return {
      name,
      trace: append('trace'),
      debug: append('debug'),
      info: append('info'),
      warn: append('warn'),
      error: append('error'),
      appendLine: append('line'),
      show: (preserveFocus?: boolean) => {
        record.shown.push(preserveFocus);
      },
      dispose: () => {
        record.disposed = true;
      },
    };
  },
  createStatusBarItem(_idOrAlignment?: unknown, _alignment?: unknown, _priority?: number) {
    const item: Record<string, unknown> = {
      text: '',
      tooltip: undefined,
      command: undefined,
      backgroundColor: undefined,
      visible: false,
      show() {
        item.visible = true;
      },
      hide() {
        item.visible = false;
      },
      dispose() {
        item.disposed = true;
      },
    };
    fake.state.statusBarItems.push(item);
    return item;
  },
  registerTreeDataProvider(viewId: string, provider: unknown) {
    fake.state.treeProviders.set(viewId, provider);
    return new Disposable(() => fake.state.treeProviders.delete(viewId));
  },
  createTreeView(viewId: string, options: { treeDataProvider: unknown }) {
    fake.state.treeProviders.set(viewId, options.treeDataProvider);
    return {
      badge: undefined as unknown,
      message: undefined as string | undefined,
      description: undefined as string | undefined,
      title: undefined as string | undefined,
      visible: true,
      reveal: async () => undefined,
      onDidChangeVisibility: new EventEmitter<unknown>().event,
      onDidChangeSelection: new EventEmitter<unknown>().event,
      dispose: () => fake.state.treeProviders.delete(viewId),
    };
  },
  createTerminal(options: Record<string, unknown>) {
    const terminal: FakeTerminal = {
      name: String(options.name ?? 'terminal'),
      options,
      sentText: [],
      shown: false,
      disposed: false,
      show() {
        terminal.shown = true;
      },
      sendText(text: string) {
        terminal.sentText.push(text);
      },
      dispose() {
        terminal.disposed = true;
      },
    };
    fake.state.terminals.push(terminal);
    return terminal;
  },
  get terminals() {
    return fake.state.terminals.filter((t) => !t.disposed);
  },
  onDidCloseTerminal: onDidCloseTerminalEmitter.event,
  async withProgress<R>(
    _options: unknown,
    task: (progress: { report(v: unknown): void }, token: unknown) => Promise<R>,
  ) {
    return task(
      { report: () => undefined },
      { isCancellationRequested: false, onCancellationRequested: () => new Disposable() },
    );
  },
};

export const commands = {
  registerCommand(id: string, handler: (...args: unknown[]) => unknown) {
    fake.state.commands.set(id, handler);
    return new Disposable(() => fake.state.commands.delete(id));
  },
  async executeCommand(command: string, ...args: unknown[]) {
    fake.state.executedCommands.push({ command, args });
    const handler = fake.state.commands.get(command);
    return handler ? handler(...args) : undefined;
  },
  async getCommands() {
    return [...fake.state.commands.keys()];
  },
};

export const env = {
  get appName() {
    return fake.state.appName;
  },
  get remoteName() {
    return fake.state.remoteName;
  },
  get uiKind() {
    return fake.state.uiKind;
  },
  get language() {
    return fake.state.language;
  },
  get appHost() {
    return fake.state.appHost;
  },
  set appHost(value: string) {
    fake.state.appHost = value;
  },
  machineId: 'fake-machine',
  async openExternal(uri: Uri) {
    fake.state.openedExternal.push(uri.toString());
    return true;
  },
  clipboard: {
    async writeText(v: string) {
      fake.state.clipboard = v;
    },
    async readText() {
      return fake.state.clipboard;
    },
  },
};

export const extensions = {
  getExtension(id: string) {
    return fake.state.extensions.get(id.toLowerCase());
  },
  get all() {
    return [...fake.state.extensions.values()];
  },
  onDidChange: onDidChangeExtensionsEmitter.event,
};

/** Minimal ExtensionContext factory for tests. */
export function createFakeExtensionContext(
  storageDir: string,
  extensionMode: ExtensionMode = ExtensionMode.Test,
) {
  const globalStore = new Map<string, unknown>();
  const workspaceStore = new Map<string, unknown>();
  const memento = (store: Map<string, unknown>) => ({
    get: <T>(key: string, def?: T) => (store.has(key) ? (store.get(key) as T) : def),
    update: async (key: string, value: unknown) => {
      if (value === undefined) store.delete(key);
      else store.set(key, value);
    },
    keys: () => [...store.keys()],
    setKeysForSync: (_keys: readonly string[]) => undefined,
  });
  return {
    subscriptions: [] as Array<{ dispose(): unknown }>,
    globalState: memento(globalStore),
    workspaceState: memento(workspaceStore),
    globalStorageUri: Uri.file(`${storageDir}/global`),
    storageUri: Uri.file(`${storageDir}/workspace`),
    logUri: Uri.file(`${storageDir}/logs`),
    extensionUri: Uri.file(storageDir),
    extensionPath: storageDir,
    extensionMode,
    environmentVariableCollection: fake.state.envCollection,
    extension: { id: 'Intshar.agent-workspace-manager', packageJSON: { version: '0.1.0' } },
    asAbsolutePath: (rel: string) => `${storageDir}/${rel}`,
  };
}
