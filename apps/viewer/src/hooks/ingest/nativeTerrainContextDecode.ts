/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import init, { IfcAPI, initExtras } from '@ifc-lite/wasm';
import { contextSnapshotFromCityModel, type CityModelData, type CityModelSource, type ContextSnapshot } from '@ifc-lite/site-context';

type Coverage = ContextSnapshot['layers'][number]['coverage'];
export interface NativeGrid {
  width: number;
  height: number;
  origin: readonly [number, number];
  spacing: readonly [number, number];
  elevations: Float32Array;
  nodata: Uint8Array;
}

export async function decodeNativeHeightGrid(bytes: Uint8Array, source: CityModelSource, coverage: Coverage): Promise<ContextSnapshot> {
  await Promise.all([init(), initExtras()]);
  const api = new IfcAPI();
  let model: CityModelData;
  try {
    model = JSON.parse(api.buildHeightGridBytes(bytes));
  } finally {
    api.free();
  }
  const snapshot = await contextSnapshotFromCityModel(model, source);
  const layer = snapshot.layers.find(layer => layer.kind === 'terrain');
  if (!layer?.features.some(feature => feature.mesh?.indices.length)) {
    throw new Error(coverage.reasons.join(' ') || 'The elevation source returned no drawable ground.');
  }
  layer.complete = model.complete && coverage.status === 'complete';
  layer.coverage = layer.complete ? coverage : { ...coverage, status: 'partial' };
  layer.issues.push(...coverage.reasons.map(message => ({ code: 'native-terrain-gap', severity: 'warning' as const, message })));
  return snapshot;
}

/** Preserve source coordinates and mask. The shared Rust mesher clips triangles at invalid samples. */
export async function decodeNativeTerrain(grid: NativeGrid, source: CityModelSource, coverage: Coverage): Promise<ContextSnapshot> {
  const count = grid.width * grid.height;
  if (!Number.isSafeInteger(count) || count < 4 || count > 262_144
    || grid.elevations.length !== count || grid.nodata.length !== count) {
    throw new RangeError('Native terrain exceeds the height-grid budget');
  }
  const valid = Array.from(grid.nodata, (mask, i) => mask === 0 && Number.isFinite(grid.elevations[i]));
  const positions = valid.map((present, i) => [
    grid.origin[0] + (i % grid.width) * grid.spacing[0],
    grid.origin[1] + Math.floor(i / grid.width) * grid.spacing[1],
    present ? grid.elevations[i] : 0,
  ]);
  const bytes = new TextEncoder().encode(JSON.stringify({
    width: grid.width, height: grid.height, positions, valid,
    metadata: { format: 'HeightGrid', referenceSystem: source.outputFrame?.crs, sourceKind: 'DTM' },
  }));
  return decodeNativeHeightGrid(bytes, source, coverage);
}
