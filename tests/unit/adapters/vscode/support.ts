/**
 * Helpers for the VS Code adapter tests (unit and security). The `vscode` module is the scriptable fake
 * in tests/support/vscode-fake.ts (vitest alias); `fake` drives its state and events.
 */
import type * as vscode from 'vscode';
import { AwmError } from '../../../../src/core/errors';
import { fake, type FakeTerminal } from '../../../support/vscode-fake';

/** This extension's window collection, typed as the real API (the fake implements what the port uses). */
export function windowCollection(): vscode.GlobalEnvironmentVariableCollection {
  return fake.state.envCollection as unknown as vscode.GlobalEnvironmentVariableCollection;
}

/** The n-th terminal created through window.createTerminal (fails the test when there is none). */
export function createdTerminal(index = 0): FakeTerminal {
  const terminal = fake.state.terminals[index];
  if (terminal === undefined) throw new Error(`no terminal #${index} was created`);
  return terminal;
}

/** TerminalOptions the n-th terminal was created with. */
export function terminalOptions(index = 0): Record<string, unknown> {
  return createdTerminal(index).options;
}

/** The `env` option of the n-th terminal. */
export function terminalEnv(index = 0): Record<string, string | null | undefined> {
  return terminalOptions(index).env as Record<string, string | null | undefined>;
}

export function thrownAwmError(fn: () => unknown): AwmError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected an AwmError to be thrown');
}

export async function rejectedAwmError(promise: Promise<unknown>): Promise<AwmError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject with an AwmError');
}

/** Lets pending promise callbacks and timers of the current turn run. */
export function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** A promise with its resolve function, to control when a fake asynchronous answer arrives. */
export function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
