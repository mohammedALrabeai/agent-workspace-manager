/**
 * Session metadata from the bounded head and tail windows of a transcript, derived the way the official
 * session lister does it (docs/research/SESSION_STORAGE_RESEARCH.md §3.2). Claude Code re-appends its
 * metadata records (custom-title, ai-title, tag, last-prompt, relocated, session-owner, ...) near the end of
 * the file, so current values come from the tail window and creation-time values from the head window.
 * When the whole file fits in one read, that single window serves as both head and tail.
 *
 * Ownership facts accumulate instead: restriction markers of every `session-owner` record and the
 * organizations of every `hybrid-organization` record are united over both windows, because Claude Code
 * applies its resume guards when ANY such record exists (§3.4, §7.2).
 */
import type { SessionHealth } from '../../../domain/session';
import type { SessionOwner, TranscriptMetadata } from '../types';
import {
  MAX_HYBRID_ORGANIZATIONS,
  MAX_RESTRICTION_MARKERS,
  absolutePath,
  boundedText,
  identifier,
  isoTimestamp,
  ownString,
  ownValue,
  previewText,
  restrictionMarkers,
  userPrompt,
} from './transcript-fields';
import {
  parseWindow,
  type ParsedWindow,
  type TranscriptRecord,
  type TranscriptWindow,
} from './transcript-lines';

/** Record types known from Claude Code 2.1.221–2.1.334 (record-type merge table and local observation). */
export const KNOWN_RECORD_TYPES: ReadonlySet<string> = new Set([
  'user',
  'assistant',
  'system',
  'attachment',
  'summary',
  'custom-title',
  'ai-title',
  'last-prompt',
  'tag',
  'relocated',
  'pr-link',
  'session-owner',
  'hybrid-organization',
  'memory-mode',
  'history-suppression',
  'file-history-snapshot',
  'file-history-delta',
  'queue-operation',
  'api-request',
  'api-request-blob',
  'api-request-shape',
  'content-replacement',
  'data-flow-records',
  'tools-used',
  'atis-latch',
  'mode',
  'permission-mode',
  'repl-mode',
  'agent-name',
  'agent-color',
  'agent-setting',
  'worktree-state',
  'cost-state',
  'fork-context-ref',
  'continued-in',
  'derived-from',
]);

type TextFactKey =
  | 'customTitle'
  | 'aiTitle'
  | 'lastPrompt'
  | 'summary'
  | 'relocatedCwd'
  | 'tag'
  | 'firstCwd'
  | 'firstGitBranch'
  | 'lastGitBranch'
  | 'firstTimestamp'
  | 'firstVersion'
  | 'lastVersion'
  | 'firstEntrypoint'
  | 'lastEntrypoint'
  | 'firstPrompt'
  | 'commandFallback';

/** Identity fields of the last `session-owner` record of a window. */
export interface OwnerFacts {
  readonly accountUuid?: string;
  readonly organizationUuid?: string;
}

/** What one window says about the session ("first"/"last" in file order within the window). */
export type WindowFacts = Readonly<Partial<Record<TextFactKey, string>>> & {
  readonly owner?: OwnerFacts;
  /** Union of the restriction markers of every `session-owner` record in the window. */
  readonly restrictionMarkers: readonly string[];
  /** Organizations named by the `hybrid-organization` records of the window (first seen first). */
  readonly hybridOrganizationUuids: readonly string[];
  readonly firstRecordIsSidechain?: boolean;
  readonly hasConversation: boolean;
  readonly knownRecordCount: number;
};

/** Which prompt previews a window contributes (only collected when previews are enabled). */
export interface PromptCollection {
  /** First real user prompt (head window). */
  readonly firstPrompt: boolean;
  /** `last-prompt` records (tail window). */
  readonly lastPrompt: boolean;
}

/** Cacheable result of one bounded read; the sidecar title is resolved separately on every read. */
export interface TranscriptScan {
  readonly head: WindowFacts;
  /** The same object as `head` when the whole file was read at once. */
  readonly tail: WindowFacts;
  readonly isSidechain: boolean;
  readonly hasConversation: boolean;
  readonly health: SessionHealth;
  /** Complete lines that were not JSON objects (diagnostics only). */
  readonly invalidLines: number;
}

type MutableFacts = { -readonly [K in TextFactKey]?: string } & {
  owner?: OwnerFacts;
  firstRecordIsSidechain?: boolean;
  hasConversation: boolean;
  knownRecordCount: number;
};

class FactsCollector {
  private readonly facts: MutableFacts = { hasConversation: false, knownRecordCount: 0 };
  private readonly restricted = new Set<string>();
  private readonly hybridOrganizations = new Set<string>();

  constructor(private readonly prompts: PromptCollection) {}

  observe(record: TranscriptRecord): void {
    this.facts.firstRecordIsSidechain ??= ownValue(record, 'isSidechain') === true;
    this.observeCommonFields(record);
    const type = ownString(record, 'type');
    if (type === undefined || !KNOWN_RECORD_TYPES.has(type)) return;
    this.facts.knownRecordCount++;
    this.observeTypedRecord(type, record);
  }

  result(): WindowFacts {
    return {
      ...this.facts,
      restrictionMarkers: [...this.restricted],
      hybridOrganizationUuids: [...this.hybridOrganizations],
    };
  }

  /** Fields carried by many record types (messages, attachments, system records, ...). */
  private observeCommonFields(record: TranscriptRecord): void {
    this.first('firstCwd', absolutePath(ownValue(record, 'cwd')));
    this.firstAndLast(
      'firstGitBranch',
      'lastGitBranch',
      boundedText(ownValue(record, 'gitBranch')),
    );
    this.first('firstTimestamp', isoTimestamp(ownValue(record, 'timestamp')));
    this.firstAndLast('firstVersion', 'lastVersion', identifier(ownValue(record, 'version')));
    this.firstAndLast(
      'firstEntrypoint',
      'lastEntrypoint',
      identifier(ownValue(record, 'entrypoint')),
    );
  }

  private observeTypedRecord(type: string, record: TranscriptRecord): void {
    switch (type) {
      case 'custom-title':
        return this.last('customTitle', boundedText(ownValue(record, 'customTitle')));
      case 'ai-title':
        return this.last('aiTitle', boundedText(ownValue(record, 'aiTitle')));
      case 'summary':
        return this.last('summary', boundedText(ownValue(record, 'summary')));
      case 'tag':
        return this.lastRecord('tag', boundedText(ownValue(record, 'tag')));
      case 'relocated':
        return this.last('relocatedCwd', absolutePath(ownValue(record, 'relocatedCwd')));
      case 'last-prompt':
        if (this.prompts.lastPrompt) {
          this.last('lastPrompt', previewText(ownValue(record, 'lastPrompt')));
        }
        return;
      case 'session-owner':
        return this.observeOwner(record);
      case 'hybrid-organization':
        return this.observeHybridOrganization(record);
      case 'user':
        this.facts.hasConversation = true;
        return this.observePrompt(record);
      case 'assistant':
        this.facts.hasConversation = true;
        return;
      default:
        return;
    }
  }

  private observeOwner(record: TranscriptRecord): void {
    const accountUuid = identifier(ownValue(record, 'accountUuid'));
    const organizationUuid = identifier(ownValue(record, 'organizationUuid'));
    this.facts.owner = {
      ...(accountUuid === undefined ? {} : { accountUuid }),
      ...(organizationUuid === undefined ? {} : { organizationUuid }),
    };
    for (const marker of restrictionMarkers(ownValue(record, 'restricted'))) {
      if (this.restricted.size < MAX_RESTRICTION_MARKERS) this.restricted.add(marker);
    }
  }

  /**
   * `hybrid-organization` (2.1.332+): the conversation ran under this organization, and Claude Code then
   * resumes it only there. A record without a usable organization id names nothing and is ignored.
   */
  private observeHybridOrganization(record: TranscriptRecord): void {
    const organizationUuid = identifier(ownValue(record, 'organizationUuid'));
    if (organizationUuid === undefined) return;
    if (this.hybridOrganizations.size < MAX_HYBRID_ORGANIZATIONS) {
      this.hybridOrganizations.add(organizationUuid);
    }
  }

  private observePrompt(record: TranscriptRecord): void {
    if (!this.prompts.firstPrompt || this.facts.firstPrompt !== undefined) return;
    const candidate = userPrompt(record);
    if (candidate?.prompt !== undefined) this.facts.firstPrompt = candidate.prompt;
    else if (candidate?.command !== undefined) this.facts.commandFallback ??= candidate.command;
  }

  private first(key: TextFactKey, value: string | undefined): void {
    if (value !== undefined) this.facts[key] ??= value;
  }

  private last(key: TextFactKey, value: string | undefined): void {
    if (value !== undefined) this.facts[key] = value;
  }

  /** The last record of its kind decides even without a usable value (a tag cleared with "" or null). */
  private lastRecord(key: TextFactKey, value: string | undefined): void {
    if (value === undefined) delete this.facts[key];
    else this.facts[key] = value;
  }

  private firstAndLast(
    firstKey: TextFactKey,
    lastKey: TextFactKey,
    value: string | undefined,
  ): void {
    this.first(firstKey, value);
    this.last(lastKey, value);
  }
}

export function collectFacts(
  records: readonly TranscriptRecord[],
  prompts: PromptCollection,
): WindowFacts {
  const collector = new FactsCollector(prompts);
  for (const record of records) collector.observe(record);
  return collector.result();
}

/**
 * Parses the window(s) of one read: either the whole file (`tail` undefined) or the head and tail windows of
 * a file larger than both. Prompt previews are collected only when `previews` is true.
 */
export function scanTranscript(
  head: TranscriptWindow,
  tail: TranscriptWindow | undefined,
  previews: boolean,
): TranscriptScan {
  const parsedHead = parseWindow(head);
  const parsedTail = tail === undefined ? undefined : parseWindow(tail);
  const headFacts = collectFacts(parsedHead.records, {
    firstPrompt: previews,
    lastPrompt: previews && parsedTail === undefined,
  });
  const tailFacts =
    parsedTail === undefined
      ? headFacts
      : collectFacts(parsedTail.records, { firstPrompt: false, lastPrompt: previews });
  const windows = parsedTail === undefined ? [parsedHead] : [parsedHead, parsedTail];
  const hasConversation = headFacts.hasConversation || tailFacts.hasConversation;
  return {
    head: headFacts,
    tail: tailFacts,
    isSidechain: headFacts.firstRecordIsSidechain ?? tailFacts.firstRecordIsSidechain ?? false,
    hasConversation,
    health: healthOf(
      windows,
      hasConversation,
      headFacts.knownRecordCount + tailFacts.knownRecordCount,
    ),
    invalidLines: windows.reduce((sum, window) => sum + window.invalidCount, 0),
  };
}

/**
 * 'empty': no content, or no user/assistant record; 'corrupted': content but no parseable line, or an
 * invalid first line; 'unsupported-format': parseable records, none of a known type; otherwise 'ok'.
 */
function healthOf(
  windows: readonly ParsedWindow[],
  hasConversation: boolean,
  knownRecordCount: number,
): SessionHealth {
  const parsedRecords = windows.reduce((sum, window) => sum + window.records.length, 0);
  if (parsedRecords === 0) {
    return windows.some((window) => window.hasContent) ? 'corrupted' : 'empty';
  }
  if (windows.some((window) => window.firstLineInvalid)) return 'corrupted';
  if (knownRecordCount === 0) return 'unsupported-format';
  return hasConversation ? 'ok' : 'empty';
}

/** Final metadata; `sidecarTitle` is the `<id>/custom-title.json` title (consulted when the tail has none). */
export function toTranscriptMetadata(
  sessionId: string,
  scan: TranscriptScan,
  sidecarTitle: string | undefined,
): TranscriptMetadata {
  const { head, tail } = scan;
  const customTitle = tail.customTitle ?? sidecarTitle ?? head.customTitle;
  const aiTitle = tail.aiTitle ?? head.aiTitle;
  const owner = ownerOf(head, tail);
  const hybridOrganizationUuids = hybridOrganizationsOf(head, tail);
  return {
    sessionId,
    isSidechain: scan.isSidechain,
    ...defined('title', customTitle ?? aiTitle),
    ...defined('titleSource', titleSource(customTitle, aiTitle)),
    ...defined('lastPrompt', tail.lastPrompt),
    ...defined('summary', tail.summary),
    ...defined('firstPrompt', head.firstPrompt ?? head.commandFallback),
    ...defined('cwd', tail.relocatedCwd ?? head.firstCwd),
    ...defined('gitBranch', tail.lastGitBranch ?? head.firstGitBranch),
    ...defined('createdAt', head.firstTimestamp),
    ...defined('creatorVersion', head.firstVersion),
    ...defined('lastWriterVersion', tail.lastVersion),
    ...defined('entrypoint', head.firstEntrypoint ?? tail.lastEntrypoint),
    ...defined('tag', tail.tag),
    ...(owner === undefined ? {} : { owner }),
    ...(hybridOrganizationUuids.length === 0 ? {} : { hybridOrganizationUuids }),
    hasConversation: scan.hasConversation,
    health: scan.health,
  };
}

function titleSource(
  customTitle: string | undefined,
  aiTitle: string | undefined,
): 'custom' | 'ai' | undefined {
  if (customTitle !== undefined) return 'custom';
  return aiTitle === undefined ? undefined : 'ai';
}

/**
 * Identity from the last `session-owner` record (tail, else head). Restriction markers are the union of
 * every owner record seen in either window: Claude Code refuses an import when ANY owner record is
 * restricted (§7.2 rule 1), so a later record without the marker never lifts it.
 */
function ownerOf(head: WindowFacts, tail: WindowFacts): SessionOwner | undefined {
  const last = tail.owner ?? head.owner;
  if (last === undefined) return undefined;
  const restricted = [...new Set([...head.restrictionMarkers, ...tail.restrictionMarkers])];
  return { ...last, restricted };
}

/**
 * Organizations of the `hybrid-organization` records of both windows (head first, each id once, at most
 * MAX_HYBRID_ORGANIZATIONS). When the whole file was read at once, head and tail are the same window.
 */
function hybridOrganizationsOf(head: WindowFacts, tail: WindowFacts): string[] {
  const organizations = new Set([...head.hybridOrganizationUuids, ...tail.hybridOrganizationUuids]);
  return [...organizations].slice(0, MAX_HYBRID_ORGANIZATIONS);
}

function defined<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}
