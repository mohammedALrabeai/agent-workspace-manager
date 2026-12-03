import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OUTPUT_CHANNEL_NAME,
  OutputChannelLogSink,
  type LogChannel,
} from '../../../../src/adapters/vscode/log-sink';
import { createLogger, type LogLevel } from '../../../../src/core/logger';
import { fake } from '../../../support/vscode-fake';

function stubChannel(overrides: Partial<Record<keyof LogChannel, () => void>> = {}): LogChannel {
  return {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  fake.reset();
});

describe('OutputChannelLogSink', () => {
  it('creates a log output channel named after the product', () => {
    new OutputChannelLogSink();
    expect(fake.state.outputChannels).toEqual([
      { name: OUTPUT_CHANNEL_NAME, options: { log: true }, shown: [], disposed: false },
    ]);
    expect(OUTPUT_CHANNEL_NAME).toBe('Agent Workspace Manager');
  });

  it('writes every level through the channel method of the same name', () => {
    const sink = new OutputChannelLogSink();
    const levels: LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error'];
    for (const level of levels) sink.write(level, `${level} line`);
    expect(fake.state.outputLines).toEqual([
      'trace trace line',
      'debug debug line',
      'info info line',
      'warn warn line',
      'error error line',
    ]);
  });

  it('receives lines already redacted by the logger', () => {
    const logger = createLogger(new OutputChannelLogSink(), { homeDir: '/Users/dev' });
    logger.info('Account verified', {
      folder: '/Users/dev/.claude-clients/work',
      email: 'jane@example.com',
    });
    expect(fake.state.outputLines).toEqual([
      'info [awm] Account verified {folder=~/.claude-clients/work, email=<email>}',
    ]);
  });

  it('shows the channel', () => {
    const sink = new OutputChannelLogSink();
    sink.show(true);
    sink.show();
    expect(fake.state.outputChannels[0]?.shown).toEqual([true, undefined]);
  });

  it('drops lines instead of throwing when the channel fails', () => {
    const failing = stubChannel({
      info: () => {
        throw new Error('Channel has been closed');
      },
    });
    const sink = new OutputChannelLogSink(failing);
    expect(() => sink.write('info', 'line')).not.toThrow();
  });

  it('disposes the channel once and ignores later writes and shows', () => {
    const channel = stubChannel();
    const sink = new OutputChannelLogSink(channel);
    sink.dispose();
    sink.dispose();
    sink.write('error', 'late');
    sink.show();
    expect(channel.dispose).toHaveBeenCalledTimes(1);
    expect(channel.error).not.toHaveBeenCalled();
    expect(channel.show).not.toHaveBeenCalled();
  });
});
