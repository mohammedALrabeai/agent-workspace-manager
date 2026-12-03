/**
 * LogSink over a VS Code LogOutputChannel (VSCODE_API_CAPABILITIES.md §4.10): every level maps to the
 * channel method of the same name, so the user's log-level setting filters the lines. Lines arrive
 * already redacted by the Logger (src/core/logger.ts). Logging never throws: a failing or disposed
 * channel drops the line instead of breaking the operation that logged it.
 */
import * as vscode from 'vscode';
import type { Disposable } from '../../core/events';
import type { LogLevel, LogSink } from '../../core/logger';

/** Product name (ADR-0014; product names stay in Latin script in every language, UX_GUIDELINES §3). */
export const OUTPUT_CHANNEL_NAME = 'Agent Workspace Manager';

export type LogChannel = Pick<
  vscode.LogOutputChannel,
  'trace' | 'debug' | 'info' | 'warn' | 'error' | 'show' | 'dispose'
>;

function writeLine(channel: LogChannel, level: LogLevel, line: string): void {
  switch (level) {
    case 'trace':
      channel.trace(line);
      return;
    case 'debug':
      channel.debug(line);
      return;
    case 'info':
      channel.info(line);
      return;
    case 'warn':
      channel.warn(line);
      return;
    case 'error':
      channel.error(line);
      return;
  }
}

export class OutputChannelLogSink implements LogSink, Disposable {
  private disposed = false;

  constructor(
    private readonly channel: LogChannel = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME, {
      log: true,
    }),
  ) {}

  write(level: LogLevel, line: string): void {
    if (this.disposed) return;
    try {
      writeLine(this.channel, level, line);
    } catch {
      // A broken log channel must never break the caller; the line is dropped.
    }
  }

  /** Reveals the channel (the "Show Logs" command). */
  show(preserveFocus?: boolean): void {
    if (!this.disposed) this.channel.show(preserveFocus);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.channel.dispose();
  }
}
