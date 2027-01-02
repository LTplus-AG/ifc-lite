/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeasuredSurface } from '../measured-heights.js';
import { englandCogTerrainDataset, loadEnglandCogSurface, type EnglandTerrainOptions } from './england-cog.js';

/** The terrain that England's surface model belongs to: same survey programme, grid and height system. */
export const ENGLAND_TERRAIN_DATASET_ID = englandCogTerrainDataset.datasetId;

/**
 * The Environment Agency's surface with buildings and trees, to measure buildings against. Bounds are
 * EPSG:27700 metres, heights EPSG:5701. Ask for the box of the loaded terrain: the host then learns
 * nothing it has not been told already.
 */
export async function loadEnglandSurface(options: EnglandTerrainOptions): Promise<MeasuredSurface> {
  const result = await loadEnglandCogSurface(options);
  options.signal?.throwIfAborted();
  if (result.kind !== 'grid') throw new Error(result.message);
  const { grid, source, coverage, transport, attribution } = result;
  return {
    name: 'Environment Agency', attribution,
    grid: { origin: { x: grid.origin[0], y: grid.origin[1] }, resolution: 1, width: grid.width, height: grid.height, values: grid.elevations },
    source: { ...source, provenance: { ...source.provenance, requests: transport.requests, rangeBytes: transport.bytes } },
    gaps: coverage.reasons,
  };
}
