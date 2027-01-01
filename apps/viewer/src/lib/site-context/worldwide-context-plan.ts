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
  JAPAN_GSI_TERRAIN,
  planContext,
  validateThreeDBagAreaBounds,
  VIENNA_BLOCKS_DATASET,
  WORLDWIDE_CONTEXT_CATALOG,
  type ContextPlan,
} from '@ifc-lite/site-context';
import proj4 from 'proj4';
import { canonicalRendererPlacement } from '@/hooks/ingest/federationCanonicalReference';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { restartCrsNetwork } from '@/lib/geo/crs-network';
import { resolveProjectionId } from '@/lib/geo/reproject';
import { useViewerStore } from '@/store';
import { SITE_CONTEXT_RADII, type SiteContextRadius } from '@/store/slices/siteContextSlice';
import { configuredContextServices, contextServiceCapabilities, elevationServiceMode, footprintGroundPolicy } from './context-services';
import { nycTerrainWindow } from './nyc-terrain';
import { nycCovers, NYC_CREDIT } from './nyc-coverage';
import { declarableHeightReferences } from './regional-coverage';
import { registerSiteContextCleanup } from './session-cleanup';
import { AREA_ADAPTERS, DEFAULT_ADAPTERS, DEFAULT_CAPABILITIES, VIEWER_DATASETS } from './worldwide-adapters';
import type { TerrainGroundGrid } from '@/hooks/ingest/terrainGroundGrid';
import type { StreetscapeArea } from './streetscape-plan';
import { planStreetscapeQueries, streetscapeArea, type StreetscapeQueries } from './streetscape-queries';
import { extractTerrainGroundGrid } from './terrain-ground-grid';
import { geographicBox, projectedBox, requestCell, type LayerRequest, type RequestArea, type RequestBox } from './request-boxes';
import { captureSiteContextAnchorInputs, modelPlacement } from './site-context-anchor';

export interface WorldwideContextPlanResult {
  lon: number;
  lat: number;
  crs: string;
  projectedCenter?: readonly [number, number];
  bounds: [number, number, number, number];
  /** What this plan asks for, to compare with what a loaded layer was asked for. */
  area: RequestArea;
  verticalCrs: string | null;
  /** Height references the user may declare; empty unless the IFC names none at all. */
  heightReferences?: string[];
  placementKey: string;
  layers: WorldwideLayer[];
  /** Kinds whose detailed source could not be placed; the planned layer, if any, is the approximate one. */
  unavailable: WorldwideLayer['kind'][];
  /** The widest radius at which a detailed source serves a kind that only has the approximate one, or none, here. */
  detailedWithin: Partial<Record<WorldwideLayer['kind'], SiteContextRadius>>;
  streetscape: StreetscapeQueries;
  /** Where the street plan asks for what its own services leave out. */
  streetscapeFallback: StreetscapeArea;
}

type Dataset = ContextPlan['layers'][number]['patches'][number]['choices'][number];
export interface WorldwideLayer {
  kind: 'buildings' | 'terrain';
  dataset: Dataset;
  bounds: WorldwideContextPlanResult['bounds'];
  approximatePreview?: boolean;
  fallback?: WorldwideLayer;
}

/** What a measured layer is asked for; an approximate one is never kept, so nothing compares it. */
export function layerRequest({ dataset, bounds, approximatePreview }: WorldwideLayer, { cell, radius }: RequestArea): { request?: LayerRequest } {
  return approximatePreview || !dataset.frame.crs ? {} : { request: { cell, radius, crs: dataset.frame.crs, bounds } };
}

export function buildWorldwideLayerFile(
  layer: WorldwideLayer,
  crs: string,
  massing: Parameters<typeof buildFootprintRequestFile>[2],
  projectedCenter?: readonly [number, number] | null,
): File {
  if (layer.dataset.adapterId === GLOBAL_ELEVATION_ADAPTER_ID) return buildElevationRequestFile(layer.bounds);
  if (layer.dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID) {
    const { mode, requiresLoadedGroundGrid } = footprintGroundPolicy(massing ?? 'planar');
    const grid = mode === 'planar' ? null : extractTerrainGroundGrid(crs, undefined, projectedCenter);
    if (requiresLoadedGroundGrid ? !grid?.verticalCrs : Boolean(grid && !grid.verticalCrs && !grid.approximateHeights)) throw new Error('Load complete terrain in the project’s coordinate system before loading building massing.');
    return buildFootprintRequestFile(layer.bounds, crs, massing, grid);
  }
  const adapter = AREA_ADAPTERS[layer.dataset.adapterId];
  if (!adapter) throw new Error('Unsupported context adapter');
  if (adapter.provider === '3dbag-area') return buildThreeDBagAreaRequestFile(layer.bounds, layer.fallback !== undefined);
  return new File([JSON.stringify({ type: 'IfcLiteContextSource', version: 1, provider: adapter.provider, bounds: layer.bounds, layer: layer.kind })], `${adapter.provider}.context.json`, { type: 'application/json' });
}

/** Worldwide sources whose heights and outlines are approximate, whoever serves them. */
const isApproximate = (dataset: Dataset) => dataset.adapterId === GLOBAL_ELEVATION_ADAPTER_ID || dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID;

/** Whether a layer shows measured blocks without roof shapes. Its credits tell, also once it is loaded. */
export const isBlocks = (attribution: readonly { datasetId: string }[] | undefined): boolean =>
  attribution !== undefined && attribution.some(credit => credit.datasetId === VIENNA_BLOCKS_DATASET.datasetId);

/** Whether a loaded layer came from an official source that the worldwide loader asks first. Its credits tell. */
export const isOfficialFirst = (kind: WorldwideLayer['kind'], attribution: readonly { datasetId: string }[] | undefined): boolean => {
  const official = kind === 'terrain' ? JAPAN_GSI_TERRAIN.credit.datasetId : NYC_CREDIT.datasetId;
  return attribution !== undefined && attribution.some(credit => credit.datasetId === official);
};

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
  const cell = requestCell(lon, lat);
  const geoBounds = geographicBox(cell, radiusMetres);
  const height = frame.spatialReference.vertical?.id;
  const verticalCrs = height && own.spatialReference.vertical?.id === height ? height : null;
  const heightReferences = declarableHeightReferences(own.spatialReference, geoBounds, height);
  const capabilities = [...DEFAULT_CAPABILITIES, ...contextServiceCapabilities()];
  const unreachable = new Set<WorldwideLayer['kind']>();
  const detailedWithin: WorldwideContextPlanResult['detailedWithin'] = {};
  const configured = configuredContextServices();
  // Read by the browser itself, so it needs no declared height system; an operator's own service does.
  const isBrowserDirect = (d: Dataset) => (d.adapterId === GLOBAL_ELEVATION_ADAPTER_ID && !configured.elevation) || (d.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID && !configured.footprints);
  const plan = planContext({
    bounds: geoBounds,
    layers: ['terrain', 'buildings'],
    availableAdapters: DEFAULT_ADAPTERS,
    availableCapabilities: capabilities,
  }, {
    ...WORLDWIDE_CONTEXT_CATALOG,
    datasets: VIEWER_DATASETS.filter(dataset =>
      dataset.health !== 'unavailable' && !Object.values(dataset.rights).includes('deny')
      && (isBrowserDirect(dataset) || (verticalCrs !== null
        && (dataset.frame.verticalCrs === verticalCrs || dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID)))),
  });
  const layers: WorldwideLayer[] = [];
  const requestBoxes: Record<string, RequestBox> = {};
  for (const { kind, patches } of plan.layers) {
    if (kind !== 'terrain' && kind !== 'buildings') continue;
    // Measured sources first; the approximate worldwide ones stand in where none can be used.
    const choices = [...patches[0]?.choices ?? []].sort((a, b) => Number(isApproximate(a)) - Number(isApproximate(b)));
    let preferred: WorldwideLayer | undefined;
    for (const dataset of choices) {
      if (!patches.every(patch => patch.choices.some(choice =>
        choice.providerId === dataset.providerId && choice.datasetId === dataset.datasetId))) continue;
      try {
        const extent = await layerBounds(dataset, cell, geoBounds, radiusMetres, requestBoxes);
        if (!extent) {
          const within = await widestRadius(dataset, cell, radiusMetres);
          if (within && within > (detailedWithin[kind] ?? 0)) detailedWithin[kind] = within;
          continue;
        }
        const candidate: WorldwideLayer = { kind, dataset, bounds: extent, ...(isApproximate(dataset) ? { approximatePreview: true } : {}) };
        // The direct 3D preview tries NYC first. Show both possible recipients before loading.
        if (dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID && !configured.footprints && nycCovers(extent)) {
          candidate.dataset = { ...dataset, attribution: [NYC_CREDIT, ...dataset.attribution] };
        }
        // The direct worker may try GSI before the worldwide sources. Disclose it before loading.
        if (dataset.adapterId === GLOBAL_ELEVATION_ADAPTER_ID && elevationServiceMode() === 'browser-direct'
          && JAPAN_GSI_TERRAIN.covers(extent)) {
          candidate.dataset = { ...dataset, attribution: [JAPAN_GSI_TERRAIN.credit, ...dataset.attribution] };
        }
        if (preferred) { preferred.fallback = candidate; break; }
        preferred = candidate;
        layers.push(preferred);
      } catch (error) {
        console.warn('[site-context] Could not plan the provider extent:', error);
        unreachable.add(kind);
        if (cache) cache.expires = 0;
      }
    }
  }
  const streetscape = await planStreetscapeQueries({
    radius: radiusMetres, cell, project: (target, radius) => projectedBox(cell, radius, target),
  });
  if (cache && streetscape.unplaced.length) cache.expires = 0;
  for (const layer of layers) if (!layer.approximatePreview) delete detailedWithin[layer.kind];
  const unavailable = [...unreachable].filter(kind => layers.every(layer => layer.kind !== kind || layer.approximatePreview));
  return captureSiteContextAnchorInputs(modelId).placement === inputs.placement
    ? { lon, lat, crs, projectedCenter: [projected[0], projected[1]], verticalCrs, heightReferences, bounds: geoBounds, area: { cell, radius: radiusMetres, projected: requestBoxes }, placementKey: inputs.placement, layers, unavailable, detailedWithin,
        streetscape, streetscapeFallback: streetscapeArea(cell, radiusMetres, 'osm') }
    : null;
}

/** The box to ask `dataset` for, or null where it does not serve one that holds the whole radius. Notes the box in `projected`. */
async function layerBounds(dataset: Dataset, cell: RequestBox, wgs84: RequestBox, radius: number, projected: Record<string, RequestBox>): Promise<RequestBox | null> {
  const adapter = AREA_ADAPTERS[dataset.adapterId];
  if (!adapter) return wgs84;
  if (adapter.provider === 'nyc-3dep' && !nycCovers(wgs84)) return null;
  const { crs, horizontalUnitToMetres } = dataset.frame;
  if (!crs || horizontalUnitToMetres !== 1) return null;
  const box = projected[crs] ??= await projectedBox(cell, radius, crs);
  if (adapter.provider === 'nyc-3dep' && !nycTerrainWindow(box)) return null;
  const [west, south, east, north] = box;
  return Math.max(east - west, north - south) <= adapter.maxWidth ? box : null;
}

/** The widest radius on offer below `radius` that `dataset` serves around the cell. */
async function widestRadius(dataset: Dataset, cell: RequestBox, radius: number): Promise<SiteContextRadius | null> {
  for (const smaller of SITE_CONTEXT_RADII.filter(offered => offered < radius).sort((a, b) => b - a)) {
    if (await layerBounds(dataset, cell, geographicBox(cell, smaller), smaller, {})) return smaller;
  }
  return null;
}

/** `requireAll`: another source can stand in, so an area with gaps is refused. */
export function buildThreeDBagAreaRequestFile(bounds: [number, number, number, number], requireAll = false): File {
  validateThreeDBagAreaBounds(bounds);
  const payload = JSON.stringify({ type: 'IfcLiteContextSource', version: 1, provider: '3dbag-area', bounds, ...(requireAll ? { requireAll } : {}) });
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

/** `failed`: the project's position could not be worked out. */
export type WorldwideContextPlanStatus = 'pending' | 'ready' | 'failed';

interface CachedPlanEntry {
  expires: number;
  status: WorldwideContextPlanStatus;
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

export function getWorldwideContextPlanStatus(key: string): WorldwideContextPlanStatus {
  return planCache.get(key)?.status ?? 'pending';
}

function startPlan(modelId: string, radiusMetres: number, key: string): CachedPlanEntry {
  const entry: CachedPlanEntry = {
    expires: Infinity, status: 'pending', value: null, listeners: planCache.get(key)?.listeners ?? new Set(),
  };
  putPlanEntry(key, entry);
  const settle = (value: WorldwideContextPlanResult | null) => {
    if (planCache.get(key) !== entry) return;
    entry.status = value ? 'ready' : 'failed';
    entry.value = value;
    for (const fn of entry.listeners) fn();
  };
  void resolveWorldwideContextPlan(modelId, radiusMetres, entry).then(settle, (error: unknown) => {
    console.warn('[site-context] Could not plan worldwide context:', error);
    settle(null);
  });
  return entry;
}

export function subscribeWorldwideContextPlan(
  modelId: string,
  radiusMetres: number,
  listener: () => void,
  key = worldwideContextPlanKey(modelId, radiusMetres),
): () => void {
  let entry = planCache.get(key);
  // A failure is shown but never reused: the next subscriber plans again.
  if (!entry || entry.status === 'failed' || (entry.status === 'ready' && entry.expires <= Date.now())) {
    entry = startPlan(modelId, radiusMetres, key);
  }
  const { listeners } = entry;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Plan again now, for a user who saw a source or the position fail. */
export function retryWorldwideContextPlan(modelId: string, radiusMetres: number, key: string): void {
  restartCrsNetwork();
  for (const fn of startPlan(modelId, radiusMetres, key).listeners) fn();
}
