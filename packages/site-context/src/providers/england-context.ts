/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extrudeContextMassing } from '@ifc-lite/tiles3d';
import { samplePolygonGroundElevation } from '../footprint-rings.js';
import type { ContextSnapshot, ContextSnapshotFeature, ContextSnapshotLayer } from '../snapshot-types.js';
import { buildTerrainMeshes, sampleTerrain, type TerrainGrid } from '../terrain-mesh.js';
import { englandBuildingsDataset, loadEnglandBuildings, type EnglandBuildingsResult } from './england-buildings.js';
import { englandCogTerrainDataset, loadEnglandCogTerrain } from './england-cog.js';
import { clipStreetscapeGeometry } from './osm-streetscape-geometry.js';
import type { EnglandTerrainOptions, EnglandTerrainResult } from './england-terrain.js';

export interface EnglandContextOptions extends EnglandTerrainOptions {
  /** Source outlines carry no heights. Omit to display ground-seated footprints. */
  estimatedBuildingHeightMetres?: number;
  /** Request buildings with ground by default, or only a terrain snapshot. */
  buildings?: boolean;
}

type Terrain = Extract<EnglandTerrainResult, { kind: 'grid' }>;
type MeshResult = {
  origin: [number, number, number]; positions: number[]; normals: number[]; indices: number[];
  parts: Array<{ name: string; first_index: number; index_count: number }>;
};

function makeTerrainLayer(result: Terrain, grid: TerrainGrid, referenceHeight: number): ContextSnapshotLayer {
  const { chunks, droppedCells } = buildTerrainMeshes(grid, referenceHeight);
  const reasons = [...result.coverage.reasons];
  if (droppedCells) reasons.push('Terrain cells adjoining missing samples were omitted');
  return {
    kind: 'terrain', complete: reasons.length === 0, attribution: englandCogTerrainDataset.attribution, issues: [],
    coverage: { status: reasons.length ? 'partial' : 'complete', requestedExtent: [...result.grid.bounds],
      receivedExtent: reasons.length ? null : [...result.grid.bounds], reasons },
    provenance: { requests: result.transport.requests, rangeBytes: result.transport.bytes, missingSamples: result.grid.missingSamples, droppedCells },
    features: chunks.map(chunk => ({
      id: `${result.grid.id}/${chunk.row}/${chunk.col}`, sourceObjectId: `${result.grid.id}/${chunk.row}/${chunk.col}`, sourceId: result.source.id,
      origin: chunk.origin, mesh: chunk.mesh, ifcType: 'IfcGeographicElement', name: 'Environment Agency LiDAR terrain',
      attributes: {}, provenance: { dataset: result.source.datasetId },
    })),
  };
}

async function makeBuildingLayer(result: EnglandBuildingsResult, grid: TerrainGrid, estimate: number | undefined,
  signal?: AbortSignal): Promise<ContextSnapshotLayer> {
  const id = englandBuildingsDataset.datasetId;
  const reasons = [...result.reasons];
  const features: ContextSnapshotFeature[] = [];
  let missingGround = 0, refused = 0;
  for (const building of result.features) {
    const clipped = clipStreetscapeGeometry({ type: 'MultiPolygon', coordinates: building.polygons }, [...result.bounds], [...result.bounds]);
    if (!clipped || (clipped.type !== 'MultiPolygon' && clipped.type !== 'Polygon')) continue;
    const parts = clipped.type === 'Polygon' ? [clipped.coordinates] : clipped.coordinates;
    for (const [part, rings] of parts.entries()) {
      signal?.throwIfAborted();
      const base = samplePolygonGroundElevation(rings[0], (x, y) => {
        const h = sampleTerrain(grid, x, y);
        return Number.isFinite(h) ? h : null;
      });
      if (base === null) { missingGround++; continue; }
      const key = parts.length === 1 ? building.id : `${building.id}/${part}`;
      let decoded: MeshResult;
      try {
        // For planar output the shared Rust extruder's triangulated roof is used
        // at ground level. No walls or temporary height leave this function.
        const js = await extrudeContextMassing(JSON.stringify([{
          id: key, rings, base_elevation_m: base, height: { kind: 'estimated', height_m: estimate ?? 1 },
          source_wkb_hex: '', attributes: { source: building.id },
        }]));
        [decoded] = JSON.parse(js) as MeshResult[];
      } catch (error) {
        if (signal?.aborted) throw error;
        refused++;
        continue;
      }
      let indices = Uint32Array.from(decoded.indices);
      const positions = Float32Array.from(decoded.positions);
      const normals = Float32Array.from(decoded.normals);
      let meshParts = decoded.parts.map(p => ({ name: p.name, firstIndex: p.first_index, indexCount: p.index_count }));
      if (estimate === undefined) {
        const roof = meshParts.find(p => p.name === 'roof');
        if (!roof) { refused++; continue; }
        indices = indices.slice(roof.firstIndex, roof.firstIndex + roof.indexCount);
        for (let i = 0; i < positions.length; i += 3) {
          positions[i + 2] = 0;
          normals.set([0, 0, 1], i);
        }
        meshParts = [{ name: 'context', firstIndex: 0, indexCount: indices.length }];
      }
      features.push({
        id: `${id}/${key}`, sourceId: id, sourceObjectId: key,
        ifcType: 'IfcBuildingElementProxy', name: 'OS OpenMap Local building',
        origin: decoded.origin, mesh: { positions, normals, indices, parts: meshParts },
        attributes: { ground_elevation_m: base, height_provenance: estimate === undefined ? 'unknown' : 'estimated-user-selected',
          estimated_height: estimate !== undefined, ...(estimate === undefined ? {} : { height_m: estimate }) },
        provenance: { os_id: building.id, sourcePart: part, interiorRings: rings.length - 1, groundBasis: 'Environment Agency native DTM sampled at footprint' },
      });
    }
  }
  if (missingGround) reasons.push(`${missingGround} building parts omitted because terrain did not cover them`);
  if (refused) reasons.push(`${refused} building parts refused by the shared tessellator`);
  return {
    kind: 'buildings', features, attribution: englandBuildingsDataset.attribution.map(credit => result.release
      ? { ...credit, text: `Contains Ordnance Survey data © Crown copyright and database right ${result.release.slice(0, 4)}` } : credit),
    complete: reasons.length === 0,
    issues: [{ severity: 'info', code: 'os-openmap-visual-buildings', message: estimate === undefined
      ? 'Generalized OS building footprints seated on sampled terrain. Building heights are unknown.'
      : 'Generalized OS building footprints use a uniform user-selected preview height. Building heights are unmeasured.' }],
    coverage: { status: reasons.length ? 'partial' : 'complete', requestedExtent: [...result.bounds],
      receivedExtent: reasons.length ? null : [...result.bounds], reasons },
    provenance: { ...result.transport },
  };
}

/** Canonical native snapshot used by the regional worker. Ground and building bases share ODN. */
export async function loadEnglandContext(options: EnglandContextOptions): Promise<ContextSnapshot> {
  const estimate = options.estimatedBuildingHeightMetres;
  if (estimate !== undefined && (!Number.isFinite(estimate) || estimate < 1 || estimate > 100)) throw new RangeError('Building preview height must be 1–100 metres');
  const [terrain, buildings] = await Promise.all([
    loadEnglandCogTerrain(options), options.buildings === false ? null : loadEnglandBuildings(options),
  ]);
  options.signal?.throwIfAborted();
  if (terrain.kind !== 'grid') throw new Error(terrain.message);
  const native = terrain.grid;
  const grid: TerrainGrid = { origin: { x: native.origin[0], y: native.origin[1] }, resolution: 1,
    width: native.width, height: native.height, values: native.elevations };
  const e = (options.bounds[0] + options.bounds[2]) / 2, n = (options.bounds[1] + options.bounds[3]) / 2;
  const center = sampleTerrain(grid, e, n);
  const h = Number.isFinite(center) ? center : native.elevations.find(Number.isFinite);
  if (h === undefined) throw new Error('England terrain has no usable reference height');
  const terrainLayer = makeTerrainLayer(terrain, grid, h);
  if (!terrainLayer.features.length) throw new Error('England terrain has no complete mesh cells');
  const snapshot: ContextSnapshot = {
    frame: { crs: 'EPSG:27700', verticalCrs: 'EPSG:5701', origin: [e, n, h], axes: 'east-north-up', unit: 'metre' },
    originHeight: Number.isFinite(center) ? { terrainHeight: center } : { terrainHeight: null, reason: 'No complete samples at the requested origin' },
    requiredCapabilities: ['source-provenance', 'usage-policy'], sources: [terrain.source], layers: [terrainLayer],
  };
  if (buildings) {
    const dataset = englandBuildingsDataset;
    const layer = await makeBuildingLayer(buildings, grid, estimate, options.signal);
    snapshot.layers.push(layer);
    snapshot.sources.push({
      id: dataset.datasetId, providerId: dataset.providerId, datasetId: dataset.datasetId, release: buildings.release,
      frame: dataset.frame, rights: estimate === undefined ? dataset.rights : { ...dataset.rights, analysis: 'deny' },
      operation: { kind: 'converted', description: 'Native BNG footprints clipped to the request and seated on Environment Agency terrain; source carries no vertical positions or building heights.',
        accuracyMetres: null },
      provenance: { geometrySource: dataset.endpoint.urls[0], sourceRevision: dataset.sourceRevision,
        groundSource: terrain.source.id, previewHeight: estimate ?? null },
    });
  }
  options.signal?.throwIfAborted();
  return snapshot;
}
