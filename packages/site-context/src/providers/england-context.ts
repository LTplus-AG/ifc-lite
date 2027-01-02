/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextSnapshot, ContextSnapshotLayer } from '../snapshot-types.js';
import { buildTerrainMeshes, sampleTerrain, type TerrainGrid } from '../terrain-mesh.js';
import { englandCogTerrainDataset, loadEnglandCogTerrain, type EnglandTerrainOptions, type EnglandTerrainResult } from './england-cog.js';

type Terrain = Extract<EnglandTerrainResult, { kind: 'grid' }>;

const COARSE = { code: 'england-terrain-2m', severity: 'info' as const,
  message: 'For an area this large the terrain has a height every 2 m, averaged from the 1 m survey. Where building heights are measured, that is done at 1 m.' };

/** The panel lists issues, so every gap has to appear there too. */
const gapIssues = (reasons: readonly string[]) =>
  reasons.map(message => ({ code: 'england-source-gap', severity: 'warning' as const, message }));

function makeTerrainLayer(result: Terrain, grid: TerrainGrid, referenceHeight: number): ContextSnapshotLayer {
  const { chunks, droppedCells } = buildTerrainMeshes(grid, referenceHeight);
  const reasons = [...result.coverage.reasons];
  if (droppedCells) reasons.push('Terrain cells adjoining missing samples were omitted');
  return {
    kind: 'terrain', complete: reasons.length === 0, attribution: englandCogTerrainDataset.attribution, issues: [...gapIssues(reasons), ...(grid.resolution === 1 ? [] : [COARSE])],
    coverage: { status: reasons.length ? 'partial' : 'complete', requestedExtent: [...result.grid.bounds],
      receivedExtent: reasons.length ? null : [...result.grid.bounds], reasons },
    provenance: { samplingMetres: grid.resolution, requests: result.transport.requests, rangeBytes: result.transport.bytes, missingSamples: result.grid.missingSamples, droppedCells },
    features: chunks.map(chunk => ({
      id: `${result.grid.id}/${chunk.row}/${chunk.col}`, sourceObjectId: `${result.grid.id}/${chunk.row}/${chunk.col}`, sourceId: result.source.id,
      origin: chunk.origin, mesh: chunk.mesh, ifcType: 'IfcGeographicElement', name: 'Environment Agency LiDAR terrain',
      attributes: {}, provenance: { dataset: result.source.datasetId },
    })),
  };
}

/** Measured bare-earth terrain in British National Grid and Ordnance Datum Newlyn. */
export async function loadEnglandContext(options: EnglandTerrainOptions): Promise<ContextSnapshot> {
  const terrain = await loadEnglandCogTerrain(options);
  options.signal?.throwIfAborted();
  if (terrain.kind !== 'grid') throw new Error(terrain.message);
  const native = terrain.grid;
  const grid: TerrainGrid = { origin: { x: native.origin[0], y: native.origin[1] }, resolution: native.spacing[0],
    width: native.width, height: native.height, values: native.elevations };
  const e = (options.bounds[0] + options.bounds[2]) / 2, n = (options.bounds[1] + options.bounds[3]) / 2;
  const center = sampleTerrain(grid, e, n);
  const h = Number.isFinite(center) ? center : native.elevations.find(Number.isFinite);
  if (h === undefined) throw new Error('England terrain has no usable reference height');
  const layer = makeTerrainLayer(terrain, grid, h);
  if (!layer.features.length) throw new Error('England terrain has no complete mesh cells');
  return {
    frame: { crs: 'EPSG:27700', verticalCrs: 'EPSG:5701', origin: [e, n, h], axes: 'east-north-up', unit: 'metre' },
    originHeight: Number.isFinite(center) ? { terrainHeight: center } : { terrainHeight: null, reason: 'No complete samples at the requested origin' },
    requiredCapabilities: ['source-provenance', 'usage-policy'], sources: [terrain.source], layers: [layer],
  };
}
