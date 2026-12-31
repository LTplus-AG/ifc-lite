/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Uncompressed, 64-byte-aligned ZIP (USDZ) archive writer and reader/validator.
 *
 * Follows the OpenUSD USDZ package specification:
 *   1. Entry #0 MUST be a native USD file (.usda / .usd / .usdc).
 *   2. Every entry MUST use compression method 0 (STORE / uncompressed) with no
 *      encryption and no data descriptor (flags bit 3 == 0).
 *   3. Every entry's raw data payload MUST begin at a byte offset divisible by 64,
 *      achieved via a standard ZIP extra field (header ID 0x1986) in the local
 *      file header.
 */

import { computeCrc32 } from './usdz-png.js';
import {
  USDZ_DEFAULTS,
  UsdzExportError,
  type UsdzArchiveEntry,
  type UsdzArchiveEntryInfo,
  type UsdzArchiveReport,
} from './usdz-types.js';

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const USDZ_EXTRA_FIELD_ID = 0x1986;
const USDZ_ALIGNMENT = 64;
const ZIP32_MAX_BYTES = 0xffffffff;
const ZIP32_MAX_ENTRIES = 0xffff;
const ZIP_FLAG_ENCRYPTED = 0x0001;
const ZIP_FLAG_DATA_DESCRIPTOR = 0x0008;
const ZIP_FLAG_UTF8 = 0x0800;

/** Validate an archive entry path for USDZ safety (relative, forward-slash, no traversal). */
export function validateUsdzEntryName(name: string): void {
  if (!name || name.length > 512) {
    throw new UsdzExportError('UNSAFE_TEXTURE_PATH', `Invalid USDZ entry name: "${name}"`);
  }
  if (
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.includes('\\') ||
    name.includes('\0') ||
    /^[A-Za-z]:/.test(name) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(name)
  ) {
    throw new UsdzExportError('UNSAFE_TEXTURE_PATH', `Unsafe USDZ entry path: "${name}"`);
  }
  for (const segment of name.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new UsdzExportError('UNSAFE_TEXTURE_PATH', `Invalid path segment in USDZ entry: "${name}"`);
    }
  }
}

export function isNativeUsdFilename(name: string): boolean {
  return /\.(usda|usd|usdc)$/i.test(name);
}

/** Extra field length (0 or >= 4) so `(localHeaderOffset + 30 + nameLen + extraLen) % 64 === 0`. */
function alignmentExtraLength(localHeaderOffset: number, nameByteLength: number): number {
  const rem = (localHeaderOffset + 30 + nameByteLength) % USDZ_ALIGNMENT;
  if (rem === 0) return 0;
  const needed = USDZ_ALIGNMENT - rem;
  return needed >= 4 ? needed : needed + USDZ_ALIGNMENT;
}

/** Pack entries into an uncompressed (method 0 STORE), 64-byte-aligned USDZ ZIP archive. */
export function writeUsdzArchive(
  entries: readonly UsdzArchiveEntry[],
  limits: { maxArchiveBytes?: number; maxEntries?: number } = {},
): Uint8Array {
  const rawMaxBytes = limits.maxArchiveBytes ?? USDZ_DEFAULTS.maxArchiveBytes;
  const rawMaxEntries = limits.maxEntries ?? USDZ_DEFAULTS.maxEntries;
  if (!Number.isFinite(rawMaxBytes) || rawMaxBytes < 1) {
    throw new UsdzExportError('INVALID_OPTION', `maxArchiveBytes must be a positive number, got ${rawMaxBytes}`);
  }
  if (!Number.isInteger(rawMaxEntries) || rawMaxEntries < 1) {
    throw new UsdzExportError('INVALID_OPTION', `maxEntries must be a positive integer, got ${rawMaxEntries}`);
  }
  const maxArchiveBytes = Math.min(rawMaxBytes, ZIP32_MAX_BYTES);
  const maxEntries = Math.min(rawMaxEntries, ZIP32_MAX_ENTRIES);

  if (entries.length === 0) {
    throw new UsdzExportError('INVALID_ARCHIVE', 'USDZ archive must contain at least one entry.');
  }
  if (entries.length > maxEntries) {
    throw new UsdzExportError(
      'LIMIT_EXCEEDED',
      `USDZ archive entry count (${entries.length}) exceeds maxEntries (${maxEntries}).`,
    );
  }
  if (!isNativeUsdFilename(entries[0].name)) {
    throw new UsdzExportError(
      'INVALID_ARCHIVE',
      `First USDZ archive entry must be a native USD file (.usda/.usd/.usdc), got "${entries[0].name}".`,
    );
  }

  const encoder = new TextEncoder();
  const seenNames = new Set<string>();
  interface PreparedEntry {
    nameBytes: Uint8Array;
    flags: number;
    data: Uint8Array;
    crc: number;
    localHeaderOffset: number;
    extraLen: number;
  }

  const prepared: PreparedEntry[] = [];
  let cursor = 0;

  for (const entry of entries) {
    validateUsdzEntryName(entry.name);
    if (seenNames.has(entry.name)) {
      throw new UsdzExportError('INVALID_ARCHIVE', `Duplicate USDZ archive entry: "${entry.name}"`);
    }
    seenNames.add(entry.name);

    const nameBytes = encoder.encode(entry.name);
    if (nameBytes.length > 0xffff) {
      throw new UsdzExportError('LIMIT_EXCEEDED', `USDZ entry name exceeds ZIP32 length limit: "${entry.name}"`);
    }
    let nonAscii = false;
    for (let k = 0; k < nameBytes.length; k++) {
      if (nameBytes[k] >= 0x80) { nonAscii = true; break; }
    }
    const extraLen = alignmentExtraLength(cursor, nameBytes.length);
    const localHeaderOffset = cursor;
    cursor += 30 + nameBytes.length + extraLen + entry.data.byteLength;
    if (cursor > maxArchiveBytes) {
      throw new UsdzExportError(
        'LIMIT_EXCEEDED',
        `USDZ archive size exceeds maxArchiveBytes limit (${maxArchiveBytes} bytes).`,
      );
    }

    prepared.push({
      nameBytes,
      flags: nonAscii ? ZIP_FLAG_UTF8 : 0,
      data: entry.data,
      crc: computeCrc32(entry.data),
      localHeaderOffset,
      extraLen,
    });
  }

  const centralDirOffset = cursor;
  let centralDirSize = 0;
  for (const item of prepared) centralDirSize += 46 + item.nameBytes.length;
  const totalSize = centralDirOffset + centralDirSize + 22;
  if (totalSize > maxArchiveBytes) {
    throw new UsdzExportError(
      'LIMIT_EXCEEDED',
      `USDZ archive size (${totalSize} bytes) exceeds maxArchiveBytes limit (${maxArchiveBytes} bytes).`,
    );
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (const item of prepared) {
    view.setUint32(pos, LOCAL_FILE_HEADER_SIG, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, item.flags, true);
    view.setUint16(pos + 12, 0x5421, true);
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.data.byteLength, true);
    view.setUint32(pos + 22, item.data.byteLength, true);
    view.setUint16(pos + 26, item.nameBytes.length, true);
    view.setUint16(pos + 28, item.extraLen, true);
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
    if (item.extraLen > 0) {
      view.setUint16(pos, USDZ_EXTRA_FIELD_ID, true);
      view.setUint16(pos + 2, item.extraLen - 4, true);
      pos += item.extraLen;
    }
    out.set(item.data, pos);
    pos += item.data.byteLength;
  }

  for (const item of prepared) {
    view.setUint32(pos, CENTRAL_DIR_HEADER_SIG, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, item.flags, true);
    view.setUint16(pos + 14, 0x5421, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.data.byteLength, true);
    view.setUint32(pos + 24, item.data.byteLength, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint32(pos + 42, item.localHeaderOffset, true);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
  }

  view.setUint32(pos, EOCD_SIG, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralDirSize, true);
  view.setUint32(pos + 16, centralDirOffset, true);

  return out;
}

/** Read a USDZ archive back into its entries and inspect USDZ spec compliance. */
export function readUsdzArchive(
  bytes: Uint8Array,
  limits: { maxEntries?: number; maxArchiveBytes?: number } = {},
): { entries: UsdzArchiveEntry[]; report: UsdzArchiveReport } {
  const maxEntries = Math.min(limits.maxEntries ?? USDZ_DEFAULTS.maxEntries, ZIP32_MAX_ENTRIES);
  const maxArchiveBytes = Math.min(limits.maxArchiveBytes ?? USDZ_DEFAULTS.maxArchiveBytes, ZIP32_MAX_BYTES);
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new UsdzExportError('INVALID_OPTION', `maxEntries must be a positive integer, got ${limits.maxEntries}`);
  }
  if (!Number.isFinite(maxArchiveBytes) || maxArchiveBytes < 1) {
    throw new UsdzExportError('INVALID_OPTION', `maxArchiveBytes must be a positive number, got ${limits.maxArchiveBytes}`);
  }
  if (bytes.byteLength > maxArchiveBytes) {
    throw new UsdzExportError('LIMIT_EXCEEDED', `USDZ archive size (${bytes.byteLength} bytes) exceeds limit (${maxArchiveBytes} bytes).`);
  }
  if (bytes.byteLength < 22) {
    throw new UsdzExportError('INVALID_ARCHIVE', 'USDZ archive is too small to contain a valid ZIP EOCD.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.byteLength - 65557);
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen <= bytes.byteLength) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new UsdzExportError('INVALID_ARCHIVE', 'USDZ archive is missing the ZIP End of Central Directory.');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  if (entryCount === 0xffff || centralDirSize === 0xffffffff || centralDirOffset === 0xffffffff) {
    throw new UsdzExportError('LIMIT_EXCEEDED', 'USDZ ZIP64 archive exceeds supported ZIP32 limits.');
  }
  if (entryCount > maxEntries) {
    throw new UsdzExportError('LIMIT_EXCEEDED', `USDZ archive entry count (${entryCount}) exceeds limit (${maxEntries}).`);
  }
  if (centralDirOffset + centralDirSize > eocdOffset) {
    throw new UsdzExportError('INVALID_ARCHIVE', 'USDZ Central Directory extends past EOCD.');
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: UsdzArchiveEntry[] = [];
  const infos: UsdzArchiveEntryInfo[] = [];
  const errors: string[] = [];
  const occupiedSpans: Array<{ start: number; end: number }> = [];
  let totalPayloadBytes = 0;
  let cdPos = centralDirOffset;

  for (let i = 0; i < entryCount; i++) {
    if (cdPos + 46 > centralDirOffset + centralDirSize) {
      throw new UsdzExportError('INVALID_ARCHIVE', `Truncated Central Directory entry at index ${i}.`);
    }
    if (view.getUint32(cdPos, true) !== CENTRAL_DIR_HEADER_SIG) {
      throw new UsdzExportError('INVALID_ARCHIVE', `Invalid Central Directory signature at index ${i}.`);
    }
    const cdFlags = view.getUint16(cdPos + 8, true);
    const cdMethod = view.getUint16(cdPos + 10, true);
    const cdCrc = view.getUint32(cdPos + 16, true);
    const cdCompSize = view.getUint32(cdPos + 20, true);
    const cdUncompSize = view.getUint32(cdPos + 24, true);
    const cdNameLen = view.getUint16(cdPos + 28, true);
    const cdExtraLen = view.getUint16(cdPos + 30, true);
    const cdCommentLen = view.getUint16(cdPos + 32, true);
    const localHeaderOffset = view.getUint32(cdPos + 42, true);
    cdPos += 46;
    if (cdPos + cdNameLen + cdExtraLen + cdCommentLen > centralDirOffset + centralDirSize) {
      throw new UsdzExportError('INVALID_ARCHIVE', `Truncated Central Directory metadata at index ${i}.`);
    }

    let name: string;
    try {
      name = decoder.decode(bytes.subarray(cdPos, cdPos + cdNameLen));
    } catch {
      throw new UsdzExportError('INVALID_ARCHIVE', `Invalid UTF-8 entry name at index ${i}.`);
    }
    cdPos += cdNameLen + cdExtraLen + cdCommentLen;

    if (cdCompSize === 0xffffffff || cdUncompSize === 0xffffffff) {
      throw new UsdzExportError('LIMIT_EXCEEDED', `USDZ entry "${name}" uses ZIP64 size markers beyond limit.`);
    }
    if (localHeaderOffset + 30 > centralDirOffset) {
      throw new UsdzExportError('INVALID_ARCHIVE', `Local file header out of bounds for "${name}".`);
    }
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      throw new UsdzExportError('INVALID_ARCHIVE', `Invalid Local File Header signature for "${name}".`);
    }
    const lfFlags = view.getUint16(localHeaderOffset + 6, true);
    const lfMethod = view.getUint16(localHeaderOffset + 8, true);
    const lfNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataOffset = localHeaderOffset + 30 + lfNameLen + lfExtraLen;
    const entryEnd = dataOffset + cdCompSize;
    if (entryEnd > centralDirOffset) {
      throw new UsdzExportError('INVALID_ARCHIVE', `Entry payload out of bounds for "${name}".`);
    }
    for (const span of occupiedSpans) {
      if (localHeaderOffset < span.end && entryEnd > span.start) {
        throw new UsdzExportError('INVALID_ARCHIVE', `Overlapping USDZ archive entry "${name}" at offset ${localHeaderOffset}.`);
      }
    }
    occupiedSpans.push({ start: localHeaderOffset, end: entryEnd });
    totalPayloadBytes += cdCompSize;
    if (totalPayloadBytes > maxArchiveBytes) {
      throw new UsdzExportError('LIMIT_EXCEEDED', `USDZ archive payload bytes (${totalPayloadBytes}) exceed limit (${maxArchiveBytes}).`);
    }

    const data = bytes.slice(dataOffset, entryEnd);
    const actualCrc = computeCrc32(data);
    const aligned64 = dataOffset % USDZ_ALIGNMENT === 0;

    if (cdMethod !== 0 || lfMethod !== 0) errors.push(`Entry "${name}" is compressed (method ${lfMethod}); USDZ requires method 0 (STORE).`);
    if ((cdFlags & ZIP_FLAG_ENCRYPTED) !== 0 || (lfFlags & ZIP_FLAG_ENCRYPTED) !== 0) errors.push(`Entry "${name}" is encrypted (flag bit 0 set); USDZ forbids encryption.`);
    if ((cdFlags & ZIP_FLAG_DATA_DESCRIPTOR) !== 0 || (lfFlags & ZIP_FLAG_DATA_DESCRIPTOR) !== 0) errors.push(`Entry "${name}" sets data descriptor flag bit 3.`);
    if (cdCompSize !== cdUncompSize) errors.push(`Entry "${name}" compressed size (${cdCompSize}) != uncompressed size (${cdUncompSize}).`);
    if (!aligned64) errors.push(`Entry "${name}" data offset ${dataOffset} is not 64-byte aligned.`);
    if (actualCrc !== cdCrc) errors.push(`Entry "${name}" CRC-32 mismatch.`);

    entries.push({ name, data });
    infos.push({
      name, compressionMethod: lfMethod, flags: lfFlags, crc32: actualCrc, expectedCrc32: cdCrc,
      size: data.byteLength, localHeaderOffset, dataOffset, aligned64,
    });
  }

  const rootStageName = entries[0]?.name ?? '';
  if (!isNativeUsdFilename(rootStageName)) {
    errors.push(`Root entry "${rootStageName}" is not a native USD stage (.usda/.usd/.usdc).`);
  }

  let upAxis: string | null = null;
  let metersPerUnit: number | null = null;
  const referencedAssets: string[] = [];
  const missingAssets: string[] = [];
  const entryNames = new Set(entries.map((e) => e.name));

  const isCrate = (d: Uint8Array) => d.byteLength >= 8 && d[0] === 0x50 && d[1] === 0x58 && d[2] === 0x52 && d[3] === 0x2d && d[4] === 0x55 && d[5] === 0x53 && d[6] === 0x44 && d[7] === 0x43;
  if (entries[0] && /\.(usda|usd)$/i.test(entries[0].name) && !(/\.usd$/i.test(entries[0].name) && isCrate(entries[0].data))) {
    let usda: string;
    try { usda = decoder.decode(entries[0].data); } catch {
      throw new UsdzExportError('INVALID_ARCHIVE', `Root stage "${entries[0].name}" is not valid UTF-8 USDA text.`);
    }
    const stageDir = rootStageName.includes('/') ? rootStageName.slice(0, rootStageName.lastIndexOf('/') + 1) : '';
    const upMatch = /\bupAxis\s*=\s*"([XYZ])"/.exec(usda);
    if (upMatch) upAxis = upMatch[1];
    const mpuMatch = /\bmetersPerUnit\s*=\s*([0-9.eE+-]+)/.exec(usda);
    if (mpuMatch) {
      const parsed = Number(mpuMatch[1]);
      if (Number.isFinite(parsed)) metersPerUnit = parsed;
    }
    const assetRe = /asset\s+inputs:file\s*=\s*@([^@]+)@/g;
    let m: RegExpExecArray | null;
    while ((m = assetRe.exec(usda)) !== null) {
      const refPath = stageDir + m[1].replace(/^\.\//, '');
      referencedAssets.push(refPath);
      if (!entryNames.has(refPath)) {
        missingAssets.push(refPath);
        errors.push(`Referenced texture asset "${refPath}" is missing from the USDZ archive.`);
      }
    }
  }

  return {
    entries,
    report: {
      valid: errors.length === 0,
      errors,
      entries: infos,
      rootStageName,
      upAxis,
      metersPerUnit,
      referencedAssets,
      missingAssets,
    },
  };
}
