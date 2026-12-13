/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The vegetation layer: hedges and tree rows from VECTOR25
 * (`ch.swisstopo.vec25-heckenbaeume`) as ribbons draped on the terrain.
 *
 * VECTOR25 records each hedge or tree row as a line with a length and no
 * width, species or height, so the ribbon width is a display width
 * (`RIBBON_WIDTH`) and nothing else is inferred. The lines were extracted
 * half-automatically from the 1:25 000 map (data status 1998–2006), which
 * the layer states.
 *
 * Lines are whole features, not clipped to the site: the parts outside the
 * site box are left out without an issue. Vertices inside the box over
 * missing terrain are counted as undraped.
 */

import { VECTOR_LAYERS, type BBox, type Feature } from '@ifc-lite/geodata-ch';
import { errorMessage, isAbort, termsIssues } from './layer-issues.js';
import { DENSIFY_STEP, DRAPE_OFFSET, leftNormal } from './parcel-mesh.js';
import { sampleTerrain, type TerrainGrid } from './terrain-mesh.js';
import type { SiteContextFeature, SiteContextGeodata, SiteContextIssue, SiteContextLayer, SiteContextMesh } from './types.js';

/** Display width of a hedge ribbon in metres; VECTOR25 records no width. */
const RIBBON_WIDTH = 1;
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
  if (g?.type === 'LineString') return [g.coordinates];
  if (g?.type === 'MultiLineString') return g.coordinates;
  return [];
}

const inBox = (b: BBox, x: number, y: number) => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;

/**
 * The polyline densified to at most `DENSIFY_STEP` apart, as runs of
 * consecutive points. A segment whose box (padded by `pad`) misses `bbox` is
 * not densified and ends the run, so a long hedge costs only its part near
 * the site.
 */
function densifyNear(line: number[][], bbox: BBox, pad: number): Pt[][] {
  const runs: Pt[][] = [];
  let run: Pt[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [px, py] = line[i];
    const [qx, qy] = line[i + 1];
    if (px === qx && py === qy) continue;
    const near = Math.max(px, qx) >= bbox.minX - pad && Math.min(px, qx) <= bbox.maxX + pad &&
      Math.max(py, qy) >= bbox.minY - pad && Math.min(py, qy) <= bbox.maxY + pad;
    if (!near) {
      if (run.length > 0) runs.push(run);
      run = [];
      continue;
    }
    const n = Math.max(1, Math.ceil(Math.hypot(qx - px, qy - py) / DENSIFY_STEP - 1e-9));
    for (let k = run.length > 0 ? 1 : 0; k <= n; k++) run.push([px + ((qx - px) * k) / n, py + ((qy - py) * k) / n]);
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/** A ribbon along open polylines; vertices outside `bbox` are skipped, those over missing terrain counted. */
function buildLineRibbon(paths: number[][][], grid: TerrainGrid, bbox: BBox, origin: [number, number, number]) {
  const half = RIBBON_WIDTH / 2;
  const pos: number[] = [];
  const idx: number[] = [];
  let samples = 0;
  let undraped = 0;
  for (const pts of paths.flatMap((path) => densifyNear(path, bbox, half))) {
    const n = pts.length;
    if (n < 2) continue;
    let prev = -1;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      // Miter at each sample, limited like the parcel ribbon so a hairpin does not shoot out.
      const n1 = leftNormal(pts[Math.max(i - 1, 0)], pts[Math.max(i, 1)]);
      const n2 = leftNormal(pts[Math.min(i, n - 2)], pts[Math.min(i + 1, n - 1)]);
      let mx = n1[0] + n2[0];
      let my = n1[1] + n2[1];
      const ml = Math.hypot(mx, my);
      if (ml < 1e-9) [mx, my] = n2;
      else [mx, my] = [mx / ml, my / ml];
      const len = half / Math.max(mx * n2[0] + my * n2[1], 0.25);
      const lx = p[0] + mx * len;
      const ly = p[1] + my * len;
      const rx = p[0] - mx * len;
      const ry = p[1] - my * len;
      if (!inBox(bbox, lx, ly) || !inBox(bbox, rx, ry)) {
        prev = -1;
        continue;
      }
      samples++;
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
  if (idx.length === 0) return { mesh: null, samples, undraped };
  const positions = Float32Array.from(pos);
  const normals = new Float32Array(positions.length);
  for (let i = 2; i < normals.length; i += 3) normals[i] = 1;
  const mesh: SiteContextMesh = { positions, normals, indices: Uint32Array.from(idx) };
  return { mesh, samples, undraped };
}

function lineCentre(paths: number[][][]): Pt {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (const [x, y] of path) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

const failed = (code: string, message: string): SiteContextLayer => ({
  kind: 'vegetation',
  features: [],
  attribution: [],
  issues: [{ code, severity: 'error', message }],
  complete: false,
});

export async function vegetationLayer(input: VegetationLayerInput): Promise<SiteContextLayer> {
  const { geodata, bbox, grid, h0, signal } = input;
  const layer = VECTOR_LAYERS.hedgesAndTrees;
  if (!geodata.features) return failed('vegetation-unavailable', 'the geodata client given to the build has no features() lookup');
  let result;
  try {
    result = await geodata.features(layer, bbox, { signal });
  } catch (err) {
    if (isAbort(err, signal)) throw err;
    return failed('vegetation-fetch-failed', `hedges and trees could not be read: ${errorMessage(err)}`);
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
  let samples = 0;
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
    // A line with no vertex inside the site has nothing to show.
    if (ribbon && !ribbon.mesh && ribbon.undraped === 0) continue;
    samples += ribbon?.samples ?? 0;
    undraped += ribbon?.undraped ?? 0;
    const length = typeof f.properties.length === 'number' ? f.properties.length : null;
    features.push({
      id: `vegetation:${f.id}`,
      ifcType: 'IfcGeographicElement',
      name: `Hedge or tree row ${f.id}`,
      origin,
      mesh: ribbon?.mesh ?? null,
      attributes: { sourceLayer: f.layer, featureId: f.id, length, lengthKind: 'whole line as recorded, also outside the site', ribbonWidth: RIBBON_WIDTH, ribbonWidthKind: 'display width; VECTOR25 records no width' },
      provenance: { dataset: 'vector25', sourceLayer: f.layer, dataStatus: DATA_STATUS },
    });
  }
  if (undraped > 0) {
    issues.push({ code: 'vegetation-undraped-vertices', severity: 'warning', message: `${undraped} of ${samples} ribbon samples (about 1 m apart) inside the site lie over missing terrain; the ribbons break there`, count: undraped });
    complete = false;
  }
  if (unsupported > 0) {
    issues.push({ code: 'vegetation-unsupported-geometry', severity: 'warning', message: `${unsupported} features were not lines and are left out`, count: unsupported });
    complete = false;
  }
  issues.push({ code: 'vegetation-data-status', severity: 'info', message: `VECTOR25 hedges and trees were extracted from the 1:25 000 national map; data status ${DATA_STATUS}` });
  issues.push(...termsIssues(result.attribution));
  return {
    kind: 'vegetation',
    features,
    attribution: result.attribution,
    issues,
    complete,
    provenance: { source: layer, dataStatus: DATA_STATUS, requests: result.requests, networkRequests: result.networkRequests },
  };
}
