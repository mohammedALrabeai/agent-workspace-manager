/**
 * TerminalPort over the VS Code terminal API (ADR-0006, ADR-0010; ACCOUNT_ISOLATION R4, R7).
 *
 *  - Claude terminals run the validated executable DIRECTLY (`shellPath` + `shellArgs`, no shell); shell
 *    terminals start the user's default profile. Both are transient (never revived with a stale
 *    environment after a restart) and named, iconed and coloured by the caller.
 *  - Window environment: this extension's own `environmentVariableCollection` (persistent, replace
 *    mutators applied at process creation AND after shell integration, i.e. after the user's rc files).
 *  - Strict-environment rule: collections are applied after `TerminalOptions.env`, so a terminal whose
 *    CLAUDE_CONFIG_DIR differs from the window collection's (including "removed" for the default account
 *    while the window has an account, or a path while the window has none) is started with `strictEnv`
 *    and a COMPLETE environment (host snapshot + overlay). Otherwise `env` is the overlay itself, where
 *    VS Code removes variables whose value is null. The window value is read from the collection, which
 *    VS Code pre-populates with the persisted mutators after a reload.
 *  - VS Code resolves `${...}` in the executable path, arguments and working folder, in default-mode
 *    `env` values and in collection values. Such launches and window values are refused (AWM-VAL-001)
 *    instead of running something else; such `env` values switch the launch to `strictEnv`.
 *  - Exit tracking: one `window.onDidCloseTerminal` subscription resolves `exited` with VS Code's exit
 *    code and reason. Terminals still open when the port is disposed stay unresolved.
 */
import * as vscode from 'vscode';
import { AwmError } from '../../core/errors';
import type { Disposable } from '../../core/events';
import type { Logger } from '../../core/logger';
import { isFullyQualifiedPath, type PlatformId } from '../platforms';
import type {
  ExtensionHostEnvironmentPort,
  LaunchedTerminal,
  ShellLaunchSpec,
  TerminalExitReason,
  TerminalLaunchSpec,
  TerminalPort,
} from './ports';
import {
  hasVariableSyntax,
  strictEnvironmentReason,
  strictTerminalEnvironment,
  type EnvironmentOverlay,
  type StrictEnvironmentReason,
  type WindowCollectionEntry,
} from './terminal-environment';

/** Codicon of terminal tabs when the spec names none (UX_GUIDELINES.md "Terminals"). */
export const DEFAULT_TERMINAL_ICON_ID = 'account';

/** Window variables apply when the process starts AND again after shell integration ran the rc files. */
export const WINDOW_ENVIRONMENT_OPTIONS: Readonly<vscode.EnvironmentVariableMutatorOptions> =
  Object.freeze({ applyAtProcessCreation: true, applyAtShellIntegration: true });

type TerminalExit = Awaited<LaunchedTerminal['exited']>;
type TerminalKind = 'claude' | 'shell';

export interface VscodeTerminalPortOptions {
  /** Receives one debug line per launch (kind and environment mode; never names, paths or values). */
  readonly logger?: Logger;
}

interface LaunchEnvironment {
  readonly env: Record<string, string | null>;
  readonly strict: StrictEnvironmentReason | undefined;
}

/** C0/C1 controls and bidi marks/embeddings/overrides/isolates ("Trojan Source" spoofing). */
const UNSAFE_TEXT_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- removing control characters is the purpose of this pattern
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function invalid(field: string, reason: string, index?: number): AwmError {
  return new AwmError('AWM-VAL-001', { details: { field, reason, index } });
}

function assertText(value: unknown, field: string, index?: number): asserts value is string {
  if (typeof value !== 'string') throw invalid(field, 'not-a-string', index);
  if (value.includes('\0')) throw invalid(field, 'nul-character', index);
}

/** A value VS Code passes to the process unchanged: no NUL byte and no `${...}` to resolve. */
function assertVerbatim(value: unknown, field: string, index?: number): asserts value is string {
  assertText(value, field, index);
  if (hasVariableSyntax(value)) throw invalid(field, 'variable-syntax', index);
}

function assertAbsolutePath(value: unknown, field: string, platform: PlatformId): void {
  assertVerbatim(value, field);
  if (!isFullyQualifiedPath(platform, value)) throw invalid(field, 'not-absolute');
}

interface VariableRules {
  /** null values (remove the variable) are allowed: launch overlays. */
  readonly removals: boolean;
  /** Values must reach the process unchanged (no `${...}`): window collection values. */
  readonly verbatim: boolean;
}

/**
 * Variable names: non-empty, no "=" and no NUL; values: strings without NUL, or null where removals
 * are allowed. On Windows two spellings of one name are the same variable and are refused.
 */
function assertVariables(
  vars: unknown,
  field: string,
  platform: PlatformId,
  rules: VariableRules,
): void {
  if (typeof vars !== 'object' || vars === null || Array.isArray(vars)) {
    throw invalid(field, 'not-an-object');
  }
  const names = Object.keys(vars);
  for (const [name, value] of Object.entries(vars)) {
    if (name === '' || name.includes('=') || name.includes('\0'))
      throw invalid(field, 'invalid-name');
    if (rules.removals && value === null) continue;
    if (rules.verbatim) assertVerbatim(value, field);
    else assertText(value, field);
  }
  const distinct = new Set(names.map((name) => (platform === 'win32' ? name.toUpperCase() : name)));
  if (distinct.size !== names.length) throw invalid(field, 'duplicate-name');
}

function assertShellSpec(spec: ShellLaunchSpec, platform: PlatformId): void {
  assertText(spec.name, 'name');
  assertAbsolutePath(spec.cwd, 'cwd', platform);
  assertVariables(spec.env, 'env', platform, { removals: true, verbatim: false });
}

function assertLaunchSpec(spec: TerminalLaunchSpec, platform: PlatformId): void {
  assertShellSpec(spec, platform);
  assertAbsolutePath(spec.executable, 'executable', platform);
  if (!Array.isArray(spec.args)) throw invalid('args', 'not-an-array');
  spec.args.forEach((arg, index) => assertVerbatim(arg, 'args', index));
}

/** Escaped, untrusted Markdown (no command links, HTML or theme icons); nothing for blank text. */
export function collectionDescription(description: string): vscode.MarkdownString | undefined {
  const text = description.replace(UNSAFE_TEXT_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();
  return text === '' ? undefined : new vscode.MarkdownString().appendText(text);
}

/** Maps VS Code's TerminalExitReason (absent for some closes) to the port's reason. */
export function exitReasonOf(reason: vscode.TerminalExitReason | undefined): TerminalExitReason {
  switch (reason) {
    case vscode.TerminalExitReason.Process:
      return 'process';
    case vscode.TerminalExitReason.User:
      return 'user';
    case vscode.TerminalExitReason.Shutdown:
      return 'shutdown';
    case vscode.TerminalExitReason.Extension:
      return 'extension';
    default:
      return 'unknown';
  }
}

class VscodeLaunchedTerminal implements LaunchedTerminal {
  constructor(
    readonly id: string,
    readonly exited: Promise<TerminalExit>,
    private readonly terminal: vscode.Terminal,
  ) {}

  show(preserveFocus?: boolean): void {
    this.terminal.show(preserveFocus);
  }

  /** Closes the terminal; `exited` resolves when VS Code reports the close (reason 'extension'). */
  dispose(): void {
    this.terminal.dispose();
  }
}

export class VscodeTerminalPort implements TerminalPort, Disposable {
  private readonly pending = new Map<vscode.Terminal, (exit: TerminalExit) => void>();
  private readonly closeSubscription: vscode.Disposable;
  private launches = 0;

  constructor(
    private readonly collection: vscode.GlobalEnvironmentVariableCollection,
    private readonly hostEnv: ExtensionHostEnvironmentPort,
    private readonly platform: PlatformId,
    private readonly portOptions: VscodeTerminalPortOptions = {},
  ) {
    this.closeSubscription = vscode.window.onDidCloseTerminal((terminal) => this.settle(terminal));
  }

  launch(spec: TerminalLaunchSpec, options?: { readonly reveal?: boolean }): LaunchedTerminal {
    assertLaunchSpec(spec, this.platform);
    const program = { shellPath: spec.executable, shellArgs: [...spec.args] };
    return this.start('claude', spec, program, options?.reveal ?? true);
  }

  launchShell(spec: ShellLaunchSpec, options?: { readonly reveal?: boolean }): LaunchedTerminal {
    assertShellSpec(spec, this.platform);
    return this.start('shell', spec, {}, options?.reveal ?? true);
  }

  setWindowTerminalEnvironment(vars: Readonly<Record<string, string>>, description: string): void {
    if (typeof description !== 'string') throw invalid('description', 'not-a-string');
    assertVariables(vars, 'vars', this.platform, { removals: false, verbatim: true });
    this.collection.persistent = true;
    this.collection.description = collectionDescription(description);
    for (const name of this.collectionNames()) {
      if (!Object.hasOwn(vars, name)) this.collection.delete(name);
    }
    for (const [name, value] of Object.entries(vars)) {
      this.collection.replace(name, value, WINDOW_ENVIRONMENT_OPTIONS);
    }
  }

  /** The collection belongs to this extension alone, so clearing it removes exactly what we set. */
  clearWindowTerminalEnvironment(): void {
    this.collection.description = undefined;
    this.collection.clear();
  }

  dispose(): void {
    this.closeSubscription.dispose();
    this.pending.clear();
  }

  private start(
    kind: TerminalKind,
    spec: ShellLaunchSpec,
    program: Pick<vscode.TerminalOptions, 'shellPath' | 'shellArgs'>,
    reveal: boolean,
  ): LaunchedTerminal {
    const environment = this.environmentFor(spec.env);
    const terminal = this.create(kind, {
      name: spec.name,
      ...program,
      cwd: spec.cwd,
      iconPath: new vscode.ThemeIcon(spec.iconId || DEFAULT_TERMINAL_ICON_ID),
      color: spec.colorId ? new vscode.ThemeColor(spec.colorId) : undefined,
      isTransient: true,
      env: environment.env,
      strictEnv: environment.strict !== undefined,
    });
    const exited = new Promise<TerminalExit>((resolve) => this.pending.set(terminal, resolve));
    this.portOptions.logger?.debug('Terminal started', {
      kind,
      strictEnv: environment.strict !== undefined,
      reason: environment.strict,
    });
    if (reveal) terminal.show();
    return new VscodeLaunchedTerminal(`terminal-${++this.launches}`, exited, terminal);
  }

  private create(kind: TerminalKind, options: vscode.TerminalOptions): vscode.Terminal {
    try {
      return vscode.window.createTerminal(options);
    } catch (error) {
      throw new AwmError('AWM-PROC-001', { cause: error, details: { kind } });
    }
  }

  private environmentFor(overlay: EnvironmentOverlay): LaunchEnvironment {
    const strict = strictEnvironmentReason(overlay, this.windowCollection(), this.platform);
    if (strict === undefined) return { env: { ...overlay }, strict };
    const complete = strictTerminalEnvironment(
      this.hostEnv.snapshot(),
      overlay,
      this.platform,
      vscode.version,
    );
    return { env: { ...complete }, strict };
  }

  private windowCollection(): Map<string, WindowCollectionEntry> {
    const entries = new Map<string, WindowCollectionEntry>();
    this.collection.forEach((name, mutator) => {
      entries.set(name, {
        value: mutator.value,
        replaces: mutator.type === vscode.EnvironmentVariableMutatorType.Replace,
      });
    });
    return entries;
  }

  private collectionNames(): string[] {
    return [...this.windowCollection().keys()];
  }

  private settle(terminal: vscode.Terminal): void {
    const resolve = this.pending.get(terminal);
    if (resolve === undefined) return;
    this.pending.delete(terminal);
    resolve({
      exitCode: terminal.exitStatus?.code,
      reason: exitReasonOf(terminal.exitStatus?.reason),
    });
  }
}
