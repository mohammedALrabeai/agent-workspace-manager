/**
 * Environments of the terminals this extension starts (ADR-0006, ADR-0010; ACCOUNT_ISOLATION R1, R2, R4,
 * R7). Pure functions: the terminal port picks the environment mode of a launch and builds the complete
 * environment of strict launches.
 *
 * How VS Code builds a terminal environment (createTerminalEnvironment in
 * src/vs/workbench/contrib/terminal/common/terminalEnvironment.ts, 1.94; VSCODE_API_CAPABILITIES.md §9,
 * MULTI_WINDOW_ISOLATION.md F-D3):
 *  - default: the window environment (VS Code/Electron internals removed), then
 *    `terminal.integrated.env.<os>`, then `TerminalOptions.env` — a string sets a variable, `null` REMOVES
 *    it, `undefined` is ignored, names match case-insensitively on Windows, and `${...}` variables in the
 *    values are resolved — then the terminal keys (TERM_PROGRAM, ...), and finally every extension's
 *    environment-variable collection (values resolved too), applied LAST: our window collection would
 *    override a dedicated terminal's CLAUDE_CONFIG_DIR;
 *  - `strictEnv: true`: exactly `TerminalOptions.env` (null entries ignored); nothing is inherited, no
 *    collection applies and nothing is resolved, so the caller must provide the COMPLETE environment.
 */
import { CONFIG_DIR_VARIABLE } from '../claude/cli/environment';
import type { PlatformId } from '../platforms';

/** Variables to set (string) or remove (null) for one terminal process. */
export type EnvironmentOverlay = Readonly<Record<string, string | null>>;

/** Environment of the extension host (values may be undefined, as in `process.env`). */
export type HostEnvironment = Readonly<Record<string, string | undefined>>;

/** One variable of this window's environment-variable collection. */
export interface WindowCollectionEntry {
  readonly value: string;
  /** True for replace mutators (the only kind this extension creates); append/prepend results vary. */
  readonly replaces: boolean;
}

/**
 * Why a launch needs `strictEnv`:
 *  - 'config-dir-differs': its CLAUDE_CONFIG_DIR (a path, or null = removed for the default account)
 *    differs from the window collection's (a path, or none);
 *  - 'collection-conflict': the window collection would change another variable of the overlay;
 *  - 'unresolved-value': a value contains "${", which VS Code would resolve in a default environment
 *    (account paths are passed verbatim, ADR-0009).
 */
export type StrictEnvironmentReason =
  'config-dir-differs' | 'collection-conflict' | 'unresolved-value';

/** Terminal keys VS Code adds to default (non-strict) terminal environments. */
export const TERMINAL_PROGRAM = 'vscode';
export const TERMINAL_COLOR_SUPPORT = 'truecolor';

/** VS Code/Electron variables that terminals never inherit (sanitizeProcessEnvironment, base/common/processes.ts). */
const INTERNAL_VARIABLE_SOURCES: readonly string[] = [
  '^ELECTRON_.+$',
  '^VSCODE_(?!(PORTABLE|SHELL_LOGIN|ENV_REPLACE|ENV_APPEND|ENV_PREPEND)).+$',
  '^SNAP(|_.*)$',
  '^GDK_PIXBUF_.+$',
];
const INTERNAL_VARIABLES = INTERNAL_VARIABLE_SOURCES.map((source) => new RegExp(source));
/** Windows variable names are case-insensitive, so are the patterns there. */
const INTERNAL_VARIABLES_WIN32 = INTERNAL_VARIABLE_SOURCES.map((source) => new RegExp(source, 'i'));
/** Kept despite the patterns: lets the `code` CLI inside the terminal reach this window. */
const PRESERVED_INTERNAL_VARIABLE = 'VSCODE_IPC_HOOK_CLI';
/** macOS: variables VS Code moves aside for Electron and restores for terminals ([saved, restored]). */
const MACOS_RESTORED_VARIABLES: ReadonlyArray<readonly [string, string]> = [
  ['VSCODE_NODE_OPTIONS', 'NODE_OPTIONS'],
  ['VSCODE_NODE_REPL_EXTERNAL_MODULE', 'NODE_REPL_EXTERNAL_MODULE'],
];
const VARIABLE_SYNTAX = '${';

function normalizedName(name: string, platform: PlatformId): string {
  return platform === 'win32' ? name.toUpperCase() : name;
}

function removeVariable(env: Record<string, string>, name: string, platform: PlatformId): void {
  const wanted = normalizedName(name, platform);
  for (const existing of Object.keys(env)) {
    if (normalizedName(existing, platform) === wanted) delete env[existing];
  }
}

/**
 * `base` (string values only) with `overlay` applied in order: a string sets a variable, null removes
 * it, undefined leaves it unchanged. On Windows a name replaces or removes every spelling of itself, so
 * the result never holds two spellings of one variable. Returns a new null-prototype object.
 */
export function mergeEnvironment(
  base: HostEnvironment,
  overlay: Readonly<Record<string, string | null | undefined>>,
  platform: PlatformId,
): Record<string, string> {
  const env = Object.create(null) as Record<string, string>;
  for (const [name, value] of Object.entries(base)) {
    if (typeof value === 'string') env[name] = value;
  }
  for (const [name, value] of Object.entries(overlay)) {
    if (value === undefined) continue;
    removeVariable(env, name, platform);
    if (value !== null) env[name] = value;
  }
  return env;
}

function isInternalVariable(name: string, platform: PlatformId): boolean {
  if (normalizedName(name, platform) === PRESERVED_INTERNAL_VARIABLE) return false;
  const patterns = platform === 'win32' ? INTERNAL_VARIABLES_WIN32 : INTERNAL_VARIABLES;
  return patterns.some((pattern) => pattern.test(name));
}

/**
 * The extension host's environment as VS Code hands it to default terminals: on macOS the saved
 * NODE_OPTIONS / NODE_REPL_EXTERNAL_MODULE are restored, then VS Code/Electron internals
 * (ELECTRON_RUN_AS_NODE, VSCODE_*, SNAP*, GDK_PIXBUF_*) are removed — inherited, ELECTRON_RUN_AS_NODE
 * would make every Electron app started from the terminal (`code` included) run as plain Node.js.
 */
export function terminalBaseEnvironment(
  host: HostEnvironment,
  platform: PlatformId,
): Record<string, string> {
  const env = mergeEnvironment(host, {}, platform);
  if (platform === 'darwin') {
    for (const [saved, restored] of MACOS_RESTORED_VARIABLES) {
      const value = env[saved];
      if (value === undefined || value === '') continue;
      env[restored] = value;
      delete env[saved];
    }
  }
  for (const name of Object.keys(env)) {
    if (isInternalVariable(name, platform)) delete env[name];
  }
  return env;
}

/**
 * Complete environment of a strict terminal: the host environment as default terminals get it, VS Code's
 * terminal keys (TERM_PROGRAM=vscode, TERM_PROGRAM_VERSION, COLORTERM=truecolor) so the CLI renders and
 * detects the terminal as in any VS Code terminal, then the overlay (applied last, so explicit values
 * win). Not reproduced: `terminal.integrated.env.<os>`, LANG detection and other extensions' collections.
 */
export function strictTerminalEnvironment(
  host: HostEnvironment,
  overlay: EnvironmentOverlay,
  platform: PlatformId,
  vscodeVersion: string,
): Record<string, string> {
  const terminalKeys: Record<string, string | undefined> = {
    TERM_PROGRAM: TERMINAL_PROGRAM,
    TERM_PROGRAM_VERSION: vscodeVersion === '' ? undefined : vscodeVersion,
    COLORTERM: TERMINAL_COLOR_SUPPORT,
  };
  const base = mergeEnvironment(terminalBaseEnvironment(host, platform), terminalKeys, platform);
  return mergeEnvironment(base, overlay, platform);
}

/** True when the window collection would leave the terminal with something else than `wanted`. */
function collectionChanges(
  wanted: string | null,
  current: WindowCollectionEntry | undefined,
  isConfigDir: boolean,
): boolean {
  // Without a window value only CLAUDE_CONFIG_DIR is protected: no other collection may supply it.
  if (current === undefined) return isConfigDir && wanted !== null;
  return !current.replaces || wanted !== current.value;
}

/**
 * Decides whether a launch with `overlay` needs `strictEnv`, given the window collection (names as stored,
 * matched case-insensitively on Windows). Undefined means the overlay alone yields the intended
 * environment, so the window's terminal settings and other extensions' collections keep applying.
 */
export function strictEnvironmentReason(
  overlay: EnvironmentOverlay,
  collection: ReadonlyMap<string, WindowCollectionEntry>,
  platform: PlatformId,
): StrictEnvironmentReason | undefined {
  const byName = new Map<string, WindowCollectionEntry>();
  for (const [name, entry] of collection) byName.set(normalizedName(name, platform), entry);
  const configDir = normalizedName(CONFIG_DIR_VARIABLE, platform);
  let reason: StrictEnvironmentReason | undefined;
  for (const [name, wanted] of Object.entries(overlay)) {
    const key = normalizedName(name, platform);
    if (!collectionChanges(wanted, byName.get(key), key === configDir)) continue;
    if (key === configDir) return 'config-dir-differs';
    reason = 'collection-conflict';
  }
  if (reason !== undefined) return reason;
  return Object.values(overlay).some((value) => value !== null && hasVariableSyntax(value))
    ? 'unresolved-value'
    : undefined;
}

/** True when VS Code would resolve `${...}` in the value (environment values, executable, args, cwd). */
export function hasVariableSyntax(value: string): boolean {
  return value.includes(VARIABLE_SYNTAX);
}
