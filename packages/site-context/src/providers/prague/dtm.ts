/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import type { CityModelSource } from '../../city-model.js';
import {
  parseIprMetadataCatalog,
  PRAGUE_CRS,
  PRAGUE_DTM_CATALOG_URL,
  PRAGUE_DTM_DATASET,
  PRAGUE_DTM_METADATA_URL,
  PRAGUE_NATIVE_BOUNDS,
  PRAGUE_VERTICAL_CRS,
  pragueSource,
  sm5SheetsForBounds,
} from './catalog.js';
import {
  coverage,
  createXmlTagScanner,
  PRAGUE_MAX_ELEVATION,
  PRAGUE_MIN_ELEVATION,
  pragueError,
  pragueRequest,
  type PragueAreaOptions,
} from './request.js';
import { streamSingleGmlZip } from './zip.js';

const MAX_SHEETS = 4;
const MAX_METADATA_BYTES = 1024 * 1024;
/** Sized for all 132 verified IPR Praha TIN sheets (1.27 MB – 17.55 MB stored ZIP). */
const MAX_SHEET_BYTES = 24 * 1024 * 1024;
const MAX_TRANSFER = 64 * 1024 * 1024;
const MAX_EXPANDED_TIN = 32 * 1024 * 1024;
const MAX_GRID_SIDE = 201;
const BARY_EPS = 1e-9;

function gridBounds(bounds: ContextBounds): ContextBounds {
  const [w, s, e, n] = bounds;
  const [minX, minY, maxX, maxY] = PRAGUE_NATIVE_BOUNDS;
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

async function streamTinArchive(
  zip: Uint8Array,
  sheetName: string,
  extent: ContextBounds,
  xs: number[],
  ys: number[],
  signal: AbortSignal,
  checkTime: () => void,
): Promise<{ triangles: number; nonTrianglePosLists: number; zs: Float64Array; valid: Uint8Array }> {
  const count = xs.length * ys.length;
  const zs = new Float64Array(count);
  const valid = new Uint8Array(count);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const tagScanner = createXmlTagScanner('Prague DTM', false);
  let carry = '';
  let triangles = 0;
  let nonTrianglePosLists = 0;
  for await (const chunk of streamSingleGmlZip(zip, MAX_EXPANDED_TIN, signal, sheetName)) {
    checkTime();
    const decoded = decoder.decode(chunk, { stream: true });
    tagScanner.feed(decoded);

    carry += decoded;
    let cursor = 0;
    for (;;) {
      const open = carry.indexOf('<gml:posList', cursor);
      if (open < 0) break;
      const tagEnd = carry.indexOf('>', open);
      if (tagEnd < 0) break;
      const close = carry.indexOf('</gml:posList>', tagEnd + 1);
      if (close < 0) break;
      const raw = carry.slice(tagEnd + 1, close).trim();
      const values = raw ? raw.split(/\s+/).map(Number) : [];
      if (values.length === 12 && values.every(Number.isFinite)
        && Math.abs(values[0] - values[9]) <= 1e-6
        && Math.abs(values[1] - values[10]) <= 1e-6
        && Math.abs(values[2] - values[11]) <= 1e-6) {
        const z0 = values[2], z1 = values[5], z2 = values[8];
        if (z0 < PRAGUE_MIN_ELEVATION || z0 > PRAGUE_MAX_ELEVATION
          || z1 < PRAGUE_MIN_ELEVATION || z1 > PRAGUE_MAX_ELEVATION
          || z2 < PRAGUE_MIN_ELEVATION || z2 > PRAGUE_MAX_ELEVATION) {
          throw new Error('Prague DTM triangle elevation falls outside Bpv bounds');
        }
        rasterizeTriangle(values, extent, xs, ys, zs, valid);
        triangles += 1;
      } else {
        nonTrianglePosLists += 1;
      }
      cursor = close + '</gml:posList>'.length;
    }
    const nextOpen = carry.indexOf('<gml:posList', cursor);
    carry = nextOpen >= 0 ? carry.slice(nextOpen) : carry.slice(Math.max(cursor, carry.length - 64));
    if (carry.length > 4096) throw new Error('Prague DTM posList exceeds its XML framing budget');
  }
  const rest = decoder.decode();
  if (rest) tagScanner.feed(rest);
  tagScanner.flush();
  if (!tagScanner.sawSrs) {
    throw new Error('Prague DTM TIN did not declare an srsName attribute');
  }
  return { triangles, nonTrianglePosLists, zs, valid };
}

export interface PragueDtmResult {
  bytes: Uint8Array | null;
  source: CityModelSource;
  coverage: ReturnType<typeof coverage>;
  usage: { requests: number; bytes: number; sheets: number; triangles: number; samples: number; validSamples: number };
}

/**
 * Fetch IPR Praha bare-earth CityGML 2.0 `TINRelief` sheets (`TER_<SM5>_gml.zip`), sample onto a
 * regular Bpv (`EPSG:8357`) cell-centre height grid via barycentric interpolation, and serialize
 * JSON bytes for the shared Rust `buildHeightGridBytes` mesher.
 * Per-sheet samples commit atomically only after full ZIP CRC-32 and datum verification succeed.
 */
export async function fetchPragueDtm(options: PragueAreaOptions): Promise<PragueDtmResult> {
  const { bounds, signal, client, checkTime, dispose } = pragueRequest(options, 1 + MAX_SHEETS, MAX_TRANSFER, 'no-store');
  const metadataUrl = options.metadataUrl ?? PRAGUE_DTM_METADATA_URL;
  const extent = gridBounds(bounds);
  const [w, s, e, n] = extent;
  const step = Math.max(1, Math.ceil(Math.max(e - w, n - s) / (MAX_GRID_SIDE - 2)));
  const xs = sampledAxis(w, e, step);
  const ys = sampledAxis(s, n, step);
  const positions = ys.flatMap(y => xs.map(x => [x + 0.5, y + 0.5, 0]));
  const valid = positions.map(() => false);
  const targetSheets = sm5SheetsForBounds(extent);
  const reasons: string[] = [];
  const usedSheets: string[] = [];
  let totalTriangles = 0;

  try {
    let catalog: ReturnType<typeof parseIprMetadataCatalog> | null = null;
    try {
      const rawMeta = await client.getBytes(metadataUrl, MAX_METADATA_BYTES, 'metadata');
      catalog = parseIprMetadataCatalog(new TextDecoder('utf-8', { fatal: true }).decode(rawMeta), 'terrain');
    } catch (error) {
      checkTime();
      reasons.push(`Prague DTM catalogue unavailable: ${pragueError(error)}`);
    }

    if (catalog) {
      const matching = targetSheets
        .map(sheet => catalog.get(sheet))
        .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
      const candidates = matching.slice(0, MAX_SHEETS);

      if (!matching.length) {
        reasons.push('Prague DTM catalogue has no TIN sheet covering this area.');
      } else {
        const missingSheets = targetSheets.filter(sheet => !catalog.has(sheet));
        if (missingSheets.length) {
          reasons.push(`Prague DTM catalogue omits sheet(s) ${missingSheets.join(', ')}.`);
        }
        if (matching.length > MAX_SHEETS) {
          reasons.push(`Prague DTM selection capped at ${MAX_SHEETS} sheets; ${matching.length - MAX_SHEETS} additional sheet(s) omitted.`);
        }
      }

      for (const sheet of candidates) {
        checkTime();
        if (client.exhausted()) {
          reasons.push(`Prague DTM sheet ${sheet.name} omitted: transfer budget exhausted.`);
          continue;
        }
        if (sheet.declaredBytes !== null && (sheet.declaredBytes > MAX_SHEET_BYTES || sheet.declaredBytes > client.remainingBytes())) {
          reasons.push(`Prague DTM sheet ${sheet.name} omitted: declared size exceeds transfer budget.`);
          continue;
        }
        try {
          const zip = await client.getBytes(sheet.url, MAX_SHEET_BYTES, 'data');
          const result = await streamTinArchive(zip, sheet.name, extent, xs, ys, signal, checkTime);
          // Commit sheet samples atomically only after complete stream/CRC/datum verification succeeded.
          for (let i = 0; i < result.valid.length; i++) {
            if (result.valid[i]) {
              positions[i][2] = result.zs[i];
              valid[i] = true;
            }
          }
          if (result.nonTrianglePosLists > 0) {
            reasons.push(`Prague DTM sheet ${sheet.name} skipped ${result.nonTrianglePosLists} non-triangle posList(s).`);
          }
          if (result.triangles > 0) {
            usedSheets.push(sheet.name);
          } else {
            reasons.push(`Prague DTM sheet ${sheet.name} contained no TIN triangles.`);
          }
          totalTriangles += result.triangles;
        } catch (error) {
          checkTime();
          reasons.push(`Prague DTM sheet ${sheet.name} omitted: ${pragueError(error)}`);
        }
      }
    }

    checkTime();
    const validSamples = valid.filter(Boolean).length;
    if (validSamples < valid.length) {
      reasons.push(`Prague DTM has ${valid.length - validSamples} missing samples in the requested grid.`);
    }
    if (bounds[0] < w || bounds[1] < s || bounds[2] > e || bounds[3] > n) {
      reasons.push('Prague DTM grid was clipped to the service envelope.');
    }
    const source = pragueSource(PRAGUE_DTM_DATASET, 'HeightGrid', {
      catalogue: PRAGUE_DTM_CATALOG_URL,
      sheets: usedSheets,
      verticalDatum: 'Bpv (EPSG:8357, statutory/portal-declared)',
      sampleStepMetres: step,
      interpolation: 'TIN barycentric cell-centre sampling',
      sourceKind: 'DTM',
    });
    source.outputFrame = { crs: PRAGUE_CRS, verticalCrs: PRAGUE_VERTICAL_CRS };

    return {
      bytes: validSamples > 0
        ? new TextEncoder().encode(JSON.stringify({
          width: xs.length,
          height: ys.length,
          positions,
          valid,
          metadata: {
            referenceSystem: PRAGUE_CRS,
            verticalCrs: PRAGUE_VERTICAL_CRS,
            verticalDatum: 'Bpv',
            sheets: usedSheets,
            sampleStepMetres: step,
            interpolation: 'TIN barycentric cell-centre sampling',
            sourceKind: 'DTM',
          },
        }))
        : null,
      source,
      coverage: coverage(bounds, reasons, validSamples > 0 && reasons.length === 0 ? extent : null),
      usage: {
        requests: client.requests,
        bytes: client.bytes,
        sheets: usedSheets.length,
        triangles: totalTriangles,
        samples: valid.length,
        validSamples,
      },
    };
  } finally {
    dispose();
  }
}
