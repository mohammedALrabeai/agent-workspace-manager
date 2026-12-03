/**
 * Test harness for the command handlers: resets the vscode fake, installs a local createQuickPick stub
 * (the shared fake has none; see the report's contract change requests), builds the fake services and
 * views, registers all commands and runs them by id. Answers for prompts come from fake.queueAnswers:
 *  - showQuickPick: `{ value }` (or an array of them with canPickMany), undefined = dismissed;
 *  - createQuickPick (account picker): `pickAccount(id)`, `pickAction('add')`, `pressButton(id, 'verify')`;
 *  - show*Message / showInputBox / showOpenDialog: the label, text or Uri array.
 */
import { vi } from 'vitest';
import type { CommandId } from '../../../../../src/shared/ids';
import { registerCommands, type CommandHooks } from '../../../../../src/ui/commands';
import {
  EventEmitter,
  fake,
  window as fakeWindow,
  workspace as fakeWorkspace,
} from '../../../../support/vscode-fake';
import { createServices, StubViews, type TestServices } from './fake-services';

interface StubItem {
  readonly choice?: { readonly kind: string; readonly accountId?: string };
  readonly buttons?: ReadonlyArray<{ readonly action?: string }>;
}

interface ButtonAnswer {
  readonly itemButton: string;
  readonly accountId: string;
}

function isButtonAnswer(value: unknown): value is ButtonAnswer {
  return typeof value === 'object' && value !== null && 'itemButton' in value;
}

/** Minimal QuickPick: show() consumes the next queued answer (item, button press or dismissal). */
export class FakeQuickPick {
  title: string | undefined;
  placeholder: string | undefined;
  matchOnDescription = false;
  matchOnDetail = false;
  items: readonly StubItem[] = [];
  activeItems: readonly StubItem[] = [];
  selectedItems: readonly StubItem[] = [];
  shown = false;
  disposed = false;
  private readonly accept = new EventEmitter<void>();
  private readonly hidden = new EventEmitter<void>();
  private readonly button = new EventEmitter<{ button: unknown; item: unknown }>();
  readonly onDidAccept = this.accept.event;
  readonly onDidHide = this.hidden.event;
  readonly onDidTriggerItemButton = this.button.event;

  show(): void {
    this.shown = true;
    const answer = fake.state.answers.shift();
    if (answer === undefined) {
      this.hidden.fire();
      return;
    }
    if (isButtonAnswer(answer)) {
      const item = this.items.find((candidate) => candidate.choice?.accountId === answer.accountId);
      const button =
        item?.buttons?.find((candidate) => candidate.action === answer.itemButton) ?? {};
      this.button.fire({ button, item });
      return;
    }
    this.selectedItems = [answer as StubItem];
    this.accept.fire();
  }

  hide(): void {
    this.hidden.fire();
  }

  dispose(): void {
    this.disposed = true;
  }
}

export interface Harness {
  readonly services: TestServices;
  readonly views: StubViews;
  readonly quickPicks: FakeQuickPick[];
  readonly subscriptions: Array<{ dispose(): unknown }>;
  readonly showLogs: ReturnType<typeof vi.fn>;
  run(id: CommandId, arg?: unknown): Promise<void>;
  /** Messages shown so far (notifications and modals). */
  messages(): typeof fake.state.messages;
  lastMessage(): (typeof fake.state.messages)[number] | undefined;
  executed(command: string): Array<{ command: string; args: unknown[] }>;
}

export function installQuickPickStub(): FakeQuickPick[] {
  const created: FakeQuickPick[] = [];
  (fakeWindow as unknown as Record<string, unknown>).createQuickPick = () => {
    const quickPick = new FakeQuickPick();
    created.push(quickPick);
    return quickPick;
  };
  return created;
}

export function createHarness(
  options: { readonly hooks?: CommandHooks; readonly withLogHook?: boolean } = {},
): Harness {
  fake.reset();
  const quickPicks = installQuickPickStub();
  const services = createServices();
  const views = new StubViews();
  const subscriptions: Array<{ dispose(): unknown }> = [];
  const showLogs = vi.fn();
  const hooks = options.hooks ?? (options.withLogHook === false ? {} : { showLogs });
  registerCommands({ subscriptions }, services, views, hooks);
  return {
    services,
    views,
    quickPicks,
    subscriptions,
    showLogs,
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

export function pickAccount(accountId: string): StubItem {
  return { choice: { kind: 'account', accountId } };
}

export function pickAction(action: 'add' | 'import'): {
  readonly choice: { readonly kind: 'action'; readonly action: string };
} {
  return { choice: { kind: 'action', action } };
}

export function pressButton(accountId: string, itemButton: 'verify' | 'details'): ButtonAnswer {
  return { itemButton, accountId };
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
