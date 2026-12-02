/**
 * Tolerant JSONL parsing of the bounded windows read from a transcript (SESSION_STORAGE_RESEARCH.md §3.2,
 * §7.1). A window cut out of the middle of a file starts and/or ends inside a line: the partial last line of
 * the head window and the partial first line of the tail window are dropped, never parsed. Every complete
 * line is parsed on its own; lines that are not JSON objects are skipped and counted.
 */

/** One parsed JSONL record: a plain JSON object (never an array or a primitive). */
export type TranscriptRecord = Readonly<Record<string, unknown>>;

/** Decoded bytes of one read window and where it sits in the file. */
export interface TranscriptWindow {
  readonly text: string;
  /** The window begins at byte 0, so its first line is complete. */
  readonly atStart: boolean;
  /** The window reaches the end of the file, so its last line is not cut by the window. */
  readonly atEnd: boolean;
}

export interface ParsedWindow {
  /** Parsed records in file order. */
  readonly records: readonly TranscriptRecord[];
  /** Complete, non-blank lines that were examined. */
  readonly lineCount: number;
  /** Complete lines that were not a JSON object. */
  readonly invalidCount: number;
  /** The file's first non-blank line is complete in this window and is not a JSON object. */
  readonly firstLineInvalid: boolean;
  /** Any non-whitespace text in the window, including dropped partial lines. */
  readonly hasContent: boolean;
}

const NON_WHITESPACE = /\S/;

/** Lines of a window that are complete: cut-off first/last segments are dropped. */
export function completeLines(window: TranscriptWindow): string[] {
  const segments = window.text.split('\n');
  return segments.slice(window.atStart ? 0 : 1, window.atEnd ? segments.length : -1);
}

export function parseWindow(window: TranscriptWindow): ParsedWindow {
  const records: TranscriptRecord[] = [];
  let lineCount = 0;
  let invalidCount = 0;
  let firstLineInvalid = false;
  for (const segment of completeLines(window)) {
    // trim() also removes "\r" (CRLF files) and a leading byte order mark.
    const line = segment.trim();
    if (line === '') continue;
    lineCount++;
    const record = parseRecord(line);
    if (record !== undefined) {
      records.push(record);
      continue;
    }
    invalidCount++;
    if (lineCount === 1 && window.atStart) firstLineInvalid = true;
  }
  return {
    records,
    lineCount,
    invalidCount,
    firstLineInvalid,
    hasContent: NON_WHITESPACE.test(window.text),
  };
}

/** A JSON object, or undefined for invalid JSON and for arrays/primitives. */
export function parseRecord(line: string): TranscriptRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  return isRecord(value) ? value : undefined;
}

export function isRecord(value: unknown): value is TranscriptRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
