/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads the 2D site plan from the municipal and national services, and from OpenFreeMap what they leave out. */

import type { CrsEngine, CrsTransformer } from '@ifc-lite/geo';
import {
  fetchFranceStreetscape, loadHelsinkiVectors, readBerlinStreetscape, readBgtContext, readDutchBagFootprints,
  readOsmStreetscape, readViennaTrees, streetscapeCredits,
} from '@ifc-lite/site-context';
import { createContextCrsEngine } from '@/lib/geo/context-crs';
import { PLAN_SOURCE_EPSG, selectStreetLayers, withQueryLimit } from '@/lib/site-context/streetscape-plan';
import type {
  PlanGeometry, PlanKind, PlanPoint, StreetscapeFeature, StreetscapeLayer, StreetscapePlan,
  StreetscapeQuery, StreetscapeWorkerRequest,
} from '@/lib/site-context/streetscape-plan';

/** Shared by all services and the datum grid, so that a hanging one leaves OpenFreeMap (15 s) its time within the run's 45 s. */
const SERVICES_TIMEOUT_MS = 25_000;
/** Per layer, so that a crowded one costs no other. No reader returns more for a layer, except the BGT ones. */
const MAX_LAYER_POINTS = 120_000;

const KINDS = {
  bag: ['building'], bgt: ['road', 'water', 'bridge', 'tree'], helsinki: ['road', 'building'],
  france: ['road', 'water', 'tree'], berlin: ['road', 'water', 'bridge', 'tree'], vienna: ['tree'],
} as const satisfies Record<StreetscapeQuery['provider'], readonly PlanKind[]>;
const FALLBACK_KINDS = ['road', 'water', 'bridge', 'tree', 'vegetation', 'rail'] as const;

type SourcePoint = readonly [number, number] | readonly [number, number, number];
type SourceGeometry = { type: 'Point'; coordinates: SourcePoint }
  | { type: 'LineString'; coordinates: readonly SourcePoint[] }
  | { type: 'Polygon' | 'MultiLineString'; coordinates: readonly (readonly SourcePoint[])[] }
  | { type: 'MultiPolygon'; coordinates: readonly (readonly (readonly SourcePoint[])[])[] };

interface SourceLayer extends Pick<StreetscapeLayer, 'kind' | 'status' | 'reasons' | 'attribution'> {
  features: readonly { id: string; geometry: SourceGeometry; outline?: readonly (readonly SourcePoint[])[]; onGround?: boolean }[];
}

function pointCount(geometry: SourceGeometry): number {
  switch (geometry.type) {
    case 'Point': return 1;
    case 'LineString': return geometry.coordinates.length;
    case 'MultiPolygon': return geometry.coordinates.reduce((sum, polygon) => sum + polygon.reduce((points, ring) => points + ring.length, 0), 0);
    default: return geometry.coordinates.reduce((sum, line) => sum + line.length, 0);
  }
}

function planGeometry(geometry: SourceGeometry, point: (position: SourcePoint) => PlanPoint): PlanGeometry {
  const line = (positions: readonly SourcePoint[]) => positions.map(point);
  switch (geometry.type) {
    case 'Point': return { type: 'Point', coordinates: point(geometry.coordinates) };
    case 'LineString': return { type: 'LineString', coordinates: line(geometry.coordinates) };
    case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: geometry.coordinates.map(polygon => polygon.map(line)) };
    default: return { type: geometry.type, coordinates: geometry.coordinates.map(line) };
  }
}

/**
 * How a service's coordinates are placed. Starts beside the request, so that a slow datum grid takes no time
 * from it, and gives up with it. Without its grid a layer would lie up to 170 m off, so it is refused.
 */
function placement(engine: CrsEngine, epsg: number, signal: AbortSignal): Promise<CrsTransformer> {
  const refusal = new Error(`The layer could not be placed: the datum grid of EPSG:${epsg} is not available.`);
  const placed = new Promise<CrsTransformer>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(refusal), { once: true });
    engine.resolveCrs({ epsg }).then(transform => {
      if (transform?.datumShift === 'as-defined') resolve(transform);
      else reject(refusal);
    }, reject);
  });
  placed.catch(() => { /* swallow-ok: whoever places a layer awaits the same promise and reports it */ });
  return placed;
}

async function planLayer({ features: source, ...layer }: SourceLayer, placed?: Promise<CrsTransformer>): Promise<StreetscapeLayer> {
  const transform = await placed;
  const toPlan = ([east, north]: SourcePoint): PlanPoint => {
    if (!transform) return [east, north];
    const converted = transform.toWgs84([east, north]);
    if (!converted) throw new Error('Street plan geometry falls outside the supported projection.');
    return [converted[0], converted[1]];
  };
  const features: StreetscapeFeature[] = [];
  let remaining = MAX_LAYER_POINTS, oversized = 0, misplaced = 0;
  for (const { id, geometry, outline, onGround } of source) {
    const points = pointCount(geometry);
    if (points > remaining) { oversized++; continue; }
    remaining -= points;
    try {
      features.push({ id, geometry: planGeometry(geometry, toPlan), ...(outline ? { outline: outline.map(line => line.map(toPlan)) } : {}),
        ...(onGround === undefined ? {} : { onGround }) });
    } catch (error) {
      console.warn('[site-context] Refusing an unprojectable street feature:', error);
      misplaced++;
    }
  }
  // The list is cut after ten, and what the plan itself left out matters most.
  const reasons: string[] = [];
  if (oversized) reasons.push(`Too much detail to draw: ${oversized} of ${source.length} features were left out.`);
  if (misplaced) reasons.push(`${misplaced} of ${source.length} features could not be placed.`);
  reasons.push(...layer.reasons);
  const status = layer.status === 'received' && (oversized || misplaced) ? 'partial' : layer.status;
  // An incomplete answer without a single feature is no part of the plan.
  return { ...layer, features, reasons, status: status === 'partial' && !features.length ? 'unknown' : status };
}

function unavailable(kind: PlanKind, error: unknown): StreetscapeLayer {
  return { kind, features: [], status: 'unknown', reasons: [error instanceof Error ? error.message : String(error)], attribution: [] };
}

/** Whether a level stated by a source is the ground's. Nothing is concluded from a missing one. */
const isGround = (level: unknown, ground: readonly unknown[]): boolean | undefined =>
  level === null || level === undefined || level === 'unknown' ? undefined : ground.includes(level);

async function serviceLayers({ provider, bounds }: StreetscapeQuery, engine: CrsEngine, signal: AbortSignal): Promise<StreetscapeLayer[]> {
  const epsg = PLAN_SOURCE_EPSG[provider];
  const placed = epsg === undefined ? undefined : placement(engine, epsg, signal);
  const attribution = streetscapeCredits(provider, bounds);
  switch (provider) {
    case 'bag': {
      const { footprints, coverage } = await readDutchBagFootprints({ bounds, signal });
      return [await planLayer({
        kind: 'building', attribution, reasons: coverage.reasons,
        status: coverage.status === 'complete' ? 'received' : coverage.status,
        features: footprints.map(({ parentId, polygons }) => ({ id: parentId, geometry: { type: 'MultiPolygon', coordinates: polygons } })),
      }, placed)];
    }
    case 'bgt': {
      const result = await readBgtContext({ bounds, signal });
      const collections = { waterdeel: 'water', wegdeel: 'road', overbruggingsdeel: 'bridge', vegetatieobject_punt: 'tree' } as const;
      return Promise.all(Object.entries(collections).map(([collection, kind]) => {
        const reasons = result.gaps.filter(gap => gap.collection === null || gap.collection === collection)
          .map(gap => gap.bounds ? `${gap.message} (RD New window ${gap.bounds.join(', ')})` : gap.message);
        return planLayer({
          kind, attribution, reasons, status: reasons.length ? 'partial' : 'received',
          features: result.features.filter(feature => feature.collection === collection)
            .map(feature => ({ ...feature, onGround: isGround(feature.grade, ['at-grade']) })),
        }, placed);
      }));
    }
    case 'france': {
      const { layers } = await fetchFranceStreetscape({ bounds, signal });
      return Promise.all(layers.map(({ kind, source, features, coverage }) => planLayer({
        kind, attribution: source.attribution, reasons: coverage.reasons,
        status: coverage.status === 'complete' ? 'received' : 'partial',
        // A ford (« gué ») lies on the ground too.
        features: features.map(feature => ({ ...feature, onGround: isGround(feature.properties.relativeGroundPosition, ['0', 'Gué ou radier']) })),
      }, placed)));
    }
    case 'berlin': {
      const { features, coverage } = await readBerlinStreetscape({ bounds, signal });
      return Promise.all(KINDS.berlin.map(kind => planLayer({
        kind, attribution, reasons: coverage[kind]?.reasons ?? [], status: coverage[kind]?.status === 'complete' ? 'received' : 'partial',
        features: features.filter(feature => feature.kind === kind)
          .map(feature => ({ ...feature, onGround: isGround(feature.properties.verkehrsebene, [0]) })),
      })));
    }
    case 'vienna': {
      const { features, gaps } = await readViennaTrees({ bounds, signal });
      return [await planLayer({ kind: 'tree', attribution, reasons: gaps, status: gaps.length ? 'partial' : 'received', features })];
    }
    case 'helsinki': return Promise.all(([['roads', 'road'], ['buildings', 'building']] as const).map(async ([layer, kind]) => {
      const result = await loadHelsinkiVectors(layer, bounds, signal);
      return result.kind === 'gap' ? unavailable(kind, result.code) : planLayer({
        kind, attribution, reasons: result.reasons, status: result.complete ? 'received' : 'partial',
        features: result.features.map(({ id, polygons }) => ({ id, geometry: { type: 'MultiPolygon', coordinates: polygons } })),
      }, placed);
    }));
  }
}

/** Asks for the layers nobody has supplied. A fallback without features leaves the service's own result standing. */
async function withFallback(layers: StreetscapeLayer[], { bounds, limitedRadius }: StreetscapeWorkerRequest['fallback']): Promise<Omit<StreetscapePlan, 'bounds'>> {
  const missing = FALLBACK_KINDS.filter(kind => !layers.some(layer => layer.kind === kind && layer.features.length > 0));
  const roads = layers.find(layer => layer.kind === 'road')?.features ?? [];
  const lacksGround = roads.length > 0 && roads.every(road => road.onGround === undefined);
  if (!missing.length && !lacksGround) return { layers };
  let groundRoads: StreetscapeLayer | undefined;
  const own = new Map<PlanKind, StreetscapeLayer>(layers.map(layer => [layer.kind, layer]));
  try {
    const result = await readOsmStreetscape({ bounds, layers: lacksGround ? [...missing, 'road'] : missing });
    for (const { kind, status } of result.coverage) {
      const before = own.get(kind);
      const layer = await planLayer({
        kind, status, attribution: streetscapeCredits('osm', bounds),
        // OpenStreetMap marks what is not on the ground, so an unmarked road is.
        // A tree POI with no level gives us a location only.
        features: result.features.filter(feature => feature.kind === kind).map(feature => ({
          ...feature, onGround: kind === 'tree' ? isGround(feature.grade, ['at-grade']) : feature.grade === 'unknown',
        })),
        reasons: [...before?.reasons ?? [], ...result.gaps.map(gap => gap.message)],
      });
      if (kind === 'road' && lacksGround) groundRoads = layer.features.length ? withQueryLimit(layer, limitedRadius) : undefined;
      else if (!before || layer.features.length) own.set(kind, withQueryLimit(layer, limitedRadius));
    }
  } catch (error) {
    console.warn('[site-context] OpenFreeMap could not be read:', error);
    for (const kind of missing) {
      const before = own.get(kind), failure = unavailable(kind, error);
      own.set(kind, before ? { ...before, reasons: [...before.reasons, ...failure.reasons] } : failure);
    }
  }
  return { layers: [...own.values()], ...(groundRoads ? { groundRoads } : {}) };
}

/** Everything that finished in time; a service that fails or hangs costs its own layers only. */
export async function readPlanLayers({ bounds, sources, fallback }: StreetscapeWorkerRequest, signal = AbortSignal.timeout(SERVICES_TIMEOUT_MS)): Promise<StreetscapePlan> {
  const engine = createContextCrsEngine();
  const candidates = await Promise.all(sources.map(async query => {
    try {
      return (await serviceLayers(query, engine, signal)).map(layer => withQueryLimit(layer, query.limitedRadius));
    } catch (error) {
      console.warn(`[site-context] The ${query.provider} street plan could not be read:`, error);
      return KINDS[query.provider].map(kind => unavailable(kind, error));
    }
  }));
  return { bounds, ...await withFallback(selectStreetLayers(candidates.flat()), fallback) };
}
