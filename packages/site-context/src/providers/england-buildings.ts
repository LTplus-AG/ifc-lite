/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextDatasetDescriptor } from '../catalog/types.js';
import type { Polygon2D } from '../footprint-rings.js';
import type { EnglandTerrainBounds, EnglandTerrainOptions } from './england-terrain.js';

export const ENGLAND_BUILDING_TILE_ROOT = '/context/os-openmap-local';
const CATALOGUE = 'https://api.os.uk/downloads/v1/products/OpenMapLocal';
const TILE_SIZE = 1000;
const TILE_FEATURE_CAP = 2000;
const BYTE_CAP = 8 * 1024 * 1024;
const VERTEX_CAP = 100000;

export const englandBuildingsDataset: ContextDatasetDescriptor = {
  providerId: 'ordnance-survey', datasetId: 'os-openmap-local-buildings',
  adapterId: 'os-openmap-buildings-v1', adapterRevision: '1', sourceRevision: 'os-openmap-local-prepared-v1',
  release: null, layers: ['buildings'], coverage: { bounds: [[-9, 49.8, 2.1, 61]], confidence: 'hint' },
  status: 'supported', health: 'unknown', requiredCapabilities: ['os-openmap-buildings-v1'],
  frame: { crs: 'EPSG:27700', verticalCrs: null, horizontalUnitToMetres: 1, verticalUnitToMetres: null, axes: ['east', 'north', 'up'] },
  attribution: [{ datasetId: 'os-openmap-local-buildings', text: 'Contains Ordnance Survey data © Crown copyright and database right 2026',
    licence: 'Open Government Licence v3.0', termsUrl: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
    restrictions: ['Prepared from official OS Downloads API OpenMap Local vector data.'],
    termsVerifiedOn: '2026-12-16' }],
  policyId: 'uk-ogl-3',
  rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [CATALOGUE], hosts: ['api.os.uk'], credentialScope: null },
  quality: { geometry: 'Generalized OS building polygons with no observed height attributes', placement: 'declared', acquiredOn: null },
  priority: 15, expectedWork: 2,
};

export interface EnglandBuildingFootprint {
  id: string;
  polygons: Polygon2D[];
}

export interface EnglandBuildingsResult {
  bounds: EnglandTerrainBounds;
  features: EnglandBuildingFootprint[];
  complete: boolean;
  release: string | null;
  reasons: string[];
  transport: { requests: number; bytes: number };
}

async function readPage(response: Response, usage: EnglandBuildingsResult['transport']): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Building service unavailable (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunks: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      usage.bytes += value.byteLength;
      if (usage.bytes > BYTE_CAP) throw new RangeError('Building query exceeded its aggregate byte budget');
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join('')) as unknown;
  } finally {
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function readFootprint(value: unknown, remaining: { vertices: number }): EnglandBuildingFootprint | undefined {
  const feature = object(value);
  const id = object(feature?.properties)?.ID;
  const geometry = object(feature?.geometry);
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id) || !Array.isArray(geometry?.coordinates)) return undefined;
  const raw = geometry.type === 'Polygon' ? [geometry.coordinates]
    : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  const polygons: Polygon2D[] = [];
  for (const poly of raw) {
    if (!Array.isArray(poly) || poly.length === 0 || poly.length > 64) return undefined;
    const polygon: Polygon2D = [];
    let size = 0;
    for (const ring of poly) {
      if (!Array.isArray(ring) || ring.length < 4 || ring.length > 512) return undefined;
      remaining.vertices -= ring.length;
      if (remaining.vertices < 0) throw new RangeError('Building query exceeded its aggregate vertex budget');
      size += ring.length;
      // The shared extruder checks rings for self-intersection. Cap each ring set
      // before handing it to that quadratic check.
      if (size > 512) return undefined;
      const points: Polygon2D[number] = [];
      for (const pt of ring) {
        if (!Array.isArray(pt) || pt.length !== 2 || !pt.every(Number.isFinite)
          || pt[0] < 0 || pt[0] > 700000 || pt[1] < 0 || pt[1] > 1300000) return undefined;
        points.push([pt[0], pt[1]]);
      }
      const first = points[0], last = points[points.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) return undefined;
      polygon.push(points);
    }
    polygons.push(polygon);
  }
  return polygons.length ? { id, polygons } : undefined;
}

function intersects(polygons: Polygon2D[], [west, south, east, north]: EnglandTerrainBounds): boolean {
  return polygons.some(([outer]) => {
    let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
    for (const [x, y] of outer) {
      left = Math.min(left, x); right = Math.max(right, x);
      bottom = Math.min(bottom, y); top = Math.max(top, y);
    }
    return left <= east && right >= west && bottom <= north && top >= south;
  });
}

/** Load whole native footprints from at most four operator-prepared 1 km tiles. */
export async function loadEnglandBuildings(options: EnglandTerrainOptions): Promise<EnglandBuildingsResult> {
  const { bounds, signal: caller } = options;
  const features = new Map<string, EnglandBuildingFootprint>();
  const transport = { requests: 0, bytes: 0 };
  const reasons: string[] = [];
  let release: string | null = null;
  const finish = (): EnglandBuildingsResult => ({ bounds, features: [...features.values()], complete: reasons.length === 0, release, reasons, transport });
  if (caller?.aborted) {
    reasons.push('Building request cancelled');
    return finish();
  }
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || bounds[0] < 0 || bounds[1] < 0 || bounds[2] > 700000 || bounds[3] > 1300000
    || bounds[2] <= bounds[0] || bounds[3] <= bounds[1] || bounds[2] - bounds[0] > 1000 || bounds[3] - bounds[1] > 1000) {
    reasons.push('Building query requires an ordered native BNG AOI no larger than 1 km per axis');
    return finish();
  }
  const timeout = AbortSignal.timeout(15000);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const remaining = { vertices: VERTEX_CAP };
  const [west, south, east, north] = bounds;
  for (let y = Math.floor(south / TILE_SIZE) * TILE_SIZE; y < north && !signal.aborted; y += TILE_SIZE) {
    for (let x = Math.floor(west / TILE_SIZE) * TILE_SIZE; x < east && !signal.aborted; x += TILE_SIZE) {
      if (transport.bytes >= BYTE_CAP || remaining.vertices < 0) break;
      try {
        transport.requests++;
        const response = await (options.fetch ?? globalThis.fetch)(
          `${ENGLAND_BUILDING_TILE_ROOT}/${x}-${y}.json`, { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-cache', signal },
        );
        const data = object(await readPage(response, transport));
        signal.throwIfAborted();
        if (data?.source !== 'os-openmap-local' || data.crs !== 'EPSG:27700' || data.x !== x || data.y !== y
          || typeof data.release !== 'string' || !/^\d{4}-\d{2}$/.test(data.release)
          || !Array.isArray(data.features) || data.features.length > TILE_FEATURE_CAP) throw new Error('Unexpected OS building tile schema');
        if (release !== null && release !== data.release) throw new Error('OS building tiles belong to different releases');
        release = data.release;
        for (const row of data.features) {
          const feature = readFootprint(row, remaining);
          if (!feature) {
            if (!reasons.includes('Unsupported source building outlines omitted')) reasons.push('Unsupported source building outlines omitted');
          } else if (intersects(feature.polygons, bounds) && !features.has(feature.id)) {
            features.set(feature.id, feature);
          }
        }
      } catch (error) {
        if (!signal.aborted) reasons.push(`OS building tile ${x}/${y}: ${error instanceof Error ? error.message : 'unavailable'}`);
      }
    }
  }
  if (caller?.aborted) {
    features.clear();
    reasons.push('Building request cancelled');
  } else if (timeout.aborted) reasons.push('Building deadline reached');
  return finish();
}
