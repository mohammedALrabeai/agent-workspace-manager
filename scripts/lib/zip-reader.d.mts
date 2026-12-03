/** Types of zip-reader.mjs. */

export interface ZipEntry {
  /** Name as stored in the central directory (forward slashes; a trailing slash marks a folder). */
  readonly name: string;
  /** Uncompressed size in bytes. */
  readonly size: number;
  readonly compressedSize: number;
  /** 0 = stored, 8 = deflated. */
  readonly method: number;
  readonly isDirectory: boolean;
  /** Verified content (size and CRC-32 checked); throws ZipError when the entry is damaged. */
  read(): Buffer;
}

export class ZipError extends Error {}
export const MAX_ENTRY_SIZE: number;
export function crc32(data: Uint8Array): number;
export function readZipEntries(buffer: Buffer): ZipEntry[];
