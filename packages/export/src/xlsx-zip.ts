/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded ZIP reader, limits, and named error class for `xlsx-reader.ts`.
 *
 * Validates the ZIP central directory, rejects ZIP64, multi-disk, encrypted,
 * Unicode-path-aliased, path-traversal, local-header-mismatch, case-duplicate,
 * size-mismatch, and CRC-mismatch entries, normalizes backslash separators
 * before path and duplicate checks, and inflates only requested entries on
 * demand through `fflate.Inflate` against one cumulative inflated-byte budget.
 */

import { Inflate } from 'fflate';

export type XlsxReadErrorCode =
  | 'INVALID_XLSX'
  | 'XLSX_LIMIT_EXCEEDED'
  | 'SHEET_NOT_FOUND'
  | 'EMPTY_SHEET'
  | 'INVALID_HEADER_ROW';

export type XlsxLimitKind =
  | 'bytes'
  | 'inflated'
  | 'entries'
  | 'rows'
  | 'columns'
  | 'cells'
  | 'empty-cells'
  | 'text'
  | 'shared-strings'
  | 'merges'
  | 'merged-cells'
  | 'formats';

export class XlsxReadError extends Error {
  readonly code: XlsxReadErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: XlsxReadErrorCode,
    message: string,
    options?: { cause?: unknown; details?: Record<string, unknown> },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'XlsxReadError';
    this.code = code;
    this.details = options?.details;
  }
}

/** Maximum compressed `.xlsx` input size in bytes (16 MiB). */
const MAX_XLSX_BYTES = 16 * 1024 * 1024;
/** Maximum cumulative uncompressed bytes read across archive parts (32 MiB). */
const MAX_XLSX_INFLATED_BYTES = 32 * 1024 * 1024;
/** Maximum archive entries allowed in one `.xlsx` workbook. */
const MAX_XLSX_ENTRIES = 1_000;
/** Maximum worksheet rows admitted by the reader. */
export const MAX_XLSX_ROWS = 100_000;
/** Maximum worksheet columns admitted by the reader. */
export const MAX_XLSX_COLS = 1_000;
/** Maximum cells admitted in one worksheet read. */
export const MAX_XLSX_CELLS = 250_000;
/**
 * Maximum rows and cells without content scanned in one worksheet read. Files
 * with formatted blank areas hold many of them, so the limit is separate from
 * and larger than `MAX_XLSX_CELLS`.
 */
export const MAX_XLSX_EMPTY_CELLS = 1_000_000;
/** Maximum total characters of cell text admitted in one worksheet read. */
export const MAX_XLSX_TEXT_CHARS = 8_000_000;
/** Maximum shared strings of a workbook, for all its sheets. Empty ones count too. */
const MAX_XLSX_SHARED_STRINGS = 1_000_000;
/** Maximum `<mergeCell>` ranges admitted in one worksheet. */
const MAX_XLSX_MERGES = 2_000;
/** Maximum total cells covered by merged ranges in one worksheet. */
const MAX_XLSX_MERGED_CELLS = 200_000;
/** Maximum number/cell formats admitted in `xl/styles.xml`. */
const MAX_XLSX_FORMATS = 65_490;

export interface XlsxLimits {
  readonly maxCompressedBytes: number;
  readonly maxInflatedBytes: number;
  readonly maxEntries: number;
  readonly maxRows: number;
  readonly maxColumns: number;
  readonly maxCells: number;
  /** Rows and cells without content that may be scanned. */
  readonly maxEmptyCells: number;
  readonly maxTextChars: number;
  readonly maxSharedStrings: number;
  readonly maxMerges: number;
  readonly maxMergedCells: number;
  readonly maxFormats: number;
}

export const DEFAULT_XLSX_LIMITS: XlsxLimits = {
  maxCompressedBytes: MAX_XLSX_BYTES,
  maxInflatedBytes: MAX_XLSX_INFLATED_BYTES,
  maxEntries: MAX_XLSX_ENTRIES,
  maxRows: MAX_XLSX_ROWS,
  maxColumns: MAX_XLSX_COLS,
  maxCells: MAX_XLSX_CELLS,
  maxEmptyCells: MAX_XLSX_EMPTY_CELLS,
  maxTextChars: MAX_XLSX_TEXT_CHARS,
  maxSharedStrings: MAX_XLSX_SHARED_STRINGS,
  maxMerges: MAX_XLSX_MERGES,
  maxMergedCells: MAX_XLSX_MERGED_CELLS,
  maxFormats: MAX_XLSX_FORMATS,
};

export interface BoundedZipArchive {
  readonly names: ReadonlySet<string>;
  /** Inflate and return a single normalized entry path, charging the shared archive byte budget. */
  readEntry(path: string): Uint8Array | undefined;
}

interface ZipEntryRecord {
  readonly method: number;
  readonly dataStart: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly crc32: number;
}

const INFLATE_SLICE = 4096;
const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const u16 = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8);
const u32 = (b: Uint8Array, at: number): number => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;

function hasUnicodePathExtra(b: Uint8Array, at: number, length: number): boolean {
  for (let i = at; i + 4 <= at + length; i += 4 + u16(b, i + 2)) {
    if (u16(b, i) === 0x7075) return true;
  }
  return false;
}

function joinChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function inflateBounded(data: Uint8Array, remainingBudget: number, maxInflatedBytes: number): Uint8Array {
  if (data.length === 0) {
    throw new XlsxReadError('INVALID_XLSX', 'The XLSX file contains an empty compressed stream.');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const inflater = new Inflate((chunk) => {
    size += chunk.length;
    if (size <= remainingBudget) chunks.push(chunk);
  });
  try {
    for (let pos = 0; pos < data.length && size <= remainingBudget; pos += INFLATE_SLICE) {
      inflater.push(data.subarray(pos, pos + INFLATE_SLICE), pos + INFLATE_SLICE >= data.length);
    }
  } catch (cause) {
    throw new XlsxReadError('INVALID_XLSX', 'The XLSX file contains corrupt compressed data.', { cause });
  }
  if (size > remainingBudget) {
    throw new XlsxReadError(
      'XLSX_LIMIT_EXCEEDED',
      `The XLSX file exceeds the uncompressed size limit of ${Math.round(maxInflatedBytes / (1024 * 1024))} MiB.`,
      { details: { limitKind: 'inflated', limit: maxInflatedBytes } },
    );
  }
  return joinChunks(chunks, size);
}

function findEocd(bytes: Uint8Array): { cdOffset: number; cdSize: number; entryCount: number } {
  const minPos = Math.max(0, bytes.length - 22 - 0xffff);
  for (let pos = bytes.length - 22; pos >= minPos; pos--) {
    if (u32(bytes, pos) !== EOCD_SIG) continue;
    const disk = u16(bytes, pos + 4);
    const cdDisk = u16(bytes, pos + 6);
    const diskEntries = u16(bytes, pos + 8);
    const entryCount = u16(bytes, pos + 10);
    const cdSize = u32(bytes, pos + 12);
    const cdOffset = u32(bytes, pos + 16);
    const commentLen = u16(bytes, pos + 20);
    if (pos + 22 + commentLen !== bytes.length) continue;
    if (
      disk === 0xffff || cdDisk === 0xffff
      || diskEntries === 0xffff || entryCount === 0xffff
      || cdSize === 0xffffffff || cdOffset === 0xffffffff
    ) {
      throw new XlsxReadError('INVALID_XLSX', 'ZIP64 XLSX archives are not supported.');
    }
    if (disk !== 0 || cdDisk !== 0 || diskEntries !== entryCount) {
      throw new XlsxReadError('INVALID_XLSX', 'Multi-disk ZIP archives are not supported.');
    }
    if (cdOffset + cdSize === pos && (entryCount === 0 || (cdOffset + 4 <= bytes.length && u32(bytes, cdOffset) === CD_SIG))) {
      return { cdOffset, cdSize, entryCount };
    }
  }
  throw new XlsxReadError('INVALID_XLSX', 'The file is not a readable XLSX (ZIP) archive.');
}

function isUnsafeNormalizedPath(slashName: string): boolean {
  return slashName.includes('\0')
    || /^[a-zA-Z]:/.test(slashName)
    || /\/\/|(^|\/)\.\.?(\/|$)/.test(slashName);
}

/** With flag 8 the sizes and the checksum follow the data, and only the directory is used. */
function checkLocalSizes(b: Uint8Array, at: number, crc32: number, compressed: number, uncompressed: number): void {
  if ((u16(b, at + 6) & 8) !== 0) return;
  // A writer may put a size into a ZIP64 field here although the directory has it as a plain number.
  const same = (local: number, central: number): boolean => local === central || local === 0xffffffff;
  if (u32(b, at + 14) === crc32 && same(u32(b, at + 18), compressed) && same(u32(b, at + 22), uncompressed)) return;
  throw new XlsxReadError('INVALID_XLSX', 'ZIP local header sizes or checksum do not match central directory.');
}

/**
 * Index a ZIP archive with strict size, entry count, filename safety, and
 * integrity checks, inflating only requested parts on demand against
 * `maxInflatedBytes`.
 */
export function openBoundedZip(bytes: Uint8Array, limits: XlsxLimits): BoundedZipArchive {
  if (bytes.length === 0) throw new XlsxReadError('INVALID_XLSX', 'The XLSX file is empty.');
  if (bytes.length > limits.maxCompressedBytes) {
    throw new XlsxReadError(
      'XLSX_LIMIT_EXCEEDED',
      `The XLSX file (${bytes.length} bytes) exceeds the ${limits.maxCompressedBytes}-byte input limit.`,
      { details: { limitKind: 'bytes', bytes: bytes.length, limit: limits.maxCompressedBytes } },
    );
  }
  if (bytes.length < 22) throw new XlsxReadError('INVALID_XLSX', 'The file is too small to be a valid XLSX archive.');

  const { cdOffset, cdSize, entryCount } = findEocd(bytes);
  if (entryCount > limits.maxEntries) {
    throw new XlsxReadError(
      'XLSX_LIMIT_EXCEEDED',
      `The XLSX archive has ${entryCount} entries, exceeding the limit of ${limits.maxEntries}.`,
      { details: { limitKind: 'entries', entries: entryCount, limit: limits.maxEntries } },
    );
  }

  const cdEnd = cdOffset + cdSize;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const records = new Map<string, ZipEntryRecord>();
  const names = new Set<string>();
  const lowerNames = new Set<string>();
  let pos = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdEnd || u32(bytes, pos) !== CD_SIG) {
      throw new XlsxReadError('INVALID_XLSX', 'Corrupt ZIP central directory in XLSX archive.');
    }
    const flags = u16(bytes, pos + 8);
    const method = u16(bytes, pos + 10);
    const crc32 = u32(bytes, pos + 16);
    const compressedSize = u32(bytes, pos + 20);
    const uncompressedSize = u32(bytes, pos + 24);
    const nameLen = u16(bytes, pos + 28);
    const extraLen = u16(bytes, pos + 30);
    const commentLen = u16(bytes, pos + 32);
    const externalAttrs = u32(bytes, pos + 38);
    const localOffset = u32(bytes, pos + 42);
    const nameAt = pos + 46;
    const next = nameAt + nameLen + extraLen + commentLen;
    if (next > cdEnd) throw new XlsxReadError('INVALID_XLSX', 'ZIP central directory record runs past the directory end.');

    let rawName: string;
    try {
      rawName = decoder.decode(bytes.subarray(nameAt, nameAt + nameLen));
    } catch (cause) {
      throw new XlsxReadError('INVALID_XLSX', 'XLSX archive contains a non-UTF-8 entry name.', { cause });
    }
    if (hasUnicodePathExtra(bytes, nameAt + nameLen, extraLen)) {
      throw new XlsxReadError('INVALID_XLSX', `XLSX archive uses an unsupported Unicode path field for "${rawName.slice(0, 60)}".`);
    }
    pos = next;

    const slashName = rawName.replace(/\\/g, '/');
    if (isUnsafeNormalizedPath(slashName)) {
      throw new XlsxReadError('INVALID_XLSX', `XLSX archive contains an unsafe entry path "${rawName.slice(0, 60)}".`);
    }
    const isDir = (externalAttrs & 0x10) !== 0 || slashName.endsWith('/');
    if (isDir) continue;

    if ((flags & 1) !== 0) throw new XlsxReadError('INVALID_XLSX', 'Encrypted XLSX archives are not supported.');
    if (method !== 0 && method !== 8) {
      throw new XlsxReadError('INVALID_XLSX', `Unsupported ZIP compression method ${method} in XLSX archive.`);
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new XlsxReadError('INVALID_XLSX', 'ZIP64 XLSX archives are not supported.');
    }
    if (method === 0 && compressedSize !== uncompressedSize) {
      throw new XlsxReadError('INVALID_XLSX', `Stored ZIP entry "${rawName.slice(0, 60)}" has mismatched sizes.`);
    }

    const normalized = slashName.replace(/^\/+/, '');
    if (normalized.length === 0) {
      throw new XlsxReadError('INVALID_XLSX', `XLSX archive contains an unsafe entry path "${rawName.slice(0, 60)}".`);
    }
    const lower = normalized.toLowerCase();
    if (lowerNames.has(lower)) {
      throw new XlsxReadError('INVALID_XLSX', `XLSX archive contains duplicate entry "${normalized}".`);
    }
    lowerNames.add(lower);
    names.add(normalized);

    if (localOffset + 30 > cdOffset || u32(bytes, localOffset) !== LOCAL_SIG || (u16(bytes, localOffset + 6) & 1) !== 0) {
      throw new XlsxReadError('INVALID_XLSX', 'Invalid ZIP local file header in XLSX archive.');
    }
    if (u16(bytes, localOffset + 8) !== method) {
      throw new XlsxReadError('INVALID_XLSX', 'ZIP local header compression method does not match central directory.');
    }
    checkLocalSizes(bytes, localOffset, crc32, compressedSize, uncompressedSize);
    const localNameLen = u16(bytes, localOffset + 26);
    const localExtraLen = u16(bytes, localOffset + 28);
    if (localNameLen !== nameLen || localOffset + 30 + localNameLen > cdOffset) {
      throw new XlsxReadError('INVALID_XLSX', 'ZIP local header name does not match central directory.');
    }
    for (let k = 0; k < nameLen; k++) {
      if (bytes[localOffset + 30 + k] !== bytes[nameAt + k]) {
        throw new XlsxReadError('INVALID_XLSX', 'ZIP local header name does not match central directory.');
      }
    }

    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > cdOffset) {
      throw new XlsxReadError('INVALID_XLSX', 'ZIP entry data runs past the end of the XLSX archive.');
    }
    records.set(normalized, { method, dataStart, compressedSize, uncompressedSize, crc32 });
  }

  if (pos !== cdEnd) throw new XlsxReadError('INVALID_XLSX', 'ZIP central directory length mismatch in XLSX archive.');

  let totalInflated = 0;
  const cache = new Map<string, Uint8Array>();

  return {
    names,
    readEntry(path: string): Uint8Array | undefined {
      const key = path.replace(/\\/g, '/').replace(/^\/+/, '');
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      const rec = records.get(key);
      if (!rec) return undefined;
      const compressed = bytes.subarray(rec.dataStart, rec.dataStart + rec.compressedSize);
      const remaining = limits.maxInflatedBytes - totalInflated;
      const inflated = rec.method === 0
        ? compressed
        : inflateBounded(compressed, remaining, limits.maxInflatedBytes);
      totalInflated += inflated.length;
      if (totalInflated > limits.maxInflatedBytes) {
        throw new XlsxReadError(
          'XLSX_LIMIT_EXCEEDED',
          `The XLSX file exceeds the uncompressed size limit of ${Math.round(limits.maxInflatedBytes / (1024 * 1024))} MiB.`,
          { details: { limitKind: 'inflated', limit: limits.maxInflatedBytes } },
        );
      }
      if (inflated.length !== rec.uncompressedSize) {
        throw new XlsxReadError('INVALID_XLSX', `ZIP entry "${key}" uncompressed size does not match central directory.`);
      }
      if (computeCrc32(inflated) !== rec.crc32) {
        throw new XlsxReadError('INVALID_XLSX', `ZIP entry "${key}" failed CRC-32 integrity verification.`);
      }
      cache.set(key, inflated);
      return inflated;
    },
  };
}
