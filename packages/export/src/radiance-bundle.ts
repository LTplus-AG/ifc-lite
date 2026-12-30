/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Radiance ZIP bundle packer and `.rad` / bundle parser for roundtrip verification.
 */

import { unzipSync, zipSync } from 'fflate';
import { parseRadiancePts } from './radiance-sensors.js';
import {
  RADIANCE_DEFAULTS,
  RadianceExportError,
  type ParsedRadianceBundle,
  type ParsedRadianceMaterial,
  type ParsedRadiancePolygon,
  type RadianceExportResult,
  type RadianceSensorPoint,
} from './radiance-types.js';

/** Pack a Radiance export result into a deterministic ZIP archive (fixed DOS epoch mtime). */
export function packRadianceBundle(result: RadianceExportResult): Uint8Array {
  const encoder = new TextEncoder();
  const entries: Record<string, Uint8Array> = {};
  for (const key of Object.keys(result.files).sort()) {
    entries[key] = encoder.encode(result.files[key]);
  }
  // Local midnight 1980-01-01 encodes to identical DOS time/date bytes (00 00 21 00) in every timezone.
  return zipSync(entries, { level: 6, mtime: new Date(1980, 0, 1, 0, 0, 0) });
}

/** Parse Radiance material and polygon primitives out of a `.rad` text file. */
export function parseRadianceRad(text: string): {
  materials: ParsedRadianceMaterial[];
  polygons: ParsedRadiancePolygon[];
} {
  const tokens: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    for (const tok of trimmed.split(/\s+/)) {
      if (tok) tokens.push(tok);
    }
  }

  const materials: ParsedRadianceMaterial[] = [];
  const polygons: ParsedRadiancePolygon[] = [];
  let i = 0;

  while (i < tokens.length) {
    if (i + 3 > tokens.length) {
      throw new RadianceExportError('INVALID_BUNDLE', 'Truncated Radiance primitive header.');
    }
    const modifier = tokens[i++];
    const primitive = tokens[i++];
    const id = tokens[i++];

    const readCount = (): number => {
      if (i >= tokens.length) {
        throw new RadianceExportError('INVALID_BUNDLE', `Truncated argument count for ${primitive} ${id}.`);
      }
      const count = Number(tokens[i++]);
      if (!Number.isInteger(count) || count < 0 || i + count > tokens.length) {
        throw new RadianceExportError('INVALID_BUNDLE', `Invalid argument count for ${primitive} ${id}.`);
      }
      return count;
    };

    const strCount = readCount();
    i += strCount;
    const intCount = readCount();
    i += intCount;
    const realCount = readCount();
    const reals: number[] = [];
    for (let k = 0; k < realCount; k++) {
      const v = Number(tokens[i++]);
      if (!Number.isFinite(v)) {
        throw new RadianceExportError('INVALID_BUNDLE', `Non-finite numeric argument in ${primitive} ${id}.`);
      }
      reals.push(v);
    }

    if (primitive === 'polygon') {
      if (reals.length < 9 || reals.length % 3 !== 0) {
        throw new RadianceExportError(
          'INVALID_BUNDLE',
          `Polygon ${id} has invalid vertex coordinate count ${reals.length}.`,
        );
      }
      const vertices: Array<[number, number, number]> = [];
      for (let k = 0; k < reals.length; k += 3) {
        vertices.push([reals[k], reals[k + 1], reals[k + 2]]);
      }
      polygons.push({ materialId: modifier, id, vertices });
    } else if (primitive === 'plastic' || primitive === 'metal' || primitive === 'glass' || primitive === 'trans') {
      materials.push({ modifier, primitive, id, args: reals });
    }
  }

  return { materials, polygons };
}

/**
 * Inspect ZIP central directory headers BEFORE inflating any payload so an
 * archive exceeding `maxFiles` or `maxBytes` (or containing unsafe paths or
 * ZIP64 overflow markers) is rejected without allocating inflated buffers.
 */
function precheckZipLimits(zipBytes: Uint8Array, maxBytes: number, maxFiles: number): void {
  const len = zipBytes.byteLength;
  if (len < 22) {
    throw new RadianceExportError('INVALID_BUNDLE', 'Failed to open Radiance ZIP bundle: archive is truncated.');
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, len);
  const searchStart = Math.max(0, len - 65557);
  let eocdPos = -1;
  for (let i = len - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen <= len) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new RadianceExportError('INVALID_BUNDLE', 'Failed to open Radiance ZIP bundle: missing end-of-central-directory record.');
  }

  if (eocdPos >= 20 && view.getUint32(eocdPos - 20, true) === 0x07064b50) {
    throw new RadianceExportError('LIMIT_EXCEEDED', 'Radiance ZIP64 bundles are not supported.');
  }

  const diskEntryCount = view.getUint16(eocdPos + 8, true);
  const entryCount = view.getUint16(eocdPos + 10, true);
  if (diskEntryCount !== entryCount) {
    throw new RadianceExportError('INVALID_BUNDLE', 'Radiance ZIP entry counts disagree.');
  }
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new RadianceExportError('LIMIT_EXCEEDED', 'Radiance ZIP64 bundle exceeds supported size/file limits.');
  }
  if (entryCount > maxFiles) {
    throw new RadianceExportError(
      'LIMIT_EXCEEDED',
      `Radiance bundle exceeds max file limit (${maxFiles}, found ${entryCount}).`,
    );
  }
  if (cdOffset + cdSize > eocdPos) {
    throw new RadianceExportError('INVALID_BUNDLE', 'Corrupt Radiance ZIP central directory bounds.');
  }

  const nameDecoder = new TextDecoder('utf-8', { fatal: false });
  let pos = cdOffset;
  let declaredTotal = 0;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdOffset + cdSize || view.getUint32(pos, true) !== 0x02014b50) {
      throw new RadianceExportError('INVALID_BUNDLE', 'Corrupt Radiance ZIP central directory entry.');
    }
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const nameEnd = pos + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new RadianceExportError('INVALID_BUNDLE', 'Truncated Radiance ZIP entry header.');
    }
    const name = nameDecoder.decode(zipBytes.subarray(pos + 46, nameEnd));
    if (name.startsWith('/') || name.includes('..') || name.includes('\\') || name.includes('\0')) {
      throw new RadianceExportError('INVALID_BUNDLE', `Unsafe path in Radiance bundle: "${name}"`);
    }
    if (uncompressedSize === 0xffffffff) {
      throw new RadianceExportError('LIMIT_EXCEEDED', `Radiance ZIP64 entry "${name}" exceeds uncompressed size limit.`);
    }
    declaredTotal += uncompressedSize;
    if (declaredTotal > maxBytes) {
      throw new RadianceExportError(
        'LIMIT_EXCEEDED',
        `Radiance bundle declares ${declaredTotal} uncompressed bytes, exceeding limit (${maxBytes} bytes).`,
      );
    }
    pos = nameEnd + extraLen + commentLen;
  }
}

/** Reopen and validate a packed Radiance ZIP bundle for roundtrip inspection. */
export function parseRadianceBundle(
  zipBytes: Uint8Array,
  maxBytes: number = RADIANCE_DEFAULTS.maxBundleUncompressedBytes,
): ParsedRadianceBundle {
  precheckZipLimits(zipBytes, maxBytes, RADIANCE_DEFAULTS.maxBundleFiles);

  let rawEntries: Record<string, Uint8Array>;
  try {
    rawEntries = unzipSync(zipBytes);
  } catch (err) {
    throw new RadianceExportError(
      'INVALID_BUNDLE',
      `Failed to open Radiance ZIP bundle: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const names = Object.keys(rawEntries);
  if (names.length > RADIANCE_DEFAULTS.maxBundleFiles) {
    throw new RadianceExportError(
      'LIMIT_EXCEEDED',
      `Radiance bundle exceeds max file limit (${RADIANCE_DEFAULTS.maxBundleFiles}).`,
    );
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files: Record<string, string> = {};
  let totalBytes = 0;
  for (const name of names) {
    if (name.startsWith('/') || name.includes('..') || name.includes('\\') || name.includes('\0')) {
      throw new RadianceExportError('INVALID_BUNDLE', `Unsafe path in Radiance bundle: "${name}"`);
    }
    const payload = rawEntries[name];
    totalBytes += payload.byteLength;
    if (totalBytes > maxBytes) {
      throw new RadianceExportError(
        'LIMIT_EXCEEDED',
        `Radiance bundle exceeds uncompressed size limit (${maxBytes} bytes).`,
      );
    }
    try {
      files[name] = decoder.decode(payload);
    } catch {
      throw new RadianceExportError('INVALID_BUNDLE', `Radiance bundle entry "${name}" contains invalid UTF-8 bytes.`);
    }
  }

  if (!files['materials.rad'] || !files['geometry.rad'] || !files['sky.rad']) {
    throw new RadianceExportError(
      'INVALID_BUNDLE',
      'Radiance bundle is missing one or more required files (materials.rad, geometry.rad, sky.rad).',
    );
  }

  const matParsed = parseRadianceRad(files['materials.rad']);
  const geomParsed = parseRadianceRad(files['geometry.rad']);
  const glazingParsed = files['glazing.rad'] ? parseRadianceRad(files['glazing.rad']) : { polygons: [] };
  const grids: Record<string, RadianceSensorPoint[]> = {};
  for (const [name, content] of Object.entries(files)) {
    if (name.startsWith('grids/') && name.endsWith('.pts')) {
      grids[name] = parseRadiancePts(content);
    }
  }

  return {
    files,
    materials: matParsed.materials,
    opaquePolygons: geomParsed.polygons,
    glazingPolygons: glazingParsed.polygons,
    grids,
    skyText: files['sky.rad'],
    rifText: files['scene.rif'],
  };
}
