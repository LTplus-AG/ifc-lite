/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The vegetation layer: hedges and tree rows from VECTOR25
 * (`ch.swisstopo.vec25-heckenbaeume`) as ribbons draped on the terrain.
 *
 * VECTOR25 records each hedge or tree row as a line with a length and no
 * width, species or height, so the ribbon width is a display width
 * (`VEGETATION_RIBBON_WIDTH`) and nothing else is inferred. The lines were
 * extracted half-automatically from the 1:25 000 map (data status
 * 1998–2006), which the layer provenance states.
 *
 * Lines are whole features, not clipped to the site: the parts outside the
 * site box have no terrain under them and are left out without an issue.
 * Vertices inside the box over missing terrain are counted as undraped.
 */

import { VECTOR_LAYERS, type Attribution, type BBox, type Feature } from '@ifc-lite/geodata-ch';
import { sampleTerrain, type TerrainGrid } from './terrain-mesh.js';
import type { SiteContextFeature, SiteContextGeodata, SiteContextIssue, SiteContextLayer, SiteContextMesh } from './types.js';

export const VEGETATION_RIBBON_WIDTH = 1;
const DENSIFY_STEP = 1;
const DRAPE_OFFSET = 0.1;
const DATA_STATUS = '1998-2006';

type Pt = [number, number];

export interface VegetationLayerInput {
  geodata: SiteContextGeodata;
  bbox: BBox;
  grid: TerrainGrid | null;
  h0: number;
  signal?: AbortSignal;
}

function lines(f: Feature): number[][][] {
  const g = f.geometry;
  if (!g) return [];
  if (g.type === 'LineString') return [g.coordinates];
  if (g.type === 'MultiLineString') return g.coordinates;
  return [];
}

function densify(line: number[][], step = DENSIFY_STEP): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [px, py] = line[i];
    const [qx, qy] = line[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(qx - px, qy - py) / step - 1e-9));
    for (let k = 0; k < n; k++) out.push([px + ((qx - px) * k) / n, py + ((qy - py) * k) / n]);
  }
  if (line.length > 0) out.push([line[line.length - 1][0], line[line.length - 1][1]]);
  return out;
}

const inBox = (b: BBox, x: number, y: number) => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;

/** A ribbon along open polylines; vertices outside `bbox` are skipped, those over missing terrain counted. */
export function buildLineRibbon(
  paths: number[][][],
  grid: TerrainGrid,
  bbox: BBox,
  origin: [number, number, number],
  width = VEGETATION_RIBBON_WIDTH,
): { mesh: SiteContextMesh | null; undraped: number } {
  const half = width / 2;
  const pos: number[] = [];
  const idx: number[] = [];
  let undraped = 0;
  for (const path of paths) {
    const pts = densify(path);
    const n = pts.length;
    if (n < 2) continue;
    let prev = -1;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const a = pts[Math.max(i - 1, 0)];
      const b = pts[Math.min(i + 1, n - 1)];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = -(b[1] - a[1]) / len;
      const ny = (b[0] - a[0]) / len;
      const lx = p[0] + nx * half;
      const ly = p[1] + ny * half;
      const rx = p[0] - nx * half;
      const ry = p[1] - ny * half;
      if (!inBox(bbox, lx, ly) || !inBox(bbox, rx, ry)) {
        prev = -1;
        continue;
      }
      const hl = sampleTerrain(grid, lx, ly);
      const hr = sampleTerrain(grid, rx, ry);
      if (!Number.isFinite(hl) || !Number.isFinite(hr)) {
        undraped++;
        prev = -1;
        continue;
      }
      const cur = pos.length / 3;
      pos.push(lx - origin[0], ly - origin[1], hl + DRAPE_OFFSET - origin[2]);
      pos.push(rx - origin[0], ry - origin[1], hr + DRAPE_OFFSET - origin[2]);
      // prev/cur: left, +1 right. Counter-clockwise seen from above.
      if (prev >= 0) idx.push(prev + 1, cur + 1, cur, prev + 1, cur, prev);
      prev = cur;
    }
  }
  if (idx.length === 0) return { mesh: null, undraped };
  const positions = Float32Array.from(pos);
  const normals = new Float32Array(positions.length);
  for (let i = 2; i < normals.length; i += 3) normals[i] = 1;
  return { mesh: { positions, normals, indices: Uint32Array.from(idx) }, undraped };
}

function lineCentre(paths: number[][][]): Pt {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of paths.flat()) {
    minX = Math.min(minX, p[0]);
    maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]);
    maxY = Math.max(maxY, p[1]);
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

function terms(attribution: Attribution[]): SiteContextIssue[] {
  return attribution
    .filter((a) => a.termsVerifiedOn === null)
    .map((a) => ({ code: 'terms-unverified', severity: 'warning' as const, message: `terms of use for "${a.text}" (${a.datasetId}) are not verified: ${a.restrictions.join('; ')}` }));
}

export async function vegetationLayer(input: VegetationLayerInput): Promise<SiteContextLayer> {
  const { geodata, bbox, grid, h0, signal } = input;
  const layer = VECTOR_LAYERS.hedgesAndTrees;
  if (!geodata.features) {
    return {
      kind: 'vegetation',
      features: [],
      attribution: [],
      issues: [{ code: 'vegetation-unavailable', severity: 'error', message: 'the geodata client given to the build has no features() lookup' }],
      complete: false,
    };
  }
  let result;
  try {
    result = await geodata.features(layer, bbox, { signal });
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
    return {
      kind: 'vegetation',
      features: [],
      attribution: [],
      issues: [{ code: 'vegetation-fetch-failed', severity: 'error', message: `hedges and trees could not be read: ${err instanceof Error ? err.message : String(err)}` }],
      complete: false,
    };
  }
  const issues: SiteContextIssue[] = [];
  let complete = true;
  if (result.truncated) {
    issues.push({ code: 'vegetation-truncated', severity: 'warning', message: `the feature query was cut short (${result.truncatedCells.length} capped cells, ${result.unqueriedCells.length} unqueried); some hedges may be missing` });
    complete = false;
  }
  if (!grid && result.features.length > 0) {
    issues.push({ code: 'vegetation-not-draped', severity: 'warning', message: 'no terrain grid to drape on; the hedges carry their data but no geometry' });
    complete = false;
  }
  const features: SiteContextFeature[] = [];
  let undraped = 0;
  let unsupported = 0;
  for (const f of result.features) {
    const paths = lines(f);
    if (paths.length === 0) {
      unsupported++;
      continue;
    }
    const [cx, cy] = lineCentre(paths);
    const origin: [number, number, number] = [Math.round(cx), Math.round(cy), h0];
    const ribbon = grid ? buildLineRibbon(paths, grid, bbox, origin) : null;
    // A line that only touches the box from outside has nothing to show.
    if (grid && !ribbon?.mesh && ribbon?.undraped === 0) continue;
    undraped += ribbon?.undraped ?? 0;
    const length = typeof f.properties.length === 'number' ? f.properties.length : null;
    features.push({
      id: `vegetation:${f.id}`,
      ifcType: 'IfcGeographicElement',
      name: `Hedge or tree row ${f.id}`,
      origin,
      mesh: ribbon?.mesh ?? null,
      attributes: { sourceLayer: f.layer, featureId: f.id, length, lengthKind: 'whole line as recorded, also outside the site', ribbonWidth: VEGETATION_RIBBON_WIDTH, ribbonWidthKind: 'display width; VECTOR25 records no width' },
      provenance: { dataset: 'vector25', sourceLayer: f.layer, dataStatus: DATA_STATUS },
    });
  }
  if (undraped > 0) {
    issues.push({ code: 'vegetation-undraped-vertices', severity: 'warning', message: `${undraped} hedge vertices inside the site lie over missing terrain; their ribbons break there`, count: undraped });
    complete = false;
  }
  if (unsupported > 0) {
    issues.push({ code: 'vegetation-unsupported-geometry', severity: 'warning', message: `${unsupported} features were not lines and are left out`, count: unsupported });
    complete = false;
  }
  issues.push({ code: 'vegetation-data-status', severity: 'info', message: `VECTOR25 hedges and trees were extracted from the 1:25 000 national map; data status ${DATA_STATUS}` });
  issues.push(...terms(result.attribution));
  return {
    kind: 'vegetation',
    features,
    attribution: result.attribution,
    issues,
    complete,
    provenance: { source: layer, dataStatus: DATA_STATUS, requests: result.requests, networkRequests: result.networkRequests },
  };
}
