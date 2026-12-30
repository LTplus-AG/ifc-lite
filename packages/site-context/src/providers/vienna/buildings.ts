/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import type { CityModelData } from '../../city-model.js';
import { contextSnapshotFromCityModel } from '../../city-model.js';
import { jsonObject } from '../../snapshot-validation-data.js';
import { validateContextSnapshot } from '../../snapshot-validate.js';
import { viennaCityGmlBatches } from './citygml.js';
import { VIENNA_BUILDINGS_DATASET } from './catalog.js';
import { intersects, viennaCoverage, viennaSource, visitViennaTiles, type ViennaAreaOptions } from './tiles.js';

export interface ViennaBuildingsOptions extends ViennaAreaOptions {
  /** Invoke the shared Rust CityGML decoder in the context worker. */
  parseCityGml(bytes: Uint8Array, lod: '2'): CityModelData;
}

const MAX_OBJECTS = 2500;
const MAX_SCALARS = 4_000_000;
const MAX_METADATA_WORK = 1_500_000;

type CityFeature = CityModelData['features'][number];

function touches(feature: CityFeature, bounds: ContextBounds): boolean {
  const positions = feature.mesh.positions;
  const [east, north] = feature.origin;
  const actual: ContextBounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    const x = east + positions[i];
    const y = north + positions[i + 1];
    actual[0] = Math.min(actual[0], x);
    actual[1] = Math.min(actual[1], y);
    actual[2] = Math.max(actual[2], x);
    actual[3] = Math.max(actual[3], y);
  }
  return intersects(actual, bounds);
}

export async function fetchViennaBuildings(options: ViennaBuildingsOptions) {
  const bounds: ContextBounds = [...options.bounds];
  const features = new Map<string, CityFeature>();
  const decoderGaps = new Set<string>();
  let scalars = 0;
  let batches = 0;
  let selectedDisplayGeometry = false;
  let metadataRemaining = MAX_METADATA_WORK;
  const result = await visitViennaTiles({ ...options, bounds }, 'buildings', async (tile, bytes, signal) => {
    const sheetFeatures = new Map<string, CityFeature>();
    const sheetGaps = new Set<string>();
    let sheetScalars = 0;
    let sheetDisplayGeometry = false;
    let sheetMetadataRemaining = metadataRemaining;
    for (const batch of viennaCityGmlBatches(bytes, bounds)) {
      if (++batches > 256) throw new Error('Vienna CityGML batch budget reached');
      signal.throwIfAborted();
      let model: CityModelData;
      try {
        model = options.parseCityGml(batch, '2');
      } catch (error) {
        sheetGaps.add(`CityGML batch in sheet ${tile.id} was refused: ${String(error)}`);
        continue;
      }
      signal.throwIfAborted();
      if (!['urn:ogc:def:crs,crs:EPSG::31256', 'EPSG:31256'].includes(String(model.metadata.referenceSystem))) {
        throw new Error('Vienna CityGML must declare EPSG:31256');
      }
      sheetDisplayGeometry ||= model.metadata.geometryUse === 'display-only';
      if (!model.complete) sheetGaps.add(`CityGML decoder reported omissions in sheet ${tile.id}.`);
      const byId = new Map(model.features.map(feature => [feature.id, feature]));
      const selected = model.features.filter(feature => touches(feature, bounds));
      const included = new Set(selected.map(feature => feature.id));
      for (let i = 0; i < selected.length; i++) {
        for (const parent of selected[i].parents) {
          const feature = byId.get(parent);
          if (feature && !included.has(parent)) {
            included.add(parent);
            selected.push(feature);
          }
        }
      }
      for (const feature of selected) {
        if (features.has(feature.id) || sheetFeatures.has(feature.id)) continue;
        const mesh = feature.mesh;
        const cost = mesh.positions.length + mesh.normals.length + mesh.indices.length + (mesh.uvs?.length ?? 0);
        if (features.size + sheetFeatures.size >= MAX_OBJECTS || scalars + sheetScalars + cost > MAX_SCALARS) {
          sheetGaps.add('Vienna building selection reached its object or geometry budget.');
          continue;
        }
        // Keep municipal polygon IDs, ring paths and semantic names. The decoder
        // repeats the parent surface name and identifier in each polygon record.
        for (const part of mesh.parts) {
          const value = part.semantic;
          if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.polygonId === 'string') {
            part.semantic = { polygonId: value.polygonId };
            const repair = 'display_tessellation' in part ? part.display_tessellation : null;
            if (repair && typeof repair === 'object' && 'plane_band_m' in repair && 'grid_limit_m' in repair
              && typeof repair.plane_band_m === 'number' && typeof repair.grid_limit_m === 'number') {
              part.semantic.displayTessellation = { planeBandMetres: repair.plane_band_m, gridLimitMetres: repair.grid_limit_m };
            }
          }
        }
        const metadataBudget = { remaining: sheetMetadataRemaining - 400 - feature.id.length };
        try {
          jsonObject({
            attributes: feature.attributes, parents: feature.parents, children: feature.children,
            surfaces: mesh.parts.map(part => [part.name, part.geometry_index, part.surface_index, part.boundary_path, part.lod, part.semantic]),
          }, 'Vienna building metadata', metadataBudget);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          sheetGaps.add('Vienna building selection omitted metadata that exceeded the snapshot budget: ' + error.message);
          continue;
        }
        sheetMetadataRemaining = metadataBudget.remaining;
        sheetFeatures.set(feature.id, feature);
        sheetScalars += cost;
      }
    }
    signal.throwIfAborted();
    for (const [id, feature] of sheetFeatures) features.set(id, feature);
    for (const gap of sheetGaps) decoderGaps.add(gap);
    scalars += sheetScalars;
    metadataRemaining = sheetMetadataRemaining;
    selectedDisplayGeometry ||= sheetDisplayGeometry;
  });
  const reasons = [...result.reasons, ...decoderGaps];
  // Sheet membership is assigned by owner. Overhanging buildings beyond the
  // surveyed neighbour window are possible, even when every requested sheet loads.
  reasons.push('Municipal sheet ownership can leave gaps beyond the 100 m neighbour search.');
  const coverage = viennaCoverage(bounds, reasons, false);
  if (!features.size) return { snapshot: null, coverage, transport: result.transport, fallback: 'buildings' as const };
  const snapshot = await contextSnapshotFromCityModel({
    version: '1.0', metadata: { referenceSystem: 'EPSG:31256', ...(selectedDisplayGeometry ? { geometryUse: 'display-only' } : {}) },
    complete: false, diagnostics: [],
    features: [...features.values()].map(feature => ({
      ...feature, parents: feature.parents.filter(id => features.has(id)),
      children: feature.children.filter(id => features.has(id)),
    })),
  }, {
    ...viennaSource(VIENNA_BUILDINGS_DATASET), format: 'CityGML',
    ...(selectedDisplayGeometry ? { rights: { ...VIENNA_BUILDINGS_DATASET.rights, analysis: 'deny' as const } } : {}),
    originalFrame: { ...VIENNA_BUILDINGS_DATASET.frame, verticalCrs: null },
    provenance: { normalization: 'Repeated identical solid polygons reference the municipal semantic definitions by local ID.', sheets: result.tiles.map(tile => tile.id), sheetExtents: result.tiles.map(tile => [...tile.bounds]), transport: { ...result.transport } },
  });
  snapshot.frame.verticalCrs = VIENNA_BUILDINGS_DATASET.frame.verticalCrs;
  snapshot.sources[0].frame.verticalCrs = snapshot.frame.verticalCrs;
  snapshot.layers[0].coverage = coverage;
  validateContextSnapshot(snapshot);
  options.signal?.throwIfAborted();
  return { snapshot, coverage, transport: result.transport, fallback: 'buildings' as const };
}
