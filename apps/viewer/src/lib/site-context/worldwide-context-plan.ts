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
import type { StreetscapeQuery } from './streetscape-plan';
import { extractTerrainGroundGrid } from './terrain-ground-grid';
import { worldwideHeightReferences } from './worldwide-context-height';
import { captureSiteContextAnchorInputs, modelPlacement } from './site-context-anchor';
export interface WorldwideContextPlanResult {
  lon: number;
  lat: number;
  crs: string;
  projectedCenter?: readonly [number, number];
  bounds: [number, number, number, number];
  verticalCrs: string | null;
  heightReferences: string[];
  placementKey: string;
  layers: WorldwideLayer[];
  streetscape: StreetscapeQuery[];
}

type Dataset = ContextPlan['layers'][number]['patches'][number]['choices'][number];
export interface WorldwideLayer {
  kind: 'buildings' | 'terrain';
  dataset: Dataset;
  bounds: WorldwideContextPlanResult['bounds'];
  fallback?: WorldwideLayer;
}

const AREA_ADAPTERS: Readonly<Record<string, { provider: string; maxWidth: number }>> = {
  'ahn4-dtm-05m-v1': { provider: 'ahn4-dtm', maxWidth: 250 },
  'berlin-lod2': { provider: 'berlin-lod2', maxWidth: 1000 },
  'berlin-dgm1': { provider: 'berlin-dgm1', maxWidth: 1000 },
  'helsinki-v1': { provider: 'helsinki', maxWidth: 398 },
  'ea-dtm-cog-v1': { provider: 'england-cog', maxWidth: 1000 },
  'stadt-wien-lod21-v1': { provider: 'vienna', maxWidth: 1000 },
  'stadt-wien-dgm-v1': { provider: 'vienna', maxWidth: 1000 },
  'ign-france-v1': { provider: 'ign-france', maxWidth: 2000 },
  [THREE_D_BAG_AREA_ADAPTER_ID]: { provider: '3dbag-area', maxWidth: 2000 },
};

export function buildWorldwideLayerFile(
  layer: WorldwideLayer,
  crs: string,
  massing: Parameters<typeof buildFootprintRequestFile>[2],
  projectedCenter?: readonly [number, number] | null,
): File {
  if (layer.dataset.adapterId === GLOBAL_ELEVATION_ADAPTER_ID) return buildElevationRequestFile(layer.bounds);
  if (layer.dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID) {
    const groundGrid = extractTerrainGroundGrid(crs, undefined, projectedCenter);
    if (!groundGrid?.verticalCrs) throw new Error('Load complete terrain in the project’s coordinate system before loading building massing.');
    return buildFootprintRequestFile(layer.bounds, crs, massing, groundGrid);
  }
  const adapter = AREA_ADAPTERS[layer.dataset.adapterId];
  if (!adapter) throw new Error('Unsupported context adapter');
  if (adapter.provider === '3dbag-area') return buildThreeDBagAreaRequestFile(layer.bounds);
  const payload = JSON.stringify({ type: 'IfcLiteContextSource', version: 1, provider: adapter.provider, bounds: layer.bounds, layer: layer.kind });
  return new File([payload], `${adapter.provider}.context.json`, { type: 'application/json' });
}

const DEFAULT_ADAPTERS = [...Object.keys(AREA_ADAPTERS), GLOBAL_ELEVATION_ADAPTER_ID, FOOTPRINT_PREVIEW_ADAPTER_ID];
const DEFAULT_CAPABILITIES = ['cityjson-2.0', '3dbag-rd-area', 'elevation-relay', 'footprint-service',
  'citygml-1.0', 'height-grid', 'ea-dtm-cog-v1'];

const relayProbes = new Map<string, { expires: number; result: Promise<boolean> }>();
function relayAvailable(path: string, capability: string, cache?: CachedPlanEntry): Promise<boolean> {
  let probe = relayProbes.get(path);
  if (!probe || probe.expires <= Date.now()) {
    probe = { expires: Date.now() + 60_000, result: fetch(path, {
      signal: AbortSignal.timeout(2000), credentials: 'omit', redirect: 'error',
    }).then(async response => {
      if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) {
        await response.body?.cancel();
        return false;
      }
      const capabilities: unknown = await response.json();
      return typeof capabilities === 'object' && capabilities !== null && 'capability' in capabilities
        && capabilities.capability === capability && 'revision' in capabilities && capabilities.revision === 1;
    }).catch((error: unknown) => {
      console.debug('[site-context] Context relay capability unavailable:', error);
      return false;
    }) };
    relayProbes.set(path, probe);
  }
  if (cache) cache.expires = Math.min(cache.expires, probe.expires);
  return probe.result;
}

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
  cache?: CachedPlanEntry,
): Promise<WorldwideContextPlanResult | null> {
  const inputs = captureSiteContextAnchorInputs(modelId);
  const model = inputs.models.get(modelId);
  if (!model) return null;
  const { own, frame } = modelPlacement(model);
  if (!own?.spatialReference.horizontal?.id || !frame?.spatialReference.horizontal?.id) return null;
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
  const height = frame.spatialReference.vertical?.id;
  const verticalCrs = height && own.spatialReference.vertical?.id === height ? height : null;
  const heightReferences = own.spatialReference.sourceMetadata?.format === 'ifc' && !own.spatialReference.vertical?.id &&
    !own.spatialReference.sourceMetadata?.verticalDatum ? worldwideHeightReferences(geoBounds, DEFAULT_ADAPTERS, height) : [];
  const capabilities = [...DEFAULT_CAPABILITIES];
  const coversCentre = (dataset: Dataset) => dataset.coverage.bounds.some(([w, s, e, n]) => lon >= w && lat >= s && lon <= e && lat <= n);
  for (const [capability, path, maxWidth] of [
    ['dutch-ahn-relay', '/api/context/dutch-ahn', 250],
    ['vienna-download-transport', '/api/context/vienna', 1000],
  ] as const) {
    if (verticalCrs && radiusMetres * 2 <= maxWidth && WORLDWIDE_CONTEXT_CATALOG.datasets.some(dataset =>
      dataset.requiredCapabilities.includes(capability) && dataset.frame.verticalCrs === verticalCrs && coversCentre(dataset))
      && await relayAvailable(path, capability, cache)) capabilities.push(capability);
  }
  const plan = planContext({
    bounds: geoBounds,
    layers: ['terrain', 'buildings'],
    availableAdapters: DEFAULT_ADAPTERS,
    availableCapabilities: capabilities,
  }, {
    ...WORLDWIDE_CONTEXT_CATALOG,
    datasets: WORLDWIDE_CONTEXT_CATALOG.datasets.filter(dataset =>
      dataset.health !== 'unavailable'
      // Two absent datums cannot establish compatible heights, even for
      // footprints that will ultimately be seated on a separate terrain grid.
      && verticalCrs !== null
      && (dataset.frame.verticalCrs === verticalCrs || dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID)
      && !Object.values(dataset.rights).includes('deny')),
  });
  const layers: WorldwideLayer[] = [];
  for (const { kind, patches } of plan.layers) {
    if (kind !== 'terrain' && kind !== 'buildings') continue;
    // Each load replaces a category. A single dataset must cover the request until
    // the snapshot can combine patches without duplicate buildings or terrain.
    const choices = patches[0]?.choices ?? [];
    let preferred: WorldwideLayer | undefined;
    for (const dataset of choices) {
      if (!patches.every(patch => patch.choices.some(choice =>
        choice.providerId === dataset.providerId && choice.datasetId === dataset.datasetId))) continue;
      try {
        const extent = await layerBounds(dataset, crs, projected, geoBounds, radiusMetres);
        if (!extent) continue;
        const candidate = { kind, dataset, bounds: extent };
        if (preferred) {
          preferred.fallback = candidate;
          break;
        }
        preferred = candidate;
        layers.push(preferred);
      } catch (error) {
        console.warn('[site-context] Could not plan the provider extent:', error);
      }
    }
  }
  const streetscape: StreetscapeQuery[] = [];
  for (const [adapterId, provider, geographic] of [
    ['pdok-bag-footprints-v1', 'bag', false], ['bgt-context-v1', 'bgt', false],
    ['helsinki-v1', 'helsinki', false], ['ign-france-v1', 'france', false],
    ['berlin-dgm1', 'berlin', true], ['stadt-wien-baumkataster-v1', 'vienna', true],
    ['os-openmap-buildings-v1', 'england', false],
  ] as const) {
    const dataset = WORLDWIDE_CONTEXT_CATALOG.datasets.find(dataset => dataset.adapterId === adapterId && coversCentre(dataset));
    if (!dataset?.frame.crs) continue;
    try {
      const radius = Math.min(radiusMetres, geographic ? 240 : 450);
      const bounds = geographic ? boundsAroundWgs84(lon, lat, radius) : await nativeBounds(dataset.frame.crs, crs, projected, radius);
      if (!bounds) continue;
      const area = radius < radiusMetres ? { bounds, limitedRadius: radius } : { bounds };
      streetscape.push(provider === 'bag' ? { provider, ...area, coveredParentIds: [] } : { provider, ...area });
    } catch (error) {
      console.warn('[site-context] Could not project street plan extent:', error);
    }
  }
  return captureSiteContextAnchorInputs(modelId).placement === inputs.placement
    ? { lon, lat, crs, projectedCenter: [projected[0], projected[1]], verticalCrs, heightReferences, bounds: geoBounds, placementKey: inputs.placement, layers, streetscape }
    : null;
}

async function layerBounds(
  dataset: Dataset,
  crs: string,
  projected: readonly [number, number, number],
  wgs84: WorldwideContextPlanResult['bounds'],
  radius: number,
): Promise<WorldwideContextPlanResult['bounds'] | null> {
  const adapter = AREA_ADAPTERS[dataset.adapterId];
  if (!adapter) return wgs84;
  const target = dataset.frame.crs;
  if (!target || dataset.frame.horizontalUnitToMetres !== 1 || radius * 2 > adapter.maxWidth) return null;
  return nativeBounds(target, crs, projected, radius);
}

async function nativeBounds(
  target: string,
  crs: string,
  projected: readonly [number, number, number],
  radius: number,
): Promise<WorldwideContextPlanResult['bounds'] | null> {
  const sourceProjection = target === crs ? null : await resolveProjectionId(crs);
  const targetProjection = target === crs ? null : await resolveProjectionId(target);
  if (target !== crs && (!sourceProjection || !targetProjection)) return null;
  const point = sourceProjection && targetProjection
    ? proj4(sourceProjection, targetProjection, [projected[0], projected[1]])
    : projected;
  const [e, n] = point.map(value => Math.round(value * 1000) / 1000);
  if (!Number.isFinite(e) || !Number.isFinite(n)) return null;
  return [e - radius, n - radius, e + radius, n + radius];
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
  expires: number;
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
  const shift = frame ? totalYupOffset(canonicalRendererPlacement(frame).coordinateInfo) : null;
  const bounds = model.geometryResult?.coordinateInfo?.shiftedBounds;
  const centreKey = bounds ? `${bounds.min.x + bounds.max.x},${bounds.min.y + bounds.max.y},${bounds.min.z + bounds.max.z}` : '';
  return { crs, verticalCrs, originKey: `${opKey}|${shift ? `${shift.x},${shift.y},${shift.z}` : ''}|${centreKey}` };
}

export function worldwideContextPlanKey(modelId: string, radiusMetres: number): string {
  return `${modelId}:${radiusMetres}:${JSON.stringify(originFingerprint(modelId))}:${captureSiteContextAnchorInputs(modelId).placement}`;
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
  if (!planCache.has(key) && planCache.size >= MAX_PLAN_CACHE_ENTRIES) {
    const oldest = planCache.keys().next().value;
    if (oldest !== undefined) planCache.delete(oldest);
  }
  planCache.set(key, entry);
}

export function getWorldwideContextPlanSnapshot(
  modelId: string,
  radiusMetres: number,
  key = worldwideContextPlanKey(modelId, radiusMetres),
): WorldwideContextPlanResult | null {
  return planCache.get(key)?.value ?? null;
}

export function subscribeWorldwideContextPlan(
  modelId: string,
  radiusMetres: number,
  listener: () => void,
  key = worldwideContextPlanKey(modelId, radiusMetres),
): () => void {
  let entry = planCache.get(key);
  if (!entry || (entry.status === 'ready' && entry.expires <= Date.now())) {
    entry = { expires: Infinity, status: 'pending', value: null, listeners: entry?.listeners ?? new Set() };
    putPlanEntry(key, entry);
    const current = entry;
    void resolveWorldwideContextPlan(modelId, radiusMetres, current).then(
      (result) => {
        if (planCache.get(key) !== current) return;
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
        if (planCache.get(key) !== current) return;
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
