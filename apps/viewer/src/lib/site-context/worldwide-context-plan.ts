/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worldwide site-context discovery and canonical request builders (W11 / P3).
 * Resolves any georeferenced model to WGS84, runs the declarative
 * WORLDWIDE_CONTEXT_CATALOG planner, and constructs standard
 * `IfcLiteContextSource` descriptor files for `useIfcLoader.loadFile`.
 */

import { localViewerToProjected } from '@ifc-lite/geometry';
import {
  FOOTPRINT_PREVIEW_ADAPTER_ID,
  GLOBAL_ELEVATION_ADAPTER_ID,
  planContext,
  PLATEAU_ADAPTER_ID,
  WORLDWIDE_CONTEXT_CATALOG,
  type ContextPlan,
} from '@ifc-lite/site-context';
import proj4 from 'proj4';
import { canonicalRendererPlacement } from '@/hooks/ingest/federationCanonicalReference';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { resolveProjectionId } from '@/lib/geo/reproject';
import { useViewerStore } from '@/store';
import { registerSiteContextCleanup } from './session-cleanup';
import type { TerrainGroundGrid } from '@/hooks/ingest/regionalContextClient';
import { modelPlacement } from './site-context-anchor';

export interface WorldwideContextPlanResult {
  lon: number;
  lat: number;
  crs: string;
  bounds: [number, number, number, number];
  plan: ContextPlan;
}

const DEFAULT_ADAPTERS = [
  'swiss-v1',
  '3dbag-api-single-building-v1',
  PLATEAU_ADAPTER_ID,
  GLOBAL_ELEVATION_ADAPTER_ID,
  FOOTPRINT_PREVIEW_ADAPTER_ID,
];

const DEFAULT_CAPABILITIES = [
  'cityjson-2.0',
  'citygml-2.0',
  'explicit-building-id',
  'elevation-relay',
  'footprint-service',
];

/** Convert centre (lon, lat) + metric radius into a finite geographic bounding box. */
export function boundsAroundWgs84(lon: number, lat: number, radiusMetres: number): [number, number, number, number] {
  const clampedLat = Math.max(-79.9, Math.min(83.9, lat));
  const dLat = radiusMetres / 111_320;
  const cos = Math.max(0.05, Math.cos((clampedLat * Math.PI) / 180));
  const dLon = Math.min(0.12, radiusMetres / (111_320 * cos));
  const south = Math.max(-80, clampedLat - dLat);
  const north = Math.min(84, clampedLat + dLat);
  const west = Math.max(-180, lon - dLon);
  const east = Math.min(180, lon + dLon);
  return [west, south, east, north];
}

/** Resolve WGS84 site coordinates and run declarative worldwide provider planning. */
export async function resolveWorldwideContextPlan(
  modelId: string,
  radiusMetres = 500,
): Promise<WorldwideContextPlanResult | null> {
  const model = useViewerStore.getState().models.get(modelId);
  if (!model) return null;
  const { frame } = modelPlacement(model);
  if (!frame?.spatialReference.horizontal?.id) return null;
  const crs = frame.spatialReference.horizontal.id;
  const rendered = canonicalRendererPlacement(frame);
  const bounds = model.geometryResult?.coordinateInfo?.shiftedBounds;
  const point: [number, number, number] = bounds && Number.isFinite(bounds.min.x) && Number.isFinite(bounds.max.x)
    ? [(bounds.min.x + bounds.max.x) / 2, (bounds.min.y + bounds.max.y) / 2, (bounds.min.z + bounds.max.z) / 2]
    : [0, 0, 0];
  const projected = localViewerToProjected(rendered.spatialReference, point, totalYupOffset(rendered.coordinateInfo));
  if (!projected) return null;

  let lon = projected[0];
  let lat = projected[1];
  if (crs !== 'EPSG:4326') {
    const from = await resolveProjectionId(crs);
    if (!from) return null;
    try {
      const [x, y] = proj4(from, 'EPSG:4326', [projected[0], projected[1]]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      lon = x;
      lat = y;
    } catch (error) {
      console.warn(`[site-context] ${crs} -> EPSG:4326 failed:`, error);
      return null;
    }
  }
  if (Math.abs(lon) > 180 || lat < -80 || lat > 84) return null;
  const geoBounds = boundsAroundWgs84(lon, lat, radiusMetres);
  const plan = planContext(
    {
      bounds: geoBounds,
      layers: ['terrain', 'buildings'],
      availableAdapters: DEFAULT_ADAPTERS,
      availableCapabilities: DEFAULT_CAPABILITIES,
    },
    WORLDWIDE_CONTEXT_CATALOG,
  );
  return { lon, lat, crs, bounds: geoBounds, plan };
}

/** Build a canonical elevation source descriptor File for `useIfcLoader.loadFile`. */
export function buildElevationRequestFile(bounds: [number, number, number, number]): File {
  const payload = JSON.stringify({
    type: 'IfcLiteContextSource',
    version: 1,
    provider: 'copernicus-pilot',
    bounds,
  });
  return new File([payload], 'copernicus-elevation.context.json', { type: 'application/json' });
}

/** Sample any loaded site-context terrain in `targetCrs` into a compact projected ground grid. */
export function extractTerrainGroundGrid(targetCrs: string, gridSize = 12): TerrainGroundGrid | null {
  const state = useViewerStore.getState();
  for (const [modelId, info] of state.siteContextModels) {
    if (info.kind !== 'terrain') continue;
    const model = state.models.get(modelId);
    const ref = model?.spatialReference;
    const geometry = model?.geometryResult;
    if (!model || !ref?.horizontal?.id || !geometry || geometry.meshes.length === 0) continue;
    if (ref.horizontal.id.toUpperCase() !== targetCrs.toUpperCase()) continue;
    const coordInfo = model.preAlignment?.coordinateInfo ?? geometry.coordinateInfo;
    const yupOffset = totalYupOffset(coordInfo);
    const pts: Array<[number, number, number]> = [];
    let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
    for (let i = 0; i < geometry.meshes.length; i += 1) {
      const mesh = geometry.meshes[i]!;
      if (mesh.material?.roughness === 0.97) continue;
      const pos = model.preAlignment?.positions[i] ?? mesh.positions;
      const orig = model.preAlignment ? model.preAlignment.origins[i] : mesh.origin;
      const ox = orig ? orig[0] : 0, oy = orig ? orig[1] : 0, oz = orig ? orig[2] : 0;
      const step = Math.max(1, Math.floor(pos.length / 3 / 4096)) * 3;
      for (let v = 0; v < pos.length; v += step) {
        const p = localViewerToProjected(ref, [ox + pos[v]!, oy + pos[v + 1]!, oz + pos[v + 2]!], yupOffset);
        if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue;
        pts.push([p[0], p[1], p[2]]);
        if (p[0] < minE) minE = p[0];
        if (p[0] > maxE) maxE = p[0];
        if (p[1] < minN) minN = p[1];
        if (p[1] > maxN) maxN = p[1];
      }
    }
    if (pts.length === 0 || !(maxE > minE) || !(maxN > minN)) continue;
    const cols = gridSize, rows = gridSize;
    const sum = new Float64Array(cols * rows);
    const cnt = new Uint32Array(cols * rows);
    for (const [e, n, h] of pts) {
      const c = Math.min(cols - 1, Math.max(0, Math.round(((e - minE) / (maxE - minE)) * (cols - 1))));
      const r = Math.min(rows - 1, Math.max(0, Math.round(((n - minN) / (maxN - minN)) * (rows - 1))));
      sum[r * cols + c] += h;
      cnt[r * cols + c] += 1;
    }
    const heights = new Array<number>(cols * rows);
    for (let idx = 0; idx < cols * rows; idx += 1) heights[idx] = cnt[idx]! > 0 ? Math.round((sum[idx]! / cnt[idx]!) * 100) / 100 : NaN;
    // Fill any unpopulated cells from nearest sampled vertex.
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if (Number.isFinite(heights[r * cols + c])) continue;
        const ce = minE + (c / (cols - 1)) * (maxE - minE);
        const cn = minN + (r / (rows - 1)) * (maxN - minN);
        let bestD = Infinity, bestH = pts[0]![2];
        for (const [e, n, h] of pts) {
          const d = (e - ce) * (e - ce) + (n - cn) * (n - cn);
          if (d < bestD) { bestD = d; bestH = h; }
        }
        heights[r * cols + c] = Math.round(bestH * 100) / 100;
      }
    }
    const verticalCrs = ref.vertical?.id;
    return { minE, minN, maxE, maxN, cols, rows, heights, ...(verticalCrs ? { verticalCrs } : {}) };
  }
  return null;
}

/** Build a canonical footprint preview descriptor File for `useIfcLoader.loadFile`. */
export function buildFootprintRequestFile(
  bounds: [number, number, number, number],
  targetCrs: string,
  massing?: 'planar' | 'source-heights' | 'estimated',
  groundGrid?: TerrainGroundGrid | null,
): File {
  const payload = JSON.stringify({
    type: 'IfcLiteContextSource',
    version: 1,
    provider: 'prepared-footprints',
    bounds,
    targetCrs,
    ...(massing ? { massing } : {}),
    ...(groundGrid ? { groundGrid } : {}),
  });
  return new File([payload], 'footprints-preview.context.json', { type: 'application/json' });
}

interface CachedPlanEntry {
  status: 'pending' | 'ready';
  value: WorldwideContextPlanResult | null;
  listeners: Set<() => void>;
}

const MAX_PLAN_CACHE_ENTRIES = 64;
const planCache = new Map<string, CachedPlanEntry>();

function originFingerprint(modelId: string): { crs: string; originKey: string } {
  const model = useViewerStore.getState().models.get(modelId);
  if (!model) return { crs: 'none', originKey: 'missing' };
  const { frame } = modelPlacement(model);
  const crs = frame?.spatialReference.horizontal?.id ?? 'none';
  const op = frame?.spatialReference.localToProjected;
  const opKey = op
    ? `${op.eastings},${op.northings},${op.orthogonalHeight},${op.xAxisAbscissa},${op.xAxisOrdinate},${op.scaleX ?? 1},${op.scaleY ?? 1},${op.scaleZ ?? 1}`
    : 'no-op';
  const shift = frame?.coordinateInfo?.originShift;
  const shiftKey = shift ? `${shift.x},${shift.y},${shift.z}` : '0,0,0';
  return { crs, originKey: `${opKey}|${shiftKey}` };
}

function planKey(modelId: string, radiusMetres: number): string {
  const { crs, originKey } = originFingerprint(modelId);
  return `${modelId}:${radiusMetres}:${crs}:${originKey}`;
}

/** Clear cached worldwide context plans for one model or the whole session. */
export function clearWorldwideContextPlanCache(modelId?: string): void {
  if (!modelId) {
    planCache.clear();
    return;
  }
  const prefix = `${modelId}:`;
  for (const key of planCache.keys()) {
    if (key.startsWith(prefix)) planCache.delete(key);
  }
}

registerSiteContextCleanup('plans', clearWorldwideContextPlanCache);

function putPlanEntry(key: string, entry: CachedPlanEntry): void {
  if (planCache.size >= MAX_PLAN_CACHE_ENTRIES) {
    const oldest = planCache.keys().next().value;
    if (oldest !== undefined) planCache.delete(oldest);
  }
  planCache.set(key, entry);
}

export function getWorldwideContextPlanSnapshot(
  modelId: string,
  radiusMetres: number,
): WorldwideContextPlanResult | null {
  return planCache.get(planKey(modelId, radiusMetres))?.value ?? null;
}

export function subscribeWorldwideContextPlan(
  modelId: string,
  radiusMetres: number,
  listener: () => void,
): () => void {
  const key = planKey(modelId, radiusMetres);
  let entry = planCache.get(key);
  if (!entry) {
    entry = { status: 'pending', value: null, listeners: new Set() };
    putPlanEntry(key, entry);
    const current = entry;
    void resolveWorldwideContextPlan(modelId, radiusMetres).then(
      (result) => {
        if (result === null) {
          // Do not permanently cache null results so placement/network retries succeed.
          planCache.delete(key);
        } else {
          current.status = 'ready';
          current.value = result;
        }
        for (const fn of current.listeners) fn();
      },
      () => {
        planCache.delete(key);
        for (const fn of current.listeners) fn();
      },
    );
  }
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}
