/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fromArrayBuffer } from 'geotiff';
import type { ContextBounds } from '../../catalog/types.js';
import type { CityModelData } from '../../city-model.js';
import { contextSnapshotFromCityModel } from '../../city-model.js';
import { VIENNA_TERRAIN_DATASET } from './catalog.js';
import { validateViennaBounds, viennaCoverage, viennaSource, visitViennaTiles, type ViennaAreaOptions } from './tiles.js';

const STEP = 4;
const TILE_SAMPLES = 2501;

export interface ViennaTerrainOptions extends ViennaAreaOptions {
  /** Invoke the shared Rust height-grid mesher in the context worker. */
  buildHeightGrid(bytes: Uint8Array): CityModelData;
}

export async function fetchViennaTerrain(options: ViennaTerrainOptions) {
  const bounds: ContextBounds = [...options.bounds];
  validateViennaBounds(bounds);
  const west = Math.floor(bounds[0] / STEP) * STEP;
  const north = Math.ceil(bounds[3] / STEP) * STEP;
  const width = Math.ceil((bounds[2] - west) / STEP) + 1;
  const height = Math.ceil((north - bounds[1]) / STEP) + 1;
  const elevations = new Float32Array(width * height);
  const valid = Array<boolean>(elevations.length).fill(false);
  const reasons: string[] = [];
  const result = await visitViennaTiles({ ...options, bounds }, 'terrain', async (tile, bytes, signal) => {
    const tiff = await fromArrayBuffer(bytes.buffer, signal);
    const image = await tiff.getImage(0);
    const [x, y] = image.getOrigin();
    const [dx, dy] = image.getResolution();
    if (image.getWidth() !== TILE_SAMPLES || image.getHeight() !== TILE_SAMPLES || image.getSamplesPerPixel() !== 1
      || image.getGeoKeys()?.ProjectedCSTypeGeoKey !== 31256 || dx !== 1 || dy !== -1
      || image.getGeoKeys()?.GTRasterTypeGeoKey === 2 || x !== tile.bounds[0] - 0.5 || y !== tile.bounds[3] + 0.5
      || image.getSampleFormat() !== 3 || image.getBitsPerSample() !== 32) {
      throw new Error('Vienna DGM must use the declared EPSG:31256 1 m Float32 lattice');
    }
    const colStart = Math.max(0, Math.ceil((tile.bounds[0] - west) / STEP));
    const colEnd = Math.min(width - 1, Math.floor((tile.bounds[2] - west) / STEP));
    const rowStart = Math.max(0, Math.ceil((north - tile.bounds[3]) / STEP));
    const rowEnd = Math.min(height - 1, Math.floor((north - tile.bounds[1]) / STEP));
    if (colEnd < colStart || rowEnd < rowStart) return;
    const rasterX = (col: number) => west + col * STEP - tile.bounds[0];
    const rasterY = (row: number) => tile.bounds[3] - north + row * STEP;
    const left = rasterX(colStart);
    const top = rasterY(rowStart);
    const windowWidth = rasterX(colEnd) - left + 1;
    const raster = await image.readRasters({
      window: [left, top, left + windowWidth, rasterY(rowEnd) + 1], samples: [0], interleave: true, signal,
    });
    signal.throwIfAborted();
    const noData = image.getGDALNoData();
    let conflict = false;
    for (let row = rowStart; row <= rowEnd; row++) {
      for (let col = colStart; col <= colEnd; col++) {
        const z = raster[(rasterY(row) - top) * windowWidth + rasterX(col) - left];
        if (!Number.isFinite(z) || z === noData || z < -100 || z > 600) continue;
        const index = row * width + col;
        if (!valid[index]) {
          valid[index] = true;
          elevations[index] = z;
        } else if (Math.abs(elevations[index] - z) > 0.01) {
          conflict = true;
        }
      }
    }
    if (conflict) reasons.push(`Vienna DGM sheet ${tile.id} disagrees with a neighbouring sheet at shared samples.`);
  });
  reasons.push(...result.reasons);
  if (valid.includes(false)) reasons.push('Vienna DGM has missing or invalid samples in the requested window.');
  const coverage = viennaCoverage(bounds, reasons, reasons.length === 0);
  if (!valid.includes(true)) return { snapshot: null, coverage, transport: result.transport, fallback: 'terrain' as const };

  const positions = Array.from(elevations, (z, i) => [west + (i % width) * STEP, north - Math.floor(i / width) * STEP, z]);
  const encoded = new TextEncoder().encode(JSON.stringify({
    width, height, positions, valid,
    metadata: { format: 'HeightGrid', referenceSystem: 'EPSG:31256', sourceKind: 'DTM' },
  }));
  const snapshot = await contextSnapshotFromCityModel(options.buildHeightGrid(encoded), {
    ...viennaSource(VIENNA_TERRAIN_DATASET), format: 'HeightGrid',
    outputFrame: { crs: 'EPSG:31256', verticalCrs: 'EPSG:8881' },
    provenance: { sheets: result.tiles.map(tile => tile.id), sampleSpacing: STEP, transport: { ...result.transport } },
  });
  const layer = snapshot.layers[0];
  if (!layer?.features.some(feature => feature.mesh)) {
    reasons.push('Vienna DGM has no drawable terrain cells.');
    return { snapshot: null, coverage: viennaCoverage(bounds, reasons, false), transport: result.transport, fallback: 'terrain' as const };
  }
  if (!layer.complete) reasons.push('The height-grid mesher reported omitted terrain.');
  layer.complete = reasons.length === 0;
  layer.coverage = viennaCoverage(bounds, reasons, layer.complete);
  options.signal?.throwIfAborted();
  return { snapshot, coverage: layer.coverage, transport: result.transport, fallback: layer.complete ? null : 'terrain' as const };
}
