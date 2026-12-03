/**
 * Test harness for the command handlers: resets the vscode fake, builds the fake services and views,
 * registers all commands and runs them by id. Answers for prompts come from fake.queueAnswers:
 *  - showQuickPick: `{ value }` (or an array of them with canPickMany), undefined = dismissed;
 *  - createQuickPick (account picker, the shared FakeQuickPick): `pickAccount(id)`, `pickAction('add')`,
 *    `pressButton(id, 'verify')`;
 *  - show*Message / showInputBox / showOpenDialog: the label, text or Uri array.
 */
import { vi } from 'vitest';
import type { CommandId } from '../../../../../src/shared/ids';
import { registerCommands } from '../../../../../src/ui/commands';
import {
  fake,
  itemButtonPress,
  window as fakeWindow,
  workspace as fakeWorkspace,
  type FakeQuickPick,
  type ItemButtonPress,
} from '../../../../support/vscode-fake';
import { createServices, StubViews, type TestServices } from './fake-services';

export type { FakeQuickPick } from '../../../../support/vscode-fake';

/** Item of the account picker as the tests answer with it (see src/ui/commands/pickers.ts). */
export interface PickItem {
  readonly label?: string;
  readonly choice?: { readonly kind: string; readonly accountId?: string };
  readonly buttons?: ReadonlyArray<{ readonly action?: string }>;
}

export interface Harness {
  readonly services: TestServices;
  readonly views: StubViews;
  /** Quick picks created by the commands (fake.state.quickPicks). */
  readonly quickPicks: FakeQuickPick[];
  readonly subscriptions: Array<{ dispose(): unknown }>;
  run(id: CommandId, arg?: unknown): Promise<void>;
  /** Messages shown so far (notifications and modals). */
  messages(): typeof fake.state.messages;
  lastMessage(): (typeof fake.state.messages)[number] | undefined;
  executed(command: string): Array<{ command: string; args: unknown[] }>;
}

export function createHarness(): Harness {
  fake.reset();
  const services = createServices();
  const views = new StubViews();
  const subscriptions: Array<{ dispose(): unknown }> = [];
  registerCommands({ subscriptions }, services, views);
  return {
    services,
    views,
    quickPicks: fake.state.quickPicks,
    subscriptions,
    async run(id, arg) {
      const handler = fake.state.commands.get(id);
      if (handler === undefined) throw new Error(`command ${id} is not registered`);
      await handler(arg);
    },
    messages: () => fake.state.messages,
    lastMessage: () => fake.state.messages.at(-1),
    executed: (command) => fake.state.executedCommands.filter((entry) => entry.command === command),
  };
}

// ------------------------------------------------------------------------------------------------
// Answer helpers
// ------------------------------------------------------------------------------------------------

export function value<T>(v: T): { readonly label: string; readonly value: T } {
  return { label: 'answer', value: v };
}

export function pickAccount(accountId: string): PickItem {
  return { choice: { kind: 'account', accountId } };
}

export function pickAction(action: 'add' | 'import'): {
  readonly choice: { readonly kind: 'action'; readonly action: string };
} {
  return { choice: { kind: 'action', action } };
}

/** Items of the n-th quick pick the commands created (account picker items). */
export function pickItems(h: Harness, index = 0): readonly PickItem[] {
  return (h.quickPicks[index]?.items ?? []) as readonly PickItem[];
}

/** Presses the button with this action on the item of the account (unknown actions find no button). */
export function pressButton(accountId: string, action: string): ItemButtonPress {
  return itemButtonPress(
    (item) => (item as PickItem).choice?.accountId === accountId,
    (button) => (button as { action?: unknown }).action === action,
  );
}

/** Spy that records the options (modal flag and detail) of warning dialogs while calling the fake. */
export function spyWarnings() {
  return vi.spyOn(fakeWindow, 'showWarningMessage');
}

export function spyErrors() {
  return vi.spyOn(fakeWindow, 'showErrorMessage');
}

/** Detail text of the n-th call of a spied show*Message (modal dialogs). */
export function detailOf(spy: { mock: { calls: unknown[][] } }, index = -1): string {
  const call = spy.mock.calls.at(index);
  const options = call?.[1];
  return typeof options === 'object' && options !== null && 'detail' in options
    ? String(options.detail)
    : '';
}

export function isModal(spy: { mock: { calls: unknown[][] } }, index = -1): boolean {
  const options = spy.mock.calls.at(index)?.[1];
  return (
    typeof options === 'object' &&
    options !== null &&
    (options as { modal?: unknown }).modal === true
  );
}

/** Waits until pending promise callbacks (fire-and-forget follow-ups) have run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

/** Spy on untitled documents; `last()` is the content of the most recent one. */
export function spyDocuments() {
  const spy = vi.spyOn(fakeWorkspace, 'openTextDocument');
  return { spy, last: (): string => spy.mock.calls.at(-1)?.[0]?.content ?? '' };
}
