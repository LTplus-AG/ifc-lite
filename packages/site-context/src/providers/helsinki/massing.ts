/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extrudeContextMassing } from '@ifc-lite/tiles3d';
import { samplePolygonGroundElevation } from '../../footprint-rings.js';
import type { ContextSnapshot, ContextSnapshotFeature } from '../../snapshot-types.js';
import { HELSINKI_FOOTPRINTS, HELSINKI_TERRAIN } from './catalog.js';
import { loadHelsinkiVectors } from './street-vectors.js';
import { loadHelsinkiTerrain, type HelsinkiBounds, type HelsinkiTerrainResult } from './terrain.js';

interface ExtrudedPart {
  origin: [number, number, number];
  positions: number[];
  normals: number[];
  indices: number[];
}

export interface HelsinkiMassingOptions {
  /** Optional visible estimate when the register lacks a storey count. Missing heights otherwise stay gaps. */
  defaultHeightMetres?: number;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

type Grid = Extract<HelsinkiTerrainResult, { kind: 'grid' }>;

function groundSampler(grid: Grid) {
  const [east, north] = grid.origin;
  const [dx, dy] = grid.spacing;
  return (x: number, y: number): number | null => {
    const col = (x - east) / dx;
    const row = (y - north) / dy;
    const u = Math.floor(col);
    const v = Math.floor(row);
    if (u < 0 || u + 1 >= grid.width || v < 0 || v + 1 >= grid.height) return null;
    const a = v * grid.width + u;
    const corners = [a, a + 1, a + grid.width, a + grid.width + 1];
    if (corners.some(index => grid.nodata[index])) return null;
    const [z00, z10, z01, z11] = corners.map(index => grid.elevations[index]);
    const fx = col - u;
    const fy = row - v;
    return (z00 * (1 - fx) + z10 * fx) * (1 - fy) + (z01 * (1 - fx) + z11 * fx) * fy;
  };
}

/** Derive visual massing from city footprints and WCS ground; never imports the unqualified tile heights. */
export async function loadHelsinkiBuildingMassing(bounds: HelsinkiBounds, options: HelsinkiMassingOptions = {}): Promise<ContextSnapshot> {
  const { signal, fetch, defaultHeightMetres } = options;
  if (defaultHeightMetres !== undefined && (!Number.isFinite(defaultHeightMetres) || defaultHeightMetres <= 0 || defaultHeightMetres > 500)) {
    throw new RangeError('Helsinki fallback height must be in (0, 500] metres');
  }
  const deadline = AbortSignal.timeout(15_000);
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const [footprints, terrain] = await Promise.all([
    loadHelsinkiVectors('buildings', bounds, operation, fetch),
    loadHelsinkiTerrain(bounds, operation, fetch),
  ]);
  operation.throwIfAborted();
  if (footprints.kind === 'gap' || terrain.kind === 'gap') {
    throw new Error(`Helsinki massing needs footprint and N2000 ground coverage (footprints: ${footprints.kind === 'gap' ? footprints.code : 'ok'}, terrain: ${terrain.kind === 'gap' ? terrain.code : 'ok'})`);
  }

  const sampleGround = groundSampler(terrain);
  const features: ContextSnapshotFeature[] = [];
  const reasons = new Set([...footprints.reasons, ...terrain.reasons]);
  for (const feature of footprints.features) {
    const height = feature.storeys === null ? defaultHeightMetres : feature.storeys * 3;
    if (height === undefined) {
      reasons.add('Some footprints lack a storey count or an explicit fallback height.');
      continue;
    }
    for (const [index, rings] of feature.polygons.entries()) {
      operation.throwIfAborted();
      if (rings.reduce((sum, ring) => sum + ring.length, 0) > 1024) {
        reasons.add('Some footprints exceed the per-polygon meshing budget.');
        continue;
      }
      const ground = samplePolygonGroundElevation(rings[0], sampleGround);
      if (ground === null) {
        reasons.add('Some footprints do not have a usable N2000 ground sample in the query grid.');
        continue;
      }
      const id = feature.polygons.length === 1 ? feature.id : `${feature.id}#${index}`;
      try {
        const raw = await extrudeContextMassing(JSON.stringify([{
          id, rings, height: { kind: 'estimated', height_m: height }, base_elevation_m: ground,
          source_wkb_hex: '', attributes: {},
        }]));
        const [mesh]: ExtrudedPart[] = JSON.parse(raw);
        features.push({
          id, sourceId: HELSINKI_FOOTPRINTS.datasetId, sourceObjectId: feature.id, ifcType: 'IfcBuilding',
          name: 'Estimated Helsinki footprint massing', origin: mesh.origin,
          mesh: { positions: Float32Array.from(mesh.positions), normals: Float32Array.from(mesh.normals), indices: Uint32Array.from(mesh.indices) },
          attributes: { EstimatedHeightMetres: height, NumberOfStoreys: feature.storeys },
          provenance: {
            estimated: true, heightMethod: feature.storeys === null ? 'explicit-default' : 'three-metres-per-storey',
            groundSourceId: HELSINKI_TERRAIN.datasetId, groundElevationMetres: ground, visibilityOnly: true,
          },
        });
      } catch (error) {
        operation.throwIfAborted();
        reasons.add(`A footprint could not be extruded: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  operation.throwIfAborted();
  const complete = footprints.complete && terrain.complete && reasons.size === 0;
  return {
    frame: { crs: 'EPSG:3879', verticalCrs: 'EPSG:3900', origin: [bounds[0], bounds[1], 0], axes: 'east-north-up', unit: 'metre' },
    requiredCapabilities: ['source-provenance', 'usage-policy'],
    sources: [
      {
        id: HELSINKI_FOOTPRINTS.datasetId, providerId: 'helsinki', datasetId: HELSINKI_FOOTPRINTS.datasetId, release: null,
        frame: HELSINKI_FOOTPRINTS.frame, rights: HELSINKI_FOOTPRINTS.rights,
        operation: { kind: 'converted', description: 'Preserve source easting/northing, construct visual massing above independently sampled N2000 WCS terrain using estimated relative height.', accuracyMetres: null },
        provenance: { url: footprints.sourceUrl, bytes: footprints.bytes, geometry: 'estimated-terrain-grounded-massing' },
      },
      {
        id: HELSINKI_TERRAIN.datasetId, providerId: 'helsinki', datasetId: HELSINKI_TERRAIN.datasetId, release: null,
        frame: HELSINKI_TERRAIN.frame, rights: HELSINKI_TERRAIN.rights,
        operation: { kind: 'identity', description: 'N2000 elevation base sampled from the city WCS grid without datum change.', accuracyMetres: null },
        provenance: { url: terrain.sourceUrl, bytes: terrain.bytes },
      },
    ],
    layers: [{
      kind: 'buildings', features, complete, attribution: [...HELSINKI_FOOTPRINTS.attribution, ...HELSINKI_TERRAIN.attribution],
      issues: [{ severity: 'warning', code: 'estimated-helsinki-massing', message: 'Municipal footprints with N2000 terrain bases and estimated heights. Visual context only.' }],
      coverage: { status: complete ? 'complete' : 'partial', requestedExtent: [...bounds], receivedExtent: complete ? [...bounds] : null, reasons: [...reasons] },
    }],
  };
}
