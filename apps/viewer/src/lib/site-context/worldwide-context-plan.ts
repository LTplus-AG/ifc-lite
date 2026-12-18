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
  THREE_D_BAG_AREA_ADAPTER_ID,
  validateThreeDBagAreaBounds,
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
  projectedCenter?: readonly [number, number];
  bounds: [number, number, number, number];
  plan: ContextPlan;
  threeDBagBounds: [number, number, number, number] | null;
}

const DEFAULT_ADAPTERS = [
  'swiss-v1',
  THREE_D_BAG_AREA_ADAPTER_ID,
  PLATEAU_ADAPTER_ID,
  GLOBAL_ELEVATION_ADAPTER_ID,
  FOOTPRINT_PREVIEW_ADAPTER_ID,
];

const DEFAULT_CAPABILITIES = [
  'cityjson-2.0',
  'citygml-2.0',
  '3dbag-rd-area',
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
      availableCapabilities: frame.spatialReference.vertical?.id === 'EPSG:5709'
        ? DEFAULT_CAPABILITIES : DEFAULT_CAPABILITIES.filter(capability => capability !== '3dbag-rd-area'),
    },
    WORLDWIDE_CONTEXT_CATALOG,
  );
  let threeDBagBounds: WorldwideContextPlanResult['threeDBagBounds'] = null;
  const buildingPatches = plan.layers.find(layer => layer.kind === 'buildings')?.patches;
  if (buildingPatches?.length && buildingPatches.every(patch => patch.choices[0]?.adapterId === THREE_D_BAG_AREA_ADAPTER_ID)) {
    try {
      const rd = crs === 'EPSG:28992' ? projected : await projectWgs84ToRd(lon, lat);
      if (rd) {
        // Centre the square to millimetre precision in the provider coordinate frame.
        const [e, n] = rd.map(v => Math.round(v * 1000) / 1000);
        const extent = [e - radiusMetres, n - radiusMetres, e + radiusMetres, n + radiusMetres];
        validateThreeDBagAreaBounds(extent);
        threeDBagBounds = extent;
      }
    } catch (error) {
      console.warn('[site-context] Unable to plan an RD New building extent:', error);
    }
  }
  return { lon, lat, crs, projectedCenter: [projected[0], projected[1]], bounds: geoBounds, plan, threeDBagBounds };
}

async function projectWgs84ToRd(lon: number, lat: number) {
  const target = await resolveProjectionId('EPSG:28992');
  return target ? proj4('EPSG:4326', target, [lon, lat]) : null;
}

export function buildThreeDBagAreaRequestFile(bounds: [number, number, number, number]): File {
  validateThreeDBagAreaBounds(bounds);
  const payload = JSON.stringify({ type: 'IfcLiteContextSource', version: 1, provider: '3dbag-area', bounds });
  return new File([payload], '3dbag-area.context.json', { type: 'application/json' });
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

export { extractTerrainGroundGrid } from './terrain-ground-grid';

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

function originFingerprint(modelId: string): { crs: string; verticalCrs: string; originKey: string } {
  const model = useViewerStore.getState().models.get(modelId);
  if (!model) return { crs: 'none', verticalCrs: 'none', originKey: 'missing' };
  const { frame } = modelPlacement(model);
  const crs = frame?.spatialReference.horizontal?.id ?? 'none';
  const verticalCrs = frame?.spatialReference.vertical?.id ?? 'none';
  const op = frame?.spatialReference.localToProjected;
  const opKey = op
    ? `${op.eastings},${op.northings},${op.orthogonalHeight},${op.xAxisAbscissa},${op.xAxisOrdinate},${op.scaleX ?? 1},${op.scaleY ?? 1},${op.scaleZ ?? 1}`
    : 'no-op';
  const shift = frame?.coordinateInfo?.originShift;
  const shiftKey = shift ? `${shift.x},${shift.y},${shift.z}` : '0,0,0';
  return { crs, verticalCrs, originKey: `${opKey}|${shiftKey}` };
}

function planKey(modelId: string, radiusMetres: number): string {
  const { crs, verticalCrs, originKey } = originFingerprint(modelId);
  return `${modelId}:${radiusMetres}:${crs}:${verticalCrs}:${originKey}`;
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
