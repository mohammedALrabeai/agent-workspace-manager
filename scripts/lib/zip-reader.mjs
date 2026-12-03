// Minimal, dependency-free ZIP reader (central directory + zlib.inflateRawSync) for verifying a VSIX.
// It reads what `vsce package` writes: one disk, stored (0) or deflated (8) entries, UTF-8 names.
// Anything else - ZIP64, encryption, other compression methods, inconsistent headers - is an error,
// never a guess: a verifier must not "see" something else than the tool that installs the archive.
import { inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const EOCD_SIZE = 22;
const MAX_COMMENT_LENGTH = 0xffff;
const CENTRAL_SIGNATURE = 0x02014b50;
const CENTRAL_HEADER_SIZE = 46;
const LOCAL_SIGNATURE = 0x04034b50;
const LOCAL_HEADER_SIZE = 30;
const FLAG_ENCRYPTED = 0x0001;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
/** Upper bound for one inflated entry (a VSIX of this extension is far below it). */
export const MAX_ENTRY_SIZE = 256 * 1024 * 1024;

export class ZipError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipError';
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3) as used by ZIP. */
export function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Offset of the end-of-central-directory record whose comment ends exactly at the end of the file. */
function findEndOfCentralDirectory(buffer) {
  const lowest = Math.max(0, buffer.length - EOCD_SIZE - MAX_COMMENT_LENGTH);
  for (let offset = buffer.length - EOCD_SIZE; offset >= lowest; offset--) {
    if (
      buffer.readUInt32LE(offset) === EOCD_SIGNATURE &&
      offset + EOCD_SIZE + buffer.readUInt16LE(offset + 20) === buffer.length
    ) {
      return offset;
    }
  }
  throw new ZipError('not a ZIP archive: the end of the central directory was not found');
}

function readDirectoryInfo(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  const disk = buffer.readUInt16LE(eocd + 4);
  const directoryDisk = buffer.readUInt16LE(eocd + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new ZipError('ZIP64 archives are not supported');
  }
  if (disk !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount) {
    throw new ZipError('multi-disk archives are not supported');
  }
  if (offset + size > eocd) throw new ZipError('the central directory lies outside the archive');
  return { entryCount, offset, end: offset + size };
}

function readCentralEntry(buffer, position, end) {
  if (position + CENTRAL_HEADER_SIZE > end || buffer.readUInt32LE(position) !== CENTRAL_SIGNATURE) {
    throw new ZipError('the central directory is damaged');
  }
  const nameLength = buffer.readUInt16LE(position + 28);
  const extraLength = buffer.readUInt16LE(position + 30);
  const commentLength = buffer.readUInt16LE(position + 32);
  const next = position + CENTRAL_HEADER_SIZE + nameLength + extraLength + commentLength;
  if (next > end) throw new ZipError('the central directory is damaged');
  const entry = {
    name: buffer.toString(
      'utf8',
      position + CENTRAL_HEADER_SIZE,
      position + CENTRAL_HEADER_SIZE + nameLength,
    ),
    flags: buffer.readUInt16LE(position + 8),
    method: buffer.readUInt16LE(position + 10),
    crc: buffer.readUInt32LE(position + 16),
    compressedSize: buffer.readUInt32LE(position + 20),
    size: buffer.readUInt32LE(position + 24),
    localOffset: buffer.readUInt32LE(position + 42),
  };
  if (
    entry.compressedSize === 0xffffffff ||
    entry.size === 0xffffffff ||
    entry.localOffset === 0xffffffff
  ) {
    throw new ZipError(`ZIP64 entries are not supported: ${entry.name}`);
  }
  return { entry, next };
}

/** The entry's compressed bytes, located through its local header (which must agree with the directory). */
function compressedData(buffer, entry, directoryOffset) {
  const header = entry.localOffset;
  if (
    header + LOCAL_HEADER_SIZE > directoryOffset ||
    buffer.readUInt32LE(header) !== LOCAL_SIGNATURE
  ) {
    throw new ZipError(`the local header is damaged: ${entry.name}`);
  }
  const nameLength = buffer.readUInt16LE(header + 26);
  const extraLength = buffer.readUInt16LE(header + 28);
  const nameStart = header + LOCAL_HEADER_SIZE;
  const localName = buffer.toString('utf8', nameStart, nameStart + nameLength);
  if (localName !== entry.name) {
    throw new ZipError(`the local header names another file than the directory: ${entry.name}`);
  }
  const start = nameStart + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > directoryOffset) throw new ZipError(`the data lies outside the archive: ${entry.name}`);
  return buffer.subarray(start, end);
}

function inflate(data, entry) {
  if (entry.size > MAX_ENTRY_SIZE) throw new ZipError(`the entry is too large: ${entry.name}`);
  try {
    return inflateRawSync(data, { maxOutputLength: MAX_ENTRY_SIZE });
  } catch (error) {
    throw new ZipError(
      `the entry cannot be inflated: ${entry.name} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

function readEntryContent(buffer, entry, directoryOffset) {
  if ((entry.flags & FLAG_ENCRYPTED) !== 0) {
    throw new ZipError(`encrypted entries are not supported: ${entry.name}`);
  }
  const data = compressedData(buffer, entry, directoryOffset);
  let content;
  if (entry.method === METHOD_STORED) content = Buffer.from(data);
  else if (entry.method === METHOD_DEFLATED) content = inflate(data, entry);
  else throw new ZipError(`unsupported compression method ${entry.method}: ${entry.name}`);
  if (content.length !== entry.size) {
    throw new ZipError(`the size does not match the directory: ${entry.name}`);
  }
  if (crc32(content) !== entry.crc)
    throw new ZipError(`the checksum does not match: ${entry.name}`);
  return content;
}

/**
 * Entries of the archive in central-directory order. `read()` returns the verified content (size and
 * CRC-32 checked). Throws ZipError for anything that is not a plain single-disk ZIP.
 */
export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new ZipError('a Buffer is required');
  if (buffer.length < EOCD_SIZE) throw new ZipError('not a ZIP archive: the file is too small');
  const directory = readDirectoryInfo(buffer);
  const entries = [];
  let position = directory.offset;
  for (let index = 0; index < directory.entryCount; index++) {
    const { entry, next } = readCentralEntry(buffer, position, directory.end);
    position = next;
    entries.push({
      name: entry.name,
      size: entry.size,
      compressedSize: entry.compressedSize,
      method: entry.method,
      isDirectory: entry.name.endsWith('/'),
      read: () => readEntryContent(buffer, entry, directory.offset),
    });
  }
  if (position !== directory.end) throw new ZipError('the central directory is damaged');
  return entries;
}
