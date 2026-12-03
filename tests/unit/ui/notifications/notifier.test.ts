import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  commandAction,
  notify,
  notifyInfo,
  notifyWarning,
} from '../../../../src/ui/notifications/notifier';
import { fake } from '../../../support/vscode-fake';

beforeEach(() => {
  fake.reset();
});

describe('notifier', () => {
  it('shows exactly one information notification with the action titles', async () => {
    const run = vi.fn();
    await notifyInfo('Done.', { title: 'Open', run });
    expect(fake.state.messages).toEqual([
      { level: 'info', message: 'Done.', items: ['Open'], modal: false },
    ]);
    expect(run).not.toHaveBeenCalled();
  });

  it('runs the chosen action and awaits it', async () => {
    const order: string[] = [];
    fake.queueAnswers('Second');
    await notifyWarning(
      'Careful.',
      { title: 'First', run: () => order.push('first') },
      {
        title: 'Second',
        run: async () => {
          await Promise.resolve();
          order.push('second');
        },
      },
    );
    expect(fake.state.messages[0]?.level).toBe('warning');
    expect(order).toEqual(['second']);
  });

  it('ignores answers that match no action', async () => {
    const run = vi.fn();
    fake.queueAnswers('Something else');
    await notify('info', 'Hello.', { title: 'Open', run });
    expect(run).not.toHaveBeenCalled();
  });

  it('builds follow-ups that execute commands with their arguments', async () => {
    fake.queueAnswers('Verify');
    await notifyInfo('Check.', commandAction('Verify', 'some.command', { kind: 'account' }, 2));
    expect(fake.state.executedCommands).toEqual([
      { command: 'some.command', args: [{ kind: 'account' }, 2] },
    ]);
  });
});
