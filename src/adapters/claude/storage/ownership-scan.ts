/**
 * Whole-file ownership scan of a transcript (SESSION_STORAGE_RESEARCH.md §3.4, §7.2 rule 1).
 *
 * The bounded reader looks at a head and a tail window only, which is right for listing but not for the
 * decision to move a conversation to another account: Claude Code appends a `session-owner` record whenever
 * a conversation is continued, so a limited-retention marker can sit anywhere in a long transcript. This
 * scanner is fed the file's bytes in order (the caller streams them, e.g. while hashing) and reports
 *  - the union of the restriction markers of EVERY `session-owner` record,
 *  - the organizations of those records and of every `hybrid-organization` record.
 *
 * Bounded memory: one line is buffered up to MAX_SCANNED_LINE_BYTES; a longer line is not kept but
 * searched for the record type names as they can only occur structurally (`"session-owner"` with real
 * quotes - inside message text the quotes are escaped). It fails closed: such a line, or a line that names
 * an ownership record type but is not a JSON object, marks the conversation as restricted
 * (UNRECOGNIZED_RESTRICTION_MARKER). Nothing read here is logged or kept beyond the ids and markers.
 */
import {
  MAX_HYBRID_ORGANIZATIONS,
  MAX_RESTRICTION_MARKERS,
  UNRECOGNIZED_RESTRICTION_MARKER,
  identifier,
  ownString,
  ownValue,
  restrictionMarkers,
} from './transcript-fields';
import { parseRecord } from './transcript-lines';

/** Lines up to this size are parsed; longer ones are only searched for ownership record types. */
export const MAX_SCANNED_LINE_BYTES = 256 * 1024;

const LINE_FEED = 0x0a;
const OWNER_TYPE = 'session-owner';
const HYBRID_TYPE = 'hybrid-organization';
const STRUCTURAL_NEEDLES: readonly Buffer[] = [OWNER_TYPE, HYBRID_TYPE].map((type) =>
  Buffer.from(`"${type}"`, 'utf8'),
);
/** Bytes carried over between pieces of an oversized line so a needle cut in two is still found. */
const NEEDLE_OVERLAP_BYTES = Math.max(...STRUCTURAL_NEEDLES.map((needle) => needle.length)) - 1;

/** Ownership facts of a whole transcript. */
export interface TranscriptOwnership {
  /** Union of the restriction markers of every `session-owner` record (non-empty: never import). */
  readonly restricted: readonly string[];
  /** Organizations named by the `session-owner` records (first seen first). */
  readonly organizationUuids: readonly string[];
  /** Organizations named by the `hybrid-organization` records (first seen first). */
  readonly hybridOrganizationUuids: readonly string[];
}

export class TranscriptOwnershipScanner {
  private readonly restricted = new Set<string>();
  private readonly organizations = new Set<string>();
  private readonly hybridOrganizations = new Set<string>();
  /** Pieces of the line being read (not yet terminated). */
  private pieces: Buffer[] = [];
  private lineBytes = 0;
  /** The current line exceeded the limit: it is searched, not kept. */
  private oversized = false;
  private overlap: Buffer = Buffer.alloc(0);

  /** Feeds the next bytes of the file (in file order). */
  feed(chunk: Uint8Array): void {
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let start = 0;
    for (;;) {
      const end = bytes.indexOf(LINE_FEED, start);
      if (end === -1) break;
      this.append(bytes.subarray(start, end));
      this.endLine();
      start = end + 1;
    }
    if (start < bytes.length) this.append(bytes.subarray(start));
  }

  /** Ends the scan (the last line needs no terminator) and returns the facts. */
  finish(): TranscriptOwnership {
    this.endLine();
    return {
      restricted: [...this.restricted],
      organizationUuids: [...this.organizations],
      hybridOrganizationUuids: [...this.hybridOrganizations],
    };
  }

  private append(piece: Buffer): void {
    if (piece.length === 0) return;
    if (!this.oversized && this.lineBytes + piece.length > MAX_SCANNED_LINE_BYTES) {
      this.oversized = true;
      for (const kept of this.pieces) this.search(kept);
      this.pieces = [];
    }
    this.lineBytes += piece.length;
    if (this.oversized) this.search(piece);
    else this.pieces.push(Buffer.from(piece));
  }

  /** Searches a piece of an oversized line (plus the tail of the previous piece) for the type names. */
  private search(piece: Buffer): void {
    const window = Buffer.concat([this.overlap, piece]);
    if (STRUCTURAL_NEEDLES.some((needle) => window.includes(needle))) this.failClosed();
    this.overlap = Buffer.from(window.subarray(Math.max(0, window.length - NEEDLE_OVERLAP_BYTES)));
  }

  private endLine(): void {
    if (!this.oversized && this.lineBytes > 0) {
      this.observeLine(Buffer.concat(this.pieces, this.lineBytes).toString('utf8'));
    }
    this.pieces = [];
    this.lineBytes = 0;
    this.oversized = false;
    this.overlap = Buffer.alloc(0);
  }

  private observeLine(text: string): void {
    // Cheap pre-filter: only lines that mention an ownership record type are parsed at all.
    if (!text.includes(OWNER_TYPE) && !text.includes(HYBRID_TYPE)) return;
    const record = parseRecord(text.trim());
    if (record === undefined) {
      // Not a JSON object, yet it names an ownership record type structurally: fail closed.
      if (text.includes(`"${OWNER_TYPE}"`) || text.includes(`"${HYBRID_TYPE}"`)) this.failClosed();
      return;
    }
    const type = ownString(record, 'type');
    if (type === OWNER_TYPE) {
      this.remember(this.organizations, identifier(ownValue(record, 'organizationUuid')));
      for (const marker of restrictionMarkers(ownValue(record, 'restricted'))) {
        if (this.restricted.size < MAX_RESTRICTION_MARKERS) this.restricted.add(marker);
      }
    } else if (type === HYBRID_TYPE) {
      this.remember(this.hybridOrganizations, identifier(ownValue(record, 'organizationUuid')));
    }
  }

  private remember(set: Set<string>, organizationUuid: string | undefined): void {
    if (organizationUuid !== undefined && set.size < MAX_HYBRID_ORGANIZATIONS) {
      set.add(organizationUuid);
    }
  }

  private failClosed(): void {
    this.restricted.add(UNRECOGNIZED_RESTRICTION_MARKER);
  }
}
