import { isAwmError } from './errors';
import { redactRecord, redactText, type RedactionContext } from './redaction';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';

export type LogData = Readonly<Record<string, string | number | boolean | undefined>>;

/** Destination of log lines (VS Code LogOutputChannel in production, memory in tests). */
export interface LogSink {
  write(level: LogLevel, line: string): void;
}

export interface Logger {
  trace(message: string, data?: LogData): void;
  debug(message: string, data?: LogData): void;
  info(message: string, data?: LogData): void;
  warn(message: string, data?: LogData): void;
  error(message: string, error?: unknown, data?: LogData): void;
  child(scope: string): Logger;
}

function formatData(data: LogData | undefined, ctx: RedactionContext): string {
  if (!data) return '';
  const safe = redactRecord(data, ctx);
  const parts = Object.entries(safe)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${String(v)}`);
  return parts.length ? ` {${parts.join(', ')}}` : '';
}

function describeError(error: unknown, ctx: RedactionContext): string {
  if (error === undefined) return '';
  if (isAwmError(error)) {
    const details = formatData(error.details, ctx);
    return ` [${error.code}] ${error.message}${details}`;
  }
  if (error instanceof Error) {
    const code =
      'code' in error && typeof (error as { code: unknown }).code === 'string'
        ? ` (${(error as { code: string }).code})`
        : '';
    return ` ${error.name}${code}: ${redactText(error.message, ctx)}`;
  }
  const text = typeof error === 'string' ? error : Object.prototype.toString.call(error);
  return ` ${redactText(text, ctx)}`;
}

/**
 * Creates a logger that redacts personal data and secrets before anything reaches the sink.
 * Messages must be static English text; variable data goes into `data` (which is redacted).
 */
export function createLogger(sink: LogSink, ctx: RedactionContext = {}, scope = 'awm'): Logger {
  const emit = (level: LogLevel, message: string, data?: LogData, error?: unknown): void => {
    const line = `[${scope}] ${redactText(message, ctx)}${formatData(data, ctx)}${describeError(error, ctx)}`;
    sink.write(level, line);
  };
  return {
    trace: (m, d) => emit('trace', m, d),
    debug: (m, d) => emit('debug', m, d),
    info: (m, d) => emit('info', m, d),
    warn: (m, d) => emit('warn', m, d),
    error: (m, e, d) => emit('error', m, d, e),
    child: (child) => createLogger(sink, ctx, `${scope}:${child}`),
  };
}

/** In-memory sink, useful for tests and for the diagnostics "recent log" excerpt. */
export class MemoryLogSink implements LogSink {
  readonly lines: Array<{ level: LogLevel; line: string }> = [];
  constructor(private readonly max = 500) {}
  write(level: LogLevel, line: string): void {
    this.lines.push({ level, line });
    if (this.lines.length > this.max) this.lines.shift();
  }
}

export const NULL_LOGGER: Logger = createLogger({ write: () => undefined });
