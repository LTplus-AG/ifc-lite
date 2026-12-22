/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { yieldToTimer } from '@ifc-lite/data/yield';
import { resolveCrs } from '@ifc-lite/geo';
import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextBounds, ContextDatasetDescriptor } from '../catalog/types.js';
import { buildTerrainMeshes, sampleTerrain, type TerrainGrid } from '../terrain-mesh.js';
import type { ContextSnapshot, ContextSnapshotLayer, ContextSnapshotSource } from '../snapshot-types.js';
import { buildFranceBuilding, franceBuildingIdentity, FranceFootprintBudgetError, FRANCE_MAX_VERTICES, parseFranceBuildingPage } from './france-buildings.js';
import { FRANCE_CONTEXT_DATASETS, FRANCE_FRAME, FRANCE_MAINLAND, FRANCE_WFS } from './france-catalog.js';
import { decodeFranceTerrain, franceTerrainWindow } from './france-terrain.js';

const PAGE_SIZE = 500;
const PAGE_LIMIT = 12;
const MAX_BYTES = 16 * 1024 * 1024;
const TIMEOUT = 30_000;
const CACHE_TTL = 5 * 60_000;
const CACHE_BYTES = 16 * 1024 * 1024;
const CACHE_ENTRIES = 16;
type FranceLayer = 'buildings' | 'terrain';

export interface FranceContextOptions {
  /** West/south/east/north in Lambert-93 metres; each side 4–2000 m. */
  bounds: ContextBounds;
  layers?: readonly FranceLayer[];
  signal?: AbortSignal;
  /** Optional injected transport for replay or measurement. Bypasses the shared live cache. */
  fetch?: typeof globalThis.fetch;
  cache?: 'session' | 'bypass';
}

interface CacheEntry {
  pages: Uint8Array[];
  bytes: number;
  readOn: number;
  stop?: 'page' | 'vertex';
}
const cache = new Map<string, CacheEntry>();
let cachedBytes = 0;

function forget(key: string, entry: CacheEntry) {
  cache.delete(key);
  cachedBytes -= entry.bytes;
}

function readCache(key: string): CacheEntry | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  forget(key, entry);
  if (Date.now() - entry.readOn >= CACHE_TTL) return undefined;
  cache.set(key, entry);
  cachedBytes += entry.bytes;
  return entry;
}

function writeCache(key: string, pages: Uint8Array[], readOn: number, stop?: CacheEntry['stop']) {
  const bytes = pages.reduce((total, page) => total + page.byteLength, 0);
  if (bytes > CACHE_BYTES) return;
  const old = cache.get(key);
  if (old) forget(key, old);
  for (const [oldKey, entry] of cache) {
    if (cachedBytes + bytes <= CACHE_BYTES && cache.size < CACHE_ENTRIES) break;
    forget(oldKey, entry);
  }
  cache.set(key, { pages, bytes, readOn, stop });
  cachedBytes += bytes;
}

function makeLayer(kind: FranceLayer, bounds: ContextBounds, descriptor: ContextDatasetDescriptor): ContextSnapshotLayer {
  return { kind, features: [], attribution: descriptor.attribution, issues: [], complete: false,
    coverage: { status: 'partial', requestedExtent: bounds, receivedExtent: null, reasons: [] } };
}

function gap(layer: ContextSnapshotLayer, code: string, message: string, count?: number) {
  layer.coverage.reasons.push(message);
  layer.issues.push({ code, severity: 'warning', message, ...(count === undefined ? {} : { count }) });
}

function completeIfCovered(layer: ContextSnapshotLayer, received: ContextBounds) {
  if (layer.coverage.reasons.length) return;
  layer.complete = true;
  layer.coverage.status = 'complete';
  layer.coverage.receivedExtent = received;
}

/** The licence asks for the date of the last update. Each building carries its own; credit the newest one loaded. */
function creditLastUpdate(layer: ContextSnapshotLayer) {
  let newest = '';
  for (const { provenance: { dateModification: date } } of layer.features) {
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) && Number.isFinite(Date.parse(date)) && date > newest) newest = date;
  }
  if (!newest) return;
  // The layer starts with the shared catalogue credit, so replace it instead of writing to it.
  layer.attribution = layer.attribution.map(credit => ({ ...credit, restrictions: [...credit.restrictions],
    text: `${credit.text} (updated ${newest.slice(0, 10)})` }));
}

function source(descriptor: ContextDatasetDescriptor, url: string): ContextSnapshotSource {
  return { id: `ign:${descriptor.datasetId}`, providerId: descriptor.providerId, datasetId: descriptor.datasetId,
    release: null, frame: descriptor.frame, rights: descriptor.rights,
    operation: { kind: 'identity', description: 'Lambert-93 east/north metres and mainland NGF-IGN69 normal heights.',
      accuracyMetres: null },
    provenance: { url, adapterRevision: descriptor.adapterRevision, sourceRevision: descriptor.sourceRevision } };
}

async function checkBounds(bounds: ContextBounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) throw new RangeError('Expected four finite Lambert-93 bounds');
  const [w, s, e, n] = bounds;
  if (e - w < 4 || e - w > 2000 || n - s < 4 || n - s > 2000) throw new RangeError('France context requires a 4–2000 m extent per axis');
  const crs = await resolveCrs({ epsg: 2154 });
  const [west, south, east, north] = FRANCE_MAINLAND;
  for (const p of [[w, s], [w, n], [e, s], [e, n]] as const) {
    const ll = crs?.toWgs84(p);
    if (!ll || ll[0] < west || ll[0] > east || ll[1] < south || ll[1] > north) {
      throw new RangeError('France context requires mainland IGN69 applicability (EPSG:5720)');
    }
  }
}

function pageUrl(bounds: ContextBounds, index: number): string {
  const params = new URLSearchParams({ SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature',
    TYPENAMES: 'BDTOPO_V3:batiment', OUTPUTFORMAT: 'application/json', SRSNAME: 'EPSG:2154',
    BBOX: `${bounds.join(',')},EPSG:2154`, COUNT: String(PAGE_SIZE), SORTBY: 'cleabs' });
  if (index) params.set('STARTINDEX', String(index));
  return `${FRANCE_WFS}?${params}`;
}

function describeError(err: unknown) {
  // Provider/XML errors do not belong in a document. Transport errors are local and short.
  return err instanceof Error ? err.message.slice(0, 300) : 'Unknown provider error';
}

function buildingWindows(bounds: ContextBounds): ContextBounds[] {
  const [west, south, east, north] = bounds;
  const countX = east - west > 800 ? 3 : 1;
  const countY = north - south > 800 ? 3 : 1;
  const dx = (east - west) / countX;
  const dy = (north - south) / countY;
  const windows: { bounds: ContextBounds; distance: number }[] = [];
  for (let row = 0; row < countY; row++) {
    for (let col = 0; col < countX; col++) {
      windows.push({
        bounds: [west + col * dx, south + row * dy,
          col === countX - 1 ? east : west + (col + 1) * dx,
          row === countY - 1 ? north : south + (row + 1) * dy],
        distance: Math.hypot((col - (countX - 1) / 2) * dx, (row - (countY - 1) / 2) * dy),
      });
    }
  }
  return windows.sort((a, b) => a.distance - b.distance).map(window => window.bounds);
}

class FrancePageBudgetError extends Error {}

async function readBuildings(bounds: ContextBounds, layer: ContextSnapshotLayer, src: ContextSnapshotSource,
  terrain: TerrainGrid | undefined, client: BudgetedFetcher, allowCache: boolean, signal: AbortSignal, caller?: AbortSignal) {
  const key = `ign-france-v1/2:${pageUrl(bounds, 0)}:ground=${Boolean(terrain)}`;
  const hit = allowCache ? readCache(key) : undefined;
  const pages: Uint8Array[] = [];
  const ids = new Set<string>();
  const stamps: string[] = [];
  const windows = buildingWindows(bounds);
  const observations = windows.map(window => ({ bounds: window, matched: null as number | null, rows: 0, complete: false }));
  let raw = 0, missing = 0, invalid = 0, duplicates = 0, overlap = 0, usedVertices = 0;
  let admissionStop: CacheEntry['stop'];
  try {
    for (const window of observations) {
      const windowIds = new Set<string>();
      let matched: number | null = null;
      while (!window.complete) {
        signal.throwIfAborted();
        if (pages.length >= PAGE_LIMIT) throw new FrancePageBudgetError('The BD TOPO page limit was reached before the area query finished.');
        if (hit?.stop === 'vertex' && pages.length === hit.pages.length) {
          throw new FranceFootprintBudgetError('BD TOPO footprint budget exceeded');
        }
        const bytes = hit?.pages[pages.length] ?? await client.get(pageUrl(window.bounds, window.rows));
        const page = parseFranceBuildingPage(bytes, PAGE_SIZE);
        if (matched !== null && page.matched !== matched) throw new Error('BD TOPO changed its match count during paging');
        matched = page.matched;
        window.matched = matched;
        window.rows += page.features.length;
        if (matched !== null && window.rows > matched) throw new Error('BD TOPO returned more rows than its match count');
        if (matched !== null && window.rows < matched && !page.features.length) throw new Error('BD TOPO stopped before its declared match count');
        if (page.timestamp) stamps.push(page.timestamp);
        pages.push(bytes);
        raw += page.features.length;
        for (const item of page.features) {
          try {
            const input = franceBuildingIdentity(item);
            if (windowIds.has(input.id)) { duplicates++; continue; }
            windowIds.add(input.id);
            // WFS bbox selection keeps entire footprints that cross adjacent window edges.
            if (ids.has(input.id)) { overlap++; continue; }
            ids.add(input.id);
            const result = buildFranceBuilding(input, src.id, FRANCE_MAX_VERTICES - usedVertices, terrain);
            usedVertices += result.vertices;
            if (!result.feature.mesh) missing++;
            layer.features.push(result.feature);
          } catch (err) {
            if (err instanceof FranceFootprintBudgetError) throw err;
            invalid++;
          }
        }
        window.complete = window.rows === matched || (matched === null && !page.features.length);
        // Let the worker receive cancellation between cached pages as well as live fetches.
        if (!window.complete || window !== observations[observations.length - 1]) {
          await yieldToTimer();
        }
      }
    }
  } catch (err) {
    caller?.throwIfAborted();
    admissionStop = err instanceof FrancePageBudgetError ? 'page'
      : err instanceof FranceFootprintBudgetError ? 'vertex' : undefined;
    gap(layer, admissionStop ? 'ign-buildings-budget' : 'ign-buildings-incomplete', describeError(err));
  }
  const reachedEnd = observations.every(window => window.complete);
  if (reachedEnd && raw === 0) gap(layer, 'ign-buildings-empty', 'BD TOPO returned no buildings; local source coverage is unconfirmed.');
  if (duplicates) gap(layer, 'ign-buildings-duplicate', 'Duplicate CLEABS within a query window were deduplicated; the live query may have changed.', duplicates);
  if (invalid) gap(layer, 'ign-buildings-invalid', 'Some BD TOPO footprints could not be meshed.', invalid);
  if (missing) gap(layer, 'ign-buildings-missing-height', 'Some BD TOPO footprints lack a usable height or base and have no volume.', missing);
  // Cache one verified group, including a prefix stopped by our deterministic admission bounds.
  // Errors and timeouts can heal at any time, and must never enter this cache.
  if (allowCache && !hit && (reachedEnd || admissionStop) && !duplicates && !invalid) writeCache(key, pages, Date.now(), admissionStop);
  src.provenance.responseTimestamps = stamps;
  src.provenance.retrievedOn = new Date(hit?.readOn ?? Date.now()).toISOString();
  layer.provenance = { matched: windows.length === 1 ? observations[0].matched : null, received: raw,
    cacheHit: Boolean(hit), usedFootprintVertices: usedVertices, overlapRows: overlap, windows: observations };
  completeIfCovered(layer, bounds);
}

async function readTerrain(bounds: ContextBounds, layer: ContextSnapshotLayer, src: ContextSnapshotSource,
  client: BudgetedFetcher, allowCache: boolean, signal: AbortSignal, caller?: AbortSignal): Promise<TerrainGrid | undefined> {
  const window = franceTerrainWindow(bounds);
  const key = `ign-france-v1:${window.url}`;
  const hit = allowCache ? readCache(key) : undefined;
  try {
    signal.throwIfAborted();
    const bytes = hit?.pages[0] ?? await client.get(window.url);
    signal.throwIfAborted();
    const grid = decodeFranceTerrain(bytes, window);
    const meshes = buildTerrainMeshes(grid, 0);
    if (!meshes.chunks.length) gap(layer, 'ign-terrain-empty', 'RGE ALTI returned no complete terrain cells for this area.');
    else if (meshes.droppedCells) gap(layer, 'ign-terrain-nodata', 'Cells with missing RGE ALTI samples were omitted.', meshes.droppedCells);
    for (const chunk of meshes.chunks) {
      const objectId = `${window.extent.join(',')}:${window.resolution}:${chunk.row}:${chunk.col}`;
      layer.features.push({ id: `terrain:ign:${objectId}`, sourceId: src.id, sourceObjectId: objectId,
        name: 'RGE ALTI bare earth', ifcType: 'IfcGeographicElement', origin: chunk.origin,
        mesh: chunk.mesh, attributes: {}, provenance: { cells: chunk.cells } });
    }
    if (allowCache && !hit && meshes.chunks.length) writeCache(key, [bytes], Date.now());
    src.provenance.retrievedOn = new Date(hit?.readOn ?? Date.now()).toISOString();
    layer.provenance = { cacheHit: Boolean(hit), samplingMetres: window.resolution,
      width: window.width, height: window.height, rasterExtent: window.extent };
    completeIfCovered(layer, window.extent);
    return grid;
  } catch (err) {
    caller?.throwIfAborted();
    gap(layer, 'ign-terrain-unavailable', describeError(err));
    return undefined;
  }
}

/** Worker-safe bounded IGN request. Unavailable layers remain explicit so the caller can retain its baseline. */
export async function fetchFranceContext(options: FranceContextOptions): Promise<ContextSnapshot> {
  options.signal?.throwIfAborted();
  const bounds: ContextBounds = Array.isArray(options.bounds) ? [...options.bounds] : options.bounds;
  await checkBounds(bounds);
  options.signal?.throwIfAborted();
  const requested = new Set(options.layers ?? ['terrain', 'buildings']);
  if (!requested.size || [...requested].some(kind => kind !== 'buildings' && kind !== 'terrain')) throw new RangeError('Expected terrain and/or buildings');
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(options.signal ? [options.signal] : [])]);
  const allowCache = !options.fetch && options.cache !== 'bypass';
  const fetchPage = options.fetch ?? globalThis.fetch;
  const makeClient = (maxBytes: number, maxRequests: number) => new BudgetedFetcher({ maxBytes, maxRequests,
    timeoutMs: TIMEOUT, signal, fetch: async (url, init) => {
      const response = await fetchPage(url, { ...init, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
      if (response.ok) {
        const expected = url.startsWith(FRANCE_WFS) ? 'application/json' : 'image/x-bil';
        if (!response.headers.get('content-type')?.toLowerCase().startsWith(expected)) {
          await response.body?.cancel();
          throw new TypeError(`Unexpected IGN response type (expected ${expected})`);
        }
      }
      return response;
    } });
  const window = franceTerrainWindow(bounds);
  const terrainClient = makeClient(window.width * window.height * 4, 1);
  const buildingClient = makeClient(MAX_BYTES - 256 * 256 * 4, PAGE_LIMIT);
  const [buildings, terrain] = FRANCE_CONTEXT_DATASETS;
  const sources: ContextSnapshotSource[] = [];
  const layers: ContextSnapshotLayer[] = [];
  let grid: TerrainGrid | undefined;
  // Reserve the single terrain request before paging dense building blocks.
  if (requested.has('terrain')) {
    const src = source(terrain, window.url);
    const layer = makeLayer('terrain', bounds, terrain);
    grid = await readTerrain(bounds, layer, src, terrainClient, allowCache, signal, options.signal);
    layers.push(layer);
    sources.push(src);
  }
  if (requested.has('buildings')) {
    const src = source(buildings, pageUrl(buildingWindows(bounds)[0], 0));
    const layer = makeLayer('buildings', bounds, buildings);
    await readBuildings(bounds, layer, src, grid, buildingClient, allowCache, signal, options.signal);
    creditLastUpdate(layer);
    layers.push(layer);
    sources.push(src);
  }
  options.signal?.throwIfAborted();
  const x = (bounds[0] + bounds[2]) / 2;
  const y = (bounds[1] + bounds[3]) / 2;
  const h = grid ? sampleTerrain(grid, x, y) : NaN;
  for (const layer of layers) {
    const { stats } = layer.kind === 'terrain' ? terrainClient : buildingClient;
    layer.provenance = { ...layer.provenance, transport: { ...stats } };
  }
  return { frame: { ...FRANCE_FRAME, axes: 'east-north-up', unit: 'metre', origin: [x, y, Number.isFinite(h) ? h : 0] },
    originHeight: Number.isFinite(h) ? { terrainHeight: h } : {
      terrainHeight: null, reason: 'No RGE ALTI sample at the site centre; origin Z is a frame anchor only.',
    }, requiredCapabilities: ['source-provenance', 'usage-policy'], sources, layers };
}
