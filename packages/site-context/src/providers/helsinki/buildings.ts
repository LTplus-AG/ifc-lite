/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createCrsEngine } from '@ifc-lite/geo';
import { ecefToGeodetic, readTilesetRegion, type FeatureMesh, type RegionReadResult } from '@ifc-lite/tiles3d';
import { HELSINKI_BUILDINGS, HELSINKI_BUILDINGS_URL } from './catalog.js';
import type { HelsinkiBounds } from './terrain.js';

const engine = createCrsEngine();

export interface HelsinkiBuilding {
  id: string;
  /** Absolute projected E/N and decoded unqualified ECEF height slot. Rebase before uploading to f32. */
  positions: Float64Array;
  indices: Uint32Array;
  address: string | null;
  tile: FeatureMesh['tile'];
}

export type HelsinkiBuildingsResult =
  | { kind: 'gap'; code: 'invalid-request' | 'outside-source' | 'budget-exceeded' | 'cancelled' | 'source-unavailable' }
  | {
      kind: 'buildings'; features: HelsinkiBuilding[]; frame: typeof HELSINKI_BUILDINGS.frame;
      complete: boolean; reasons: string[]; requestedBounds: HelsinkiBounds;
      sourceUrl: string; stats: RegionReadResult['stats'];
      heightInterpretation: 'unqualified-ecef-height-slot';
    };

function identical(a: HelsinkiBuilding, b: HelsinkiBuilding): boolean {
  return a.positions.length === b.positions.length && a.indices.length === b.indices.length
    && a.positions.every((value, index) => Math.abs(value - b.positions[index]) < 0.001)
    && a.indices.every((value, index) => value === b.indices[index]);
}

/** Bounded LoD2 worker input. The caller owns worker lifetime and upload. */
export async function loadHelsinkiBuildings(
  bounds: HelsinkiBounds, signal?: AbortSignal, fetchImpl: typeof fetch = fetch,
): Promise<HelsinkiBuildingsResult> {
  if (signal?.aborted) return { kind: 'gap', code: 'cancelled' };
  const [west, south, east, north] = bounds;
  if (!bounds.every(Number.isFinite) || west >= east || south >= north) return { kind: 'gap', code: 'invalid-request' };
  if (east - west > 1000 || north - south > 1000) return { kind: 'gap', code: 'budget-exceeded' };
  const transform = await engine.resolveCrs({ epsg: 3879 });
  if (!transform) return { kind: 'gap', code: 'source-unavailable' };
  const regionPoints = [[west, south], [west, north], [east, south], [east, north]] as const;
  const corners = regionPoints.map(point => transform.toWgs84(point));
  if (corners.some(point => !point)) return { kind: 'gap', code: 'outside-source' };
  const lon = corners.flatMap(point => point ? [point[0]] : []);
  const lat = corners.flatMap(point => point ? [point[1]] : []);
  const region = { west: Math.min(...lon), south: Math.min(...lat), east: Math.max(...lon), north: Math.max(...lat) };
  const [minLon, minLat, maxLon, maxLat] = HELSINKI_BUILDINGS.coverage.bounds[0];
  if (region.east < minLon || region.west > maxLon || region.north < minLat || region.south > maxLat) {
    return { kind: 'gap', code: 'outside-source' };
  }
  const prefix = new URL('.', HELSINKI_BUILDINGS_URL).href;
  const deadline = AbortSignal.timeout(15_000);
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const tiles = await readTilesetRegion({
      url: HELSINKI_BUILDINGS_URL, region, signal: operation, allowedProtocols: ['https:'],
      maxBytes: 12 * 1024 * 1024, maxRequests: 96, maxNodes: 1024, maxDepth: 48, concurrency: 4,
      maxVerticesPerContent: 160_000, maxIndicesPerContent: 480_000,
      maxDecodedVertices: 400_000, maxDecodedIndices: 1_200_000, timeoutMs: 6000,
      metadataIdentityProperty: 'id', metadataTableRowIdLabel: 'features0',
      fetch: async (url, init) => {
        if (!url.startsWith(prefix)) throw new Error('Helsinki tile URL outside dataset directory');
        return fetchImpl(url, { ...init, credentials: 'omit', redirect: 'error', cache: 'no-cache' });
      },
    });
    const failedTiles = tiles.issues.filter(issue => issue.severity !== 'warning');
    const unqualified = new Set(failedTiles.map(issue => issue.url));
    const reasons = new Set(failedTiles.map(issue => issue.message));
    if (tiles.truncated) reasons.add(`Tile budget exceeded (${tiles.truncation?.reason ?? 'unknown'}).`);
    if (region.west < minLon || region.south < minLat || region.east > maxLon || region.north > maxLat) {
      reasons.add('Requested AOI extends beyond the published tileset envelope.');
    }
    const features = new Map<string, HelsinkiBuilding>();
    // Stable traversal order even when network requests complete out of order.
    const ordered = tiles.features.sort((a, b) => a.tile.url < b.tile.url ? -1 : a.tile.url > b.tile.url ? 1 : (a.featureId ?? -1) - (b.featureId ?? -1));
    for (const feature of ordered) {
      operation.throwIfAborted();
      if (unqualified.has(feature.tile.url)) continue;
      const id = feature.sourceObjectId ?? feature.attributes.id;
      if (typeof id !== 'string' || !id.startsWith('BID_') || id.length > 128) {
        reasons.add('One or more meshes have no stable Helsinki building ID.');
        continue;
      }
      const positions = new Float64Array(feature.positions.length);
      let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
      let valid = true;
      for (let i = 0; i < positions.length; i += 3) {
        const g = ecefToGeodetic(feature.positions[i], feature.positions[i + 1], feature.positions[i + 2]);
        const p = transform.fromWgs84([g.lon, g.lat]);
        if (!p || !Number.isFinite(g.height)) {
          valid = false;
          break;
        }
        positions[i] = p[0];
        positions[i + 1] = p[1];
        positions[i + 2] = g.height;
        minE = Math.min(minE, p[0]); minN = Math.min(minN, p[1]);
        maxE = Math.max(maxE, p[0]); maxN = Math.max(maxN, p[1]);
      }
      if (!valid) {
        reasons.add('One or more meshes could not be placed in GK25FIN.');
        continue;
      }
      if (minE > east || maxE < west || minN > north || maxN < south) continue;
      const address = feature.attributes.address;
      const building = { id, positions, indices: feature.indices, address: typeof address === 'string' ? address.slice(0, 512) : null, tile: feature.tile };
      const previous = features.get(id);
      if (!previous) features.set(id, building);
      else if (!identical(previous, building)) reasons.add('One or more building IDs identify conflicting tile meshes.');
    }
    operation.throwIfAborted();
    return {
      kind: 'buildings', features: [...features.values()], frame: HELSINKI_BUILDINGS.frame, requestedBounds: bounds,
      complete: tiles.complete && reasons.size === 0, reasons: [...reasons], sourceUrl: HELSINKI_BUILDINGS_URL, stats: tiles.stats,
      heightInterpretation: 'unqualified-ecef-height-slot',
    };
  } catch {
    // A failed layer surfaces an explicit gap so callers retain baseline coverage.
    return { kind: 'gap', code: signal?.aborted ? 'cancelled' : 'source-unavailable' };
  }
}
