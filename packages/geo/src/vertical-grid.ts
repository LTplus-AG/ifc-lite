/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cryptographically pinned binary vertical datum / geoid shift grid (`IFCG` v1).
 *
 * Wire-compatible with `rust/context/src/geoid.rs` so both Rust/WASM and pure-TS
 * `@ifc-lite/geo` consumers evaluate identical shift grids with strict SHA-256
 * verification and nodata refusal.
 */

const MAGIC = [0x49, 0x46, 0x43, 0x47] as const; // "IFCG"
const MAX_GRID_BYTES = 32 * 1024 * 1024;
const MAX_DIM = 8_192;

export interface GeoidGridHeader {
  grid_id: string;
  source_vertical_crs: string;
  target_vertical_crs: string;
  /** Geographic bounds [west, south, east, north] in WGS84 degrees. */
  bounds: [number, number, number, number];
  cols: number;
  rows: number;
  nodata: number;
  accuracy_metres: number;
  attribution: string;
}

export interface VerticalShiftGrid {
  readonly gridId: string;
  readonly sourceVerticalCrs: string;
  readonly targetVerticalCrs: string;
  readonly sha256: string;
  readonly accuracyMetres: number;
  readonly bounds: readonly [number, number, number, number];
  readonly attribution?: string;
  /** Shift (target_z - source_z) in metres at WGS84 (lon, lat), or null on nodata/out-of-bounds. */
  evaluate(lon: number, lat: number): number | null;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  let { crypto } = globalThis as { crypto?: Crypto };
  if (!crypto?.subtle) {
    // Browsers have it only on https pages and localhost.
    if (typeof document !== 'undefined' || typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined') {
      throw new Error('Checking a geoid grid needs Web Crypto, which browsers offer only on secure (https) pages');
    }
    // Node 18 has Web Crypto, but not as a global. The name is a variable so that
    // browser bundlers leave this import alone.
    const nodeCrypto = 'node:crypto';
    ({ webcrypto: crypto } = await import(/* @vite-ignore */ nodeCrypto) as { webcrypto: Crypto });
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function validateHeader(header: GeoidGridHeader): void {
  if (!header || typeof header !== 'object' || typeof header.grid_id !== 'string'
    || typeof header.source_vertical_crs !== 'string' || typeof header.target_vertical_crs !== 'string'
    || typeof header.attribution !== 'string') {
    throw new RangeError('geoid grid header requires string grid_id, source_vertical_crs, target_vertical_crs and attribution');
  }
  if (!Array.isArray(header.bounds) || header.bounds.length !== 4) {
    throw new RangeError('geoid grid bounds must have four entries');
  }
  if (!Number.isInteger(header.cols) || !Number.isInteger(header.rows)
    || header.cols < 2 || header.rows < 2 || header.cols > MAX_DIM || header.rows > MAX_DIM) {
    throw new RangeError('geoid grid dimensions must be integers in 2..8192');
  }
  const [w, s, e, n] = header.bounds;
  if (![w, s, e, n].every(Number.isFinite) || w >= e || s >= n) {
    throw new RangeError('geoid grid bounds must be finite ordered [west, south, east, north]');
  }
  if (!Number.isFinite(header.accuracy_metres) || header.accuracy_metres < 0) {
    throw new RangeError('invalid geoid grid accuracy_metres');
  }
  if (!Number.isFinite(header.nodata)) {
    throw new RangeError('geoid grid nodata must be a finite number');
  }
}

/** Encode a header + float32 shift lattice into compact `IFCG` v1 binary format. */
export async function encodeIfcgGeoidGrid(
  header: GeoidGridHeader,
  values: Float32Array | readonly number[],
): Promise<{ bytes: Uint8Array; sha256: string }> {
  validateHeader(header);
  const expected = header.cols * header.rows;
  if (values.length !== expected) {
    throw new RangeError('geoid grid value count does not match cols * rows');
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(header));
  const total = 12 + jsonBytes.byteLength + expected * 4;
  if (total > MAX_GRID_BYTES) {
    throw new RangeError('geoid grid exceeds 32 MiB cap');
  }
  const bytes = new Uint8Array(total);
  bytes.set(MAGIC, 0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(4, 1, true);
  view.setUint32(8, jsonBytes.byteLength, true);
  bytes.set(jsonBytes, 12);
  let offset = 12 + jsonBytes.byteLength;
  for (let i = 0; i < expected; i += 1) {
    view.setFloat32(offset, values[i]!, true);
    offset += 4;
  }
  const sha256 = await sha256Hex(bytes);
  return { bytes, sha256 };
}

/** Decode and verify an `IFCG` v1 binary geoid shift grid. Refuses digest mismatch or malformed payloads. */
export async function decodeIfcgGeoidGrid(
  source: Uint8Array,
  expectedSha256?: string,
): Promise<VerticalShiftGrid> {
  if (source.byteLength < 12 || source.byteLength > MAX_GRID_BYTES) {
    throw new Error('invalid IFCG geoid grid header or size');
  }
  // Own copy: the caller could change its buffer while the digest is computed.
  const bytes = new Uint8Array(source);
  if (bytes[0] !== MAGIC[0] || bytes[1] !== MAGIC[1] || bytes[2] !== MAGIC[2] || bytes[3] !== MAGIC[3]) {
    throw new Error('invalid IFCG geoid grid header or size');
  }
  const actualSha = await sha256Hex(bytes);
  if (expectedSha256 !== undefined && actualSha.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error('geoid grid SHA-256 digest mismatch');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== 1) throw new Error(`unsupported IFCG geoid version ${version}`);
  const jsonLen = view.getUint32(8, true);
  const dataStart = 12 + jsonLen;
  if (dataStart > bytes.byteLength) throw new Error('truncated IFCG header');
  const header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(12, dataStart))) as GeoidGridHeader;
  validateHeader(header);
  const count = header.cols * header.rows;
  if (bytes.byteLength - dataStart !== count * 4) {
    throw new Error('geoid grid payload length mismatch');
  }
  const values = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    values[i] = view.getFloat32(dataStart + i * 4, true);
  }
  const [w, s, e, n] = header.bounds;
  const cols = header.cols;
  const rows = header.rows;
  const nodata = Math.fround(header.nodata);

  return {
    gridId: header.grid_id,
    sourceVerticalCrs: header.source_vertical_crs,
    targetVerticalCrs: header.target_vertical_crs,
    sha256: actualSha,
    accuracyMetres: header.accuracy_metres,
    bounds: [w, s, e, n] as const,
    attribution: header.attribution,
    evaluate(lon: number, lat: number): number | null {
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < w || lon > e || lat < s || lat > n) {
        return null;
      }
      const fx = ((lon - w) / (e - w)) * (cols - 1);
      const fy = ((lat - s) / (n - s)) * (rows - 1);
      const c0 = Math.min(Math.floor(fx), cols - 2);
      const r0 = Math.min(Math.floor(fy), rows - 2);
      const tx = Math.max(0, Math.min(1, fx - c0));
      const ty = Math.max(0, Math.min(1, fy - r0));
      const sample = (r: number, c: number): number | null => {
        const v = values[r * cols + c]!;
        return !Number.isFinite(v) || v === nodata ? null : v;
      };
      const v00 = sample(r0, c0);
      const v10 = sample(r0, c0 + 1);
      const v01 = sample(r0 + 1, c0);
      const v11 = sample(r0 + 1, c0 + 1);
      if (v00 === null || v10 === null || v01 === null || v11 === null) return null;
      const bottom = v00 + (v10 - v00) * tx;
      const top = v01 + (v11 - v01) * tx;
      return bottom + (top - bottom) * ty;
    },
  };
}
