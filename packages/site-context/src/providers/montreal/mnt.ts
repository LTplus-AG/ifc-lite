/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import type { CityModelSource } from '../../city-model.js';
import {
  MONTREAL_CRS,
  MONTREAL_MNT_ARCHIVES,
  MONTREAL_MNT_CATALOG_URL,
  MONTREAL_MNT_DATASET,
  MONTREAL_NATIVE_BOUNDS,
  MONTREAL_VERTICAL_CRS,
  montrealSource,
} from './catalog.js';
import {
  coverage,
  intersectsBounds,
  MontrealDatumError,
  montrealError,
  montrealRequest,
  SRS_NAME_ATTR,
  verifyMontrealSrsName,
  type MontrealAreaOptions,
} from './request.js';
import { inflateSingleGmlZip } from './zip.js';

const MAX_ARCHIVES = 4;
/** Sized for the largest verified borough TINs (CDN-NDG 43.5 MB, Ville-Marie 40.4 MB). */
const MAX_ARCHIVE_BYTES = 56 * 1024 * 1024;
const MAX_TRANSFER = 96 * 1024 * 1024;
const MAX_EXPANDED_TIN = 384 * 1024 * 1024;
const MAX_GRID_SIDE = 201;
const MIN_ELEVATION = -50;
const MAX_ELEVATION = 500;
const BARY_EPS = 1e-9;
const MAX_SRS_CARRY = 4096;
const KEYWORD_OVERLAP = 24;

function gridBounds(bounds: ContextBounds): ContextBounds {
  const [w, s, e, n] = bounds;
  const [minX, minY, maxX, maxY] = MONTREAL_NATIVE_BOUNDS;
  const x = Math.max(minX, Math.min(maxX - 2, Math.floor(w)));
  const y = Math.max(minY, Math.min(maxY - 2, Math.floor(s)));
  return [x, y, Math.min(maxX, Math.max(x + 2, Math.ceil(e))), Math.min(maxY, Math.max(y + 2, Math.ceil(n)))];
}

function sampledAxis(start: number, end: number, step: number): number[] {
  const axis = [start];
  for (let next = Math.ceil((start + 1) / step) * step; next < end - 1; next += step) axis.push(next);
  axis.push(end - 1);
  return axis;
}

function rasterizeTriangle(
  v: number[],
  extent: ContextBounds,
  xs: number[],
  ys: number[],
  zs: Float64Array,
  valid: Uint8Array,
): void {
  const [ax, ay, az, bx, by, bz, cx, cy, cz] = v;
  const triMinX = Math.min(ax, bx, cx), triMaxX = Math.max(ax, bx, cx);
  const triMinY = Math.min(ay, by, cy), triMaxY = Math.max(ay, by, cy);
  if (triMaxX < extent[0] || triMinX > extent[2] || triMaxY < extent[1] || triMinY > extent[3]) return;
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const det = ux * vy - vx * uy;
  if (Math.abs(det) < 1e-10) return;
  const invDet = 1 / det;
  const width = xs.length;
  for (let row = 0; row < ys.length; row++) {
    const py = ys[row] + 0.5;
    if (py < triMinY - 1e-6 || py > triMaxY + 1e-6) continue;
    const dy = py - ay;
    for (let col = 0; col < width; col++) {
      const px = xs[col] + 0.5;
      if (px < triMinX - 1e-6 || px > triMaxX + 1e-6) continue;
      const dx = px - ax;
      const l = (dx * vy - dy * vx) * invDet;
      const m = (dy * ux - dx * uy) * invDet;
      if (l >= -BARY_EPS && m >= -BARY_EPS && l + m <= 1 + BARY_EPS) {
        const z = az + l * uz + m * vz;
        if (!Number.isFinite(z)) continue;
        const idx = row * width + col;
        zs[idx] = z;
        valid[idx] = 1;
      }
    }
  }
}

function scanChunkSecurity(text: string): number {
  if (/<!DOCTYPE/i.test(text)) throw new Error('Montréal MNT TIN contains forbidden DTD');
  let lastEnd = 0;
  for (const match of text.matchAll(SRS_NAME_ATTR)) {
    verifyMontrealSrsName(match[2], 'Montréal MNT');
    lastEnd = (match.index ?? 0) + match[0].length;
  }
  return lastEnd;
}

function nextScanTail(window: string, lastEnd: number, final: boolean): string {
  const after = window.slice(lastEnd);
  const pending = /\bsrsName\s*=/.exec(after);
  if (pending) {
    const carry = after.slice(pending.index);
    if (final) throw new Error('Montréal MNT contains an unclosed srsName declaration');
    if (carry.length > MAX_SRS_CARRY) throw new Error('Montréal MNT srsName declaration exceeds header scan budget');
    return carry;
  }
  if (!final) {
    const trailingKey = /\bsrsName\s*$/.exec(after);
    if (trailingKey) {
      const carry = after.slice(trailingKey.index);
      if (carry.length > MAX_SRS_CARRY) throw new Error('Montréal MNT srsName declaration exceeds header scan budget');
      return carry;
    }
  }
  return final ? '' : after.slice(Math.max(0, after.length - KEYWORD_OVERLAP));
}

function parsePosLists(
  carry: string,
  extent: ContextBounds,
  xs: number[],
  ys: number[],
  zs: Float64Array,
  valid: Uint8Array,
): { carry: string; triangles: number } {
  let cursor = 0;
  let triangles = 0;
  for (;;) {
    const open = carry.indexOf('<gml:posList', cursor);
    if (open < 0) break;
    const tagEnd = carry.indexOf('>', open);
    if (tagEnd < 0) break;
    const close = carry.indexOf('</gml:posList>', tagEnd + 1);
    if (close < 0) break;
    const raw = carry.slice(tagEnd + 1, close).trim();
    const values = raw.split(/\s+/).map(Number);
    if (values.length === 12 && values.every(Number.isFinite)) {
      const z0 = values[2], z1 = values[5], z2 = values[8];
      if (z0 < MIN_ELEVATION || z0 > MAX_ELEVATION || z1 < MIN_ELEVATION || z1 > MAX_ELEVATION
        || z2 < MIN_ELEVATION || z2 > MAX_ELEVATION) {
        throw new Error('Montréal MNT triangle elevation falls outside CGVD28 bounds');
      }
      rasterizeTriangle(values, extent, xs, ys, zs, valid);
      triangles += 1;
    }
    cursor = close + '</gml:posList>'.length;
  }
  const nextOpen = carry.indexOf('<gml:posList', cursor);
  const nextCarry = nextOpen >= 0 ? carry.slice(nextOpen) : carry.slice(Math.max(cursor, carry.length - 64));
  if (nextCarry.length > 4096) throw new Error('Montréal MNT posList exceeds its XML framing budget');
  return { carry: nextCarry, triangles };
}

async function streamTinArchive(
  zip: Uint8Array,
  extent: ContextBounds,
  xs: number[],
  ys: number[],
  signal: AbortSignal,
  checkTime: () => void,
): Promise<{ triangles: number; zs: Float64Array; valid: Uint8Array }> {
  const count = xs.length * ys.length;
  const zs = new Float64Array(count);
  const valid = new Uint8Array(count);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let carry = '';
  let scanTail = '';
  let triangles = 0;
  let sawCityModelClose = false;
  for await (const chunk of inflateSingleGmlZip(zip, MAX_EXPANDED_TIN, signal)) {
    checkTime();
    const decoded = decoder.decode(chunk, { stream: true });
    // Scan every streamed chunk, carrying any unclosed srsName (bounded) so split declarations cannot slip through.
    const scanWindow = scanTail + decoded;
    if (/<\/(?:core:)?CityModel>/.test(scanWindow)) sawCityModelClose = true;
    const lastEnd = scanChunkSecurity(scanWindow);
    scanTail = nextScanTail(scanWindow, lastEnd, false);

    const parsed = parsePosLists(carry + decoded, extent, xs, ys, zs, valid);
    carry = parsed.carry;
    triangles += parsed.triangles;
  }
  const finalDecoded = decoder.decode();
  const rest = scanTail + finalDecoded;
  if (/<\/(?:core:)?CityModel>/.test(rest)) sawCityModelClose = true;
  const restEnd = scanChunkSecurity(rest);
  nextScanTail(rest, restEnd, true);
  const finalParsed = parsePosLists(carry + finalDecoded, extent, xs, ys, zs, valid);
  carry = finalParsed.carry;
  triangles += finalParsed.triangles;
  if (carry.includes('<gml:posList')) throw new Error('Montréal MNT contains an incomplete gml:posList');
  if (!sawCityModelClose) throw new Error('Montréal MNT CityGML document is incomplete (missing </CityModel>)');
  return { triangles, zs, valid };
}

export interface MontrealMntResult {
  bytes: Uint8Array | null;
  source: CityModelSource;
  coverage: ReturnType<typeof coverage>;
  usage: { requests: number; bytes: number; archives: number; triangles: number; samples: number; validSamples: number };
}

/**
 * Fetch Montréal 2015 bare-earth MNT TIN archives, interpolate onto a CGVD28 (EPSG:5713) cell-centre
 * height grid, and serialize JSON bytes for the shared Rust `buildHeightGridBytes` mesher.
 * Per-archive samples merge only after full integrity & datum verification; uncovered cells stay invalid.
 */
export async function fetchMontrealMnt(options: MontrealAreaOptions): Promise<MontrealMntResult> {
  const { bounds, signal, client, checkTime } = montrealRequest(options, MAX_ARCHIVES * 2, MAX_TRANSFER, 'no-store');
  const extent = gridBounds(bounds);
  const [w, s, e, n] = extent;
  const step = Math.max(1, Math.ceil(Math.max(e - w, n - s) / (MAX_GRID_SIDE - 2)));
  const xs = sampledAxis(w, e, step);
  const ys = sampledAxis(s, n, step);
  const positions = ys.flatMap(y => xs.map(x => [x + 0.5, y + 0.5, 0]));
  const valid = positions.map(() => false);
  const matching = MONTREAL_MNT_ARCHIVES.filter(entry => intersectsBounds(entry.bounds, extent));
  const candidates = matching.slice(0, MAX_ARCHIVES);
  const reasons: string[] = [];
  const usedArchives: string[] = [];
  let totalTriangles = 0;

  if (!matching.length) {
    reasons.push('Montréal MNT catalogue has no 2015 TIN archive covering this area.');
  } else if (matching.length > MAX_ARCHIVES) {
    reasons.push(`Montréal MNT selection capped at ${MAX_ARCHIVES} archives; ${matching.length - MAX_ARCHIVES} additional archive(s) omitted.`);
  }

  for (const archive of candidates) {
    if (client.exhausted()) {
      reasons.push(`Montréal MNT archive ${archive.id} omitted: transfer budget exhausted.`);
      continue;
    }
    try {
      const headSize = await client.headLength(archive.url);
      if (headSize !== null && (headSize > MAX_ARCHIVE_BYTES || headSize > client.remainingBytes())) {
        reasons.push(`Montréal MNT archive ${archive.id} omitted: archive size exceeds transfer budget.`);
        continue;
      }
      const zip = await client.getWhole(archive.url, MAX_ARCHIVE_BYTES);
      const result = await streamTinArchive(zip, extent, xs, ys, signal, checkTime);
      // Commit archive samples only after complete stream/CRC/datum verification succeeded.
      for (let i = 0; i < result.valid.length; i++) {
        if (result.valid[i]) {
          positions[i][2] = result.zs[i];
          valid[i] = true;
        }
      }
      if (result.triangles > 0) usedArchives.push(archive.id);
      totalTriangles += result.triangles;
    } catch (error) {
      checkTime();
      if (error instanceof MontrealDatumError) throw error;
      reasons.push(`Montréal MNT archive ${archive.id} omitted: ${montrealError(error)}`);
    }
  }

  checkTime();
  const validSamples = valid.filter(Boolean).length;
  if (validSamples < valid.length) {
    reasons.push(`Montréal MNT has ${valid.length - validSamples} missing samples in the requested grid.`);
  }
  if (bounds[0] < w || bounds[1] < s || bounds[2] > e || bounds[3] > n) {
    reasons.push('Montréal MNT grid was clipped to the service envelope.');
  }
  const source = montrealSource(MONTREAL_MNT_DATASET, 'HeightGrid', {
    catalogue: MONTREAL_MNT_CATALOG_URL,
    archives: usedArchives,
    verticalDatum: 'CGVD28',
    sampleStepMetres: step,
    nativeResolutionMetres: 1,
    sourceKind: 'DTM',
  });
  source.outputFrame = { crs: MONTREAL_CRS, verticalCrs: MONTREAL_VERTICAL_CRS };

  return {
    bytes: validSamples > 0
      ? new TextEncoder().encode(JSON.stringify({
        width: xs.length,
        height: ys.length,
        positions,
        valid,
        metadata: {
          referenceSystem: MONTREAL_CRS,
          verticalCrs: MONTREAL_VERTICAL_CRS,
          verticalDatum: 'CGVD28',
          archives: usedArchives,
          sampleStepMetres: step,
          sourceKind: 'DTM',
        },
      }))
      : null,
    source,
    coverage: coverage(bounds, reasons, validSamples > 0 && reasons.length === 0 ? extent : null),
    usage: {
      requests: client.requests,
      bytes: client.bytes,
      archives: usedArchives.length,
      triangles: totalTriangles,
      samples: valid.length,
      validSamples,
    },
  };
}
