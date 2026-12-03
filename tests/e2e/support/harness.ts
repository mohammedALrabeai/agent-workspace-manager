/**
 * Helpers of the end-to-end tests. The tests run inside the extension host of a VS Code instance that
 * scripts/e2e/prepare.mjs isolated: HOME, the workspace, the user data and CLAUDE_CONFIG_DIR are fresh
 * folders under the system temp folder, and the only Claude Code CLI is the fake one
 * (tests/fixtures/fake-claude). Commands are executed like a user or another extension would run them;
 * the test API returned by activate() (AWM_TEST_MODE=1) is used to observe the result.
 */
import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

import type { ExtensionTestApi } from '../../../src/extension';
import { EXTENSION_ID } from '../../../src/shared/ids';

export type { ExtensionTestApi };

// ------------------------------------------------------------------------------------------------
// Paths and the isolated environment
// ------------------------------------------------------------------------------------------------

/** realpath of the deepest existing ancestor plus the missing tail (macOS: /var -> /private/var). */
export function canonical(target: string): string {
  const missing: string[] = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(realpathSync.native(current), ...missing);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...missing);
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** True when `child` lies strictly inside `parent` (both canonicalized first). */
export function isInside(child: string, parent: string): boolean {
  const relative = path.relative(canonical(parent), canonical(child));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export interface TestEnvironment {
  /** Everything this VS Code instance may create lies inside this folder. */
  readonly root: string;
  /** HOME / USERPROFILE of the instance. */
  readonly home: string;
  /** The folder the window opened. */
  readonly workspace: string;
  /** Launcher of the fake Claude Code CLI (the value of the `claude.executablePath` setting). */
  readonly fakeClaude: string;
  /** Real Claude Code executables at system locations the extension always looks at (usually none). */
  readonly reachableClaude: readonly string[];
}

function requiredVariable(name: string): string {
  const value = process.env[name];
  assert.ok(
    value !== undefined && value !== '',
    `${name} is not set: start the end-to-end tests with "npm run test:e2e"`,
  );
  return value;
}

function stringList(json: string): readonly string[] {
  const parsed: unknown = JSON.parse(json);
  assert.ok(Array.isArray(parsed), 'expected a JSON array');
  return parsed.filter((item): item is string => typeof item === 'string');
}

/** The folders scripts/e2e/prepare.mjs created for this instance (canonical paths). */
export function testEnvironment(): TestEnvironment {
  return {
    root: canonical(requiredVariable('AWM_E2E_ROOT')),
    home: canonical(requiredVariable('AWM_E2E_HOME')),
    workspace: canonical(requiredVariable('AWM_E2E_WORKSPACE')),
    fakeClaude: canonical(requiredVariable('AWM_E2E_FAKE_CLAUDE')),
    reachableClaude: stringList(requiredVariable('AWM_E2E_REACHABLE_CLAUDE')).map(canonical),
  };
}

// ------------------------------------------------------------------------------------------------
// Extension and commands
// ------------------------------------------------------------------------------------------------

/** Activates the extension under test and returns its test API. */
export async function activateExtension(): Promise<ExtensionTestApi> {
  const extension = vscode.extensions.getExtension<ExtensionTestApi | undefined>(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} is not loaded in the test instance`);
  const api = await extension.activate();
  assert.ok(api, 'activate() returned no test API: AWM_TEST_MODE=1 is required');
  return api;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls `probe` until it returns a value; fails with `what` after the timeout. */
export async function waitFor<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) assert.fail(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await delay(100);
  }
}

const DISMISS_INTERVAL_MS = 150;

/**
 * Runs a command to its end like a user who never clicks a notification button: the handlers finish
 * with a notification and wait for it, so open notifications are dismissed until the command settles.
 * Dismissing never chooses an action. Modal dialogs are NOT answered: VS Code refuses to show them
 * while tests run, which the extension must treat as "not confirmed". A command that still waits for
 * input after the timeout (a quick pick or an input box) fails the test.
 */
export async function runCommand(
  command: string,
  arg?: unknown,
  timeoutMs = 60_000,
): Promise<void> {
  const state: { settled: boolean; error?: unknown } = { settled: false };
  const execution = Promise.resolve(
    arg === undefined
      ? vscode.commands.executeCommand(command)
      : vscode.commands.executeCommand(command, arg),
  ).then(
    () => {
      state.settled = true;
    },
    (error: unknown) => {
      state.settled = true;
      state.error = error;
    },
  );
  const deadline = Date.now() + timeoutMs;
  while (!state.settled) {
    if (Date.now() > deadline) {
      await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
      assert.fail(`${command} did not finish within ${timeoutMs} ms (it may be waiting for input)`);
    }
    await Promise.race([execution, delay(DISMISS_INTERVAL_MS)]);
    if (!state.settled) await vscode.commands.executeCommand('notifications.clearAll');
  }
  if (state.error !== undefined) throw toError(state.error);
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

// ------------------------------------------------------------------------------------------------
// Messages the extension shows
// ------------------------------------------------------------------------------------------------

export interface ShownMessage {
  readonly level: 'information' | 'warning' | 'error';
  readonly text: string;
  /** A modal dialog was requested (confirmation or consent). */
  readonly modal: boolean;
}

export interface MessageRecorder {
  readonly shown: readonly ShownMessage[];
  /** Stops recording and restores the original functions. */
  dispose(): void;
}

type ShowMessage = (message: string, ...rest: unknown[]) => Thenable<unknown>;

const MESSAGE_FUNCTIONS = [
  ['showInformationMessage', 'information'],
  ['showWarningMessage', 'warning'],
  ['showErrorMessage', 'error'],
] as const;

function isModalRequest(options: unknown): boolean {
  return (
    typeof options === 'object' && options !== null && 'modal' in options && options.modal === true
  );
}

/**
 * Records every message the extension asks VS Code to show. The calls go through unchanged: nothing is
 * answered here. The tests and the extension share one `vscode` API object (both are loaded from the
 * extension's folder), which is what makes observing the calls possible.
 */
export function recordMessages(): MessageRecorder {
  const shown: ShownMessage[] = [];
  const target = vscode.window as unknown as Record<string, ShowMessage>;
  const originals = new Map<string, ShowMessage>();
  for (const [name, level] of MESSAGE_FUNCTIONS) {
    const original = target[name];
    assert.ok(original, `vscode.window.${name} is missing`);
    originals.set(name, original);
    const observed: ShowMessage = (message, ...rest) => {
      shown.push({ level, text: message, modal: isModalRequest(rest[0]) });
      return original.call(vscode.window, message, ...rest);
    };
    target[name] = observed;
    assert.equal(target[name], observed, `vscode.window.${name} cannot be observed`);
  }
  return {
    shown,
    dispose: () => {
      for (const [name, original] of originals) target[name] = original;
      originals.clear();
    },
  };
}

// ------------------------------------------------------------------------------------------------
// Files of the test home
// ------------------------------------------------------------------------------------------------

/** One line of <configDir>/fake-invocations.log (written by the fake CLI for every start). */
export interface FakeInvocation {
  readonly argv: readonly string[];
  readonly cwd: string;
  /** Raw CLAUDE_CONFIG_DIR the fake received; null when the variable was unset. */
  readonly configDir: string | null;
  /** Names (never values) of the CLAUDE* / ANTHROPIC* variables the fake saw. */
  readonly claudeEnv: readonly string[];
}

function isFakeInvocation(value: unknown): value is FakeInvocation {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    Array.isArray(record.argv) &&
    typeof record.cwd === 'string' &&
    (record.configDir === null || typeof record.configDir === 'string') &&
    Array.isArray(record.claudeEnv)
  );
}

/** Invocations of the fake CLI recorded in a config folder (empty while the log does not exist). */
export function readFakeInvocations(configDir: string): FakeInvocation[] {
  const file = path.join(configDir, 'fake-invocations.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line): unknown => JSON.parse(line))
    .filter(isFakeInvocation);
}

/** The extension's registry of the test home, as stored on disk (undefined until it is written). */
export function readRegistryFile(
  home: string,
): { readonly path: string; readonly text: string } | undefined {
  const file = path.join(home, '.agent-workspace-manager', 'registry.json');
  return existsSync(file) ? { path: file, text: readFileSync(file, 'utf8') } : undefined;
}

// ------------------------------------------------------------------------------------------------
// Quick picks and input boxes
// ------------------------------------------------------------------------------------------------

export interface AnsweredPrompt {
  readonly kind: 'pick' | 'input';
  /** Items a quick pick offered (empty for an input box). */
  readonly items: readonly unknown[];
  /** What the prompt resolved to once it was answered (undefined when it was dismissed). */
  readonly result: unknown;
}

export interface KeyboardUser {
  /** The prompts that were shown and answered, in order. */
  readonly prompts: readonly AnsweredPrompt[];
  /** Stops answering and restores the original functions. */
  dispose(): void;
}

type ShowPrompt = (...args: unknown[]) => Thenable<unknown>;

const PROMPT_FUNCTIONS = [
  ['showQuickPick', 'pick'],
  ['showInputBox', 'input'],
] as const;
const ACCEPT_COMMAND = 'workbench.action.acceptSelectedQuickOpenItem';
/** Time for the quick input to appear before Enter is pressed, and between two presses. */
const KEY_PRESS_INTERVAL_MS = 400;
const MAX_KEY_PRESSES = 40;

async function pressEnterUntil(answered: () => boolean): Promise<void> {
  for (let presses = 0; presses < MAX_KEY_PRESSES; presses++) {
    await delay(KEY_PRESS_INTERVAL_MS);
    if (answered()) return;
    await vscode.commands.executeCommand(ACCEPT_COMMAND);
  }
}

/**
 * A user who answers every quick pick and input box of the extension by pressing Enter: the highlighted
 * (first) choice, or the suggested text. The real quick input is shown and accepted through VS Code's
 * own "accept" command; this only observes when the extension opens one and what it resolves to.
 * Modal dialogs are never answered.
 */
export function pressEnterOnPrompts(): KeyboardUser {
  const prompts: AnsweredPrompt[] = [];
  const target = vscode.window as unknown as Record<string, ShowPrompt>;
  const originals = new Map<string, ShowPrompt>();
  let active = true;
  for (const [name, kind] of PROMPT_FUNCTIONS) {
    const original = target[name];
    assert.ok(original, `vscode.window.${name} is missing`);
    originals.set(name, original);
    const observed: ShowPrompt = (...args) => {
      const shown = Promise.resolve(original.apply(vscode.window, args));
      if (!active) return shown;
      let answered = false;
      const offered = kind === 'pick' ? Promise.resolve(args[0]) : Promise.resolve([]);
      void shown.then(
        async (result) => {
          answered = true;
          const items = await offered;
          prompts.push({ kind, items: Array.isArray(items) ? items : [], result });
        },
        () => {
          answered = true;
        },
      );
      void pressEnterUntil(() => answered || !active);
      return shown;
    };
    target[name] = observed;
    assert.equal(target[name], observed, `vscode.window.${name} cannot be observed`);
  }
  return {
    prompts,
    dispose: () => {
      active = false;
      for (const [name, original] of originals) target[name] = original;
      originals.clear();
    },
  };
}

// ------------------------------------------------------------------------------------------------
// Terminals
// ------------------------------------------------------------------------------------------------

export interface TerminalWatcher {
  /** Names of the terminals opened since the watcher was created. */
  readonly opened: readonly string[];
  dispose(): void;
}

/** Records terminals as they open (a terminal whose program ends at once may close again quickly). */
export function watchTerminals(): TerminalWatcher {
  const opened: string[] = [];
  const subscription = vscode.window.onDidOpenTerminal((terminal) => opened.push(terminal.name));
  return { opened, dispose: () => subscription.dispose() };
}
