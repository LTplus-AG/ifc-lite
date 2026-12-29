/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IEEE 802.3 CRC-32, PNG/JPEG magic detection, and RGBA8-to-PNG encoding
 * shared by the USDZ archive writer and textured stage builder.
 */

import { zlibSync } from 'fflate';
import { USDZ_DEFAULTS, UsdzExportError } from './usdz-types.js';

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** Compute standard IEEE 802.3 CRC-32 over a byte slice. */
export function computeCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Deterministic 64-bit FNV-1a hex digest for texture content deduplication. */
export function computeFnv1a64Hex(data: Uint8Array): string {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < data.length; i++) {
    hash ^= BigInt(data[i]);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}

/** Return true if a PNG buffer declares an alpha channel (IHDR colour type 4/6 or tRNS chunk). */
export function pngHasAlphaChannel(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 26 || detectImageExtension(bytes) !== 'png') return false;
  const colorType = bytes[25];
  if (colorType === 4 || colorType === 6) return true;
  // Walk chunk headers looking for tRNS before IDAT.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  while (pos + 12 <= bytes.byteLength) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    if (type === 'tRNS') return true;
    if (type === 'IDAT' || type === 'IEND') break;
    pos += 12 + len;
  }
  return false;
}

/** Detect PNG or JPEG image format from magic bytes; returns null for unrecognized bytes. */
export function detectImageExtension(bytes: Uint8Array): 'png' | 'jpg' | null {
  if (bytes.byteLength >= 8) {
    let isPng = true;
    for (let i = 0; i < 8; i++) {
      if (bytes[i] !== PNG_SIGNATURE[i]) {
        isPng = false;
        break;
      }
    }
    if (isPng) return 'png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }
  return null;
}

function pngChunk(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.byteLength, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(payload, 8);
  const crc = computeCrc32(out.subarray(4, 8 + payload.byteLength));
  view.setUint32(8 + payload.byteLength, crc, false);
  return out;
}

/** Encode top-down straight-alpha RGBA8 pixels into a valid PNG image buffer. */
export function encodeRgbaToPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > USDZ_DEFAULTS.maxTextureDimension ||
    height > USDZ_DEFAULTS.maxTextureDimension
  ) {
    throw new UsdzExportError(
      'INVALID_TEXTURE',
      `Invalid RGBA texture dimensions: ${width}x${height} (must be 1..${USDZ_DEFAULTS.maxTextureDimension}).`,
    );
  }
  const expected = width * height * 4;
  if (rgba.byteLength !== expected) {
    throw new UsdzExportError(
      'INVALID_TEXTURE',
      `RGBA texture buffer length (${rgba.byteLength}) does not match ${width}x${height}x4 (${expected}).`,
    );
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA colour type
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filter
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const dst = y * (1 + stride);
    raw[dst] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), dst + 1);
  }

  const compressed = zlibSync(raw, { level: 6 });
  const cIhdr = pngChunk('IHDR', ihdr);
  const cIdat = pngChunk('IDAT', compressed);
  const cIend = pngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(8 + cIhdr.byteLength + cIdat.byteLength + cIend.byteLength);
  let off = 0;
  png.set(PNG_SIGNATURE, off); off += 8;
  png.set(cIhdr, off); off += cIhdr.byteLength;
  png.set(cIdat, off); off += cIdat.byteLength;
  png.set(cIend, off);
  return png;
}
