/**
 * One streamed pass over the transcript a cross-account import is about to move (ADR-0011,
 * HISTORY_SHARING_SPECIFICATION.md §4). It yields, for exactly the same bytes,
 *  - the content identity the user's consent is bound to (size, modification time and SHA-256; the hash
 *    is the authority) - execute() compares it with a fresh pass and the journaled copy step verifies the
 *    bytes it wrote against it, so what is imported is what was confirmed;
 *  - the ownership facts of the WHOLE file (restriction markers and organizations of every
 *    `session-owner` / `hybrid-organization` record), not only of the head and tail windows the listing
 *    reads.
 * The file is read in bounded chunks without following links and is never modified. A file that is
 * replaced while it is read is refused (AWM-FS-002), so the caller fails closed.
 */
import { createHash } from 'node:crypto';

import {
  TranscriptOwnershipScanner,
  type TranscriptOwnership,
} from '../../adapters/claude/storage';
import { AwmError } from '../../core/errors';
import type { FileStat, FileSystem } from '../../infrastructure/fs/types';
import type { SourceIdentity } from './types';

/** Bytes requested per read (the scanner and the hash keep no more than this plus one bounded line). */
export const INSPECTION_CHUNK_BYTES = 1024 * 1024;

export interface SourceInspection {
  readonly identity: SourceIdentity;
  readonly ownership: TranscriptOwnership;
}

/**
 * Reads `transcript` once from start to end. `before` is its lstat taken by the caller (a regular file);
 * the same file must still be there afterwards.
 */
export async function inspectSourceTranscript(
  fs: Pick<FileSystem, 'readRange' | 'lstat'>,
  transcript: string,
  before: FileStat,
): Promise<SourceInspection> {
  const hash = createHash('sha256');
  const scanner = new TranscriptOwnershipScanner();
  let position = 0;
  for (;;) {
    const chunk = await fs.readRange(transcript, position, INSPECTION_CHUNK_BYTES, {
      noFollow: true,
    });
    if (chunk.length === 0) break;
    hash.update(chunk);
    scanner.feed(chunk);
    position += chunk.length;
  }
  const after = await fs.lstat(transcript);
  if (after?.type !== 'file' || after.dev !== before.dev || after.ino !== before.ino) {
    throw new AwmError('AWM-FS-002', { details: { reason: 'replaced-while-read' } });
  }
  return {
    identity: { sizeBytes: position, mtimeMs: after.mtimeMs, sha256: hash.digest('hex') },
    ownership: scanner.finish(),
  };
}
