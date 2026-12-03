/**
 * Value extraction from untrusted transcript records. Records are never merged, spread or copied: every
 * value is read as an OWN property (so "__proto__", "constructor" or "prototype" keys cannot pollute
 * anything) and is checked for type, shape and length before use. Display text is passed through as data,
 * control and bidi characters included (the UI escapes them), but it is length-limited. Identifiers and
 * paths are never truncated: a value that does not fit is dropped, because a cut identifier or path would be
 * a different, plausible-looking value.
 */
import { isFullyQualifiedPath } from '../../platforms';
import { isRecord, parseRecord, type TranscriptRecord } from './transcript-lines';

/** Titles, summary, tag, git branch and prompt previews: at most this many code points. */
export const MAX_TEXT_LENGTH = 200;
/** Account/organization ids, versions, entry points and restriction markers. */
export const MAX_IDENTIFIER_LENGTH = 100;
/** Recorded working directories longer than this are dropped. */
export const MAX_PATH_LENGTH = 4096;
/** At most this many distinct restriction markers are kept per session. */
export const MAX_RESTRICTION_MARKERS = 16;
/** At most this many distinct organizations of `hybrid-organization` records are kept per session. */
export const MAX_HYBRID_ORGANIZATIONS = 16;
/**
 * Stands for a `restricted` value whose shape is not understood. Restrictions fail closed: an unexpected
 * value still marks the session as restricted, so it is never imported or exported.
 */
export const UNRECOGNIZED_RESTRICTION_MARKER = 'unrecognized';

const IDENTIFIER = /^[A-Za-z0-9_.:@+-]{1,100}$/;
const WHITESPACE_RUN = /\s+/g;
/** Slash commands are recorded as "<command-name>/init</command-name>…" user messages. */
const COMMAND_NAME = /<command-name>([^<]{0,200})<\/command-name>/;
/** Output of a local slash command, recorded as a user message; never a prompt. */
const COMMAND_OUTPUT = /^\s*<local-command-std(?:out|err)>/;

/** A user record's prompt text, or (for slash commands) the command name. */
export interface PromptCandidate {
  readonly prompt?: string;
  readonly command?: string;
}

export function ownValue(record: TranscriptRecord, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function ownString(record: TranscriptRecord, key: string): string | undefined {
  const value = ownValue(record, key);
  return typeof value === 'string' ? value : undefined;
}

/** First `max` code points of `value` (a surrogate pair is never split). */
export function truncateCodePoints(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = 0;
  let count = 0;
  for (const character of value) {
    if (count === max) break;
    end += character.length;
    count++;
  }
  return value.slice(0, end);
}

/** Display text: a non-blank string, cut to MAX_TEXT_LENGTH code points; otherwise undefined. */
export function boundedText(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  return truncateCodePoints(value, MAX_TEXT_LENGTH);
}

/** Prompt preview: whitespace runs collapsed to one space, trimmed, cut to MAX_TEXT_LENGTH code points. */
export function previewText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const collapsed = value.replace(WHITESPACE_RUN, ' ').trim();
  return collapsed === '' ? undefined : truncateCodePoints(collapsed, MAX_TEXT_LENGTH);
}

/** A short token ([A-Za-z0-9_.:@+-], 1..100 characters), otherwise undefined. */
export function identifier(value: unknown): string | undefined {
  return typeof value === 'string' && IDENTIFIER.test(value) ? value : undefined;
}

/** A fully qualified POSIX or Windows path of at most MAX_PATH_LENGTH characters, otherwise undefined. */
export function absolutePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_PATH_LENGTH) return undefined;
  return isFullyQualifiedPath('linux', value) || isFullyQualifiedPath('win32', value)
    ? value
    : undefined;
}

/** A parseable date string, normalized to ISO 8601 (UTC); otherwise undefined. */
export function isoTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_IDENTIFIER_LENGTH) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/**
 * Restriction markers of a `session-owner` record (e.g. ["ldr"]). Absent, null, false, "" and [] mean "not
 * restricted"; a marker that is not a short token, or any other value shape, becomes
 * UNRECOGNIZED_RESTRICTION_MARKER so the session stays restricted (fail closed).
 */
export function restrictionMarkers(value: unknown): string[] {
  if (value === undefined || value === null || value === false) return [];
  const entries: readonly unknown[] = Array.isArray(value)
    ? (value as readonly unknown[])
    : [value];
  const markers = new Set<string>();
  for (const entry of entries) {
    if (markers.size === MAX_RESTRICTION_MARKERS) break;
    const marker = restrictionMarker(entry);
    if (marker !== undefined) markers.add(marker);
  }
  return [...markers];
}

function restrictionMarker(entry: unknown): string | undefined {
  if (entry === undefined || entry === null || entry === false) return undefined;
  if (typeof entry !== 'string') return UNRECOGNIZED_RESTRICTION_MARKER;
  const marker = entry.trim();
  if (marker === '') return undefined;
  return IDENTIFIER.test(marker) ? marker : UNRECOGNIZED_RESTRICTION_MARKER;
}

/**
 * For a `type: "user"` record: its prompt text, or the slash-command name for a command message. Undefined
 * for records that are not prompts: meta messages, compaction summaries, tool results (`toolUseResult` or a
 * `tool_result` block), local command output and messages without text.
 */
export function userPrompt(record: TranscriptRecord): PromptCandidate | undefined {
  if (ownValue(record, 'isMeta') === true || ownValue(record, 'isCompactSummary') === true) {
    return undefined;
  }
  if (ownValue(record, 'toolUseResult') !== undefined) return undefined;
  const message = ownValue(record, 'message');
  if (!isRecord(message)) return undefined;
  const text = messageText(ownValue(message, 'content'));
  if (text === undefined || COMMAND_OUTPUT.test(text)) return undefined;
  const commandName = COMMAND_NAME.exec(text)?.[1];
  if (commandName !== undefined) {
    const command = previewText(commandName);
    return command === undefined ? undefined : { command };
  }
  const prompt = previewText(text);
  return prompt === undefined ? undefined : { prompt };
}

/** String content as is; block content as its text blocks; undefined for tool results and non-text. */
function messageText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content as readonly unknown[]) {
    if (!isRecord(block)) continue;
    const type = ownValue(block, 'type');
    if (type === 'tool_result') return undefined;
    const text = ownValue(block, 'text');
    if (type === 'text' && typeof text === 'string') parts.push(text);
  }
  return parts.length === 0 ? undefined : parts.join('\n');
}

/** `customTitle` of a `custom-title.json` sidecar document (`{ customTitle, by, at }`). */
export function sidecarCustomTitle(text: string): string | undefined {
  // trim() also removes a byte order mark, which JSON.parse would reject.
  const document = parseRecord(text.trim());
  return document === undefined ? undefined : boundedText(ownValue(document, 'customTitle'));
}
