/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { validateThreeDBagAreaBounds } from '@ifc-lite/site-context';
import { validateFootprintRequest } from './footprintContextRequest';
import { REGIONAL_AREA_PROVIDERS, type FootprintMassingMode, type RegionalAreaProvider, type RegionalContextRequest } from './regionalContextClient';
import type { TerrainGroundGrid } from './terrainGroundGrid';

const VALID_MASSING_MODES: readonly FootprintMassingMode[] = ['planar', 'source-heights', 'estimated'];
const MAX_GROUND_GRID_SIDE = 64;

function parseGroundGrid(value: unknown): TerrainGroundGrid {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid terrain ground grid');
  const g = value as Record<string, unknown>;
  const { minE, minN, maxE, maxN, cols, rows, heights, cellCovered, verticalCrs, approximateHeights, sourceDatasetId } = g;
  const cellCount = typeof cols === 'number' && typeof rows === 'number' && Number.isInteger(cols) && Number.isInteger(rows)
    ? (cols - 1) * (rows - 1)
    : 0;
  if (typeof minE !== 'number' || typeof minN !== 'number' || typeof maxE !== 'number' || typeof maxN !== 'number'
    || !Number.isFinite(minE) || !Number.isFinite(minN) || !Number.isFinite(maxE) || !Number.isFinite(maxN)
    || !(maxE > minE) || !(maxN > minN)
    || typeof cols !== 'number' || typeof rows !== 'number'
    || !Number.isInteger(cols) || !Number.isInteger(rows)
    || cols < 2 || rows < 2 || cols > MAX_GROUND_GRID_SIDE || rows > MAX_GROUND_GRID_SIDE
    || !Array.isArray(heights) || heights.length !== cols * rows
    || heights.some((h) => h !== null && (typeof h !== 'number' || !Number.isFinite(h)))
    || !heights.some((h) => typeof h === 'number' && Number.isFinite(h))
    || (cellCovered !== undefined && (!Array.isArray(cellCovered) || cellCovered.length !== cellCount || cellCovered.some((v) => typeof v !== 'boolean') || !cellCovered.some(Boolean)))
    || (verticalCrs !== undefined && (typeof verticalCrs !== 'string' || !/^EPSG:[1-9]\d{0,8}$/.test(verticalCrs)))
    || (approximateHeights !== undefined && typeof approximateHeights !== 'boolean')
    || (sourceDatasetId !== undefined && (typeof sourceDatasetId !== 'string' || !/^[\w.:-]{1,200}$/.test(sourceDatasetId)))
    || Object.keys(g).some((k) => !['minE', 'minN', 'maxE', 'maxN', 'cols', 'rows', 'heights', 'cellCovered', 'verticalCrs', 'approximateHeights', 'sourceDatasetId'].includes(k))) {
    throw new Error('Invalid terrain ground grid');
  }
  return {
    minE, minN, maxE, maxN, cols, rows,
    heights: heights as Array<number | null>,
    ...(cellCovered !== undefined ? { cellCovered: cellCovered as boolean[] } : {}),
    ...(verticalCrs !== undefined ? { verticalCrs } : {}),
    ...(approximateHeights !== undefined ? { approximateHeights } : {}),
    ...(sourceDatasetId !== undefined ? { sourceDatasetId } : {}),
  };
}

/** Declarative fixed-provider request; never arbitrary endpoints, credentials or code. */
export function regionalContextRequest(value: unknown): RegionalContextRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid context source descriptor');
  const entry = value as Record<string, unknown>;
  if (entry.type === 'IfcLiteContextSource' && entry.version === 1 && entry.provider === 'prepared-footprints') {
    const bounds = entry.bounds;
    const massing = entry.massing;
    const validMassing = massing === undefined
      || (typeof massing === 'string' && VALID_MASSING_MODES.includes(massing as FootprintMassingMode));
    if (!Array.isArray(bounds) || bounds.length !== 4 || bounds.some(value => typeof value !== 'number')
      || typeof entry.targetCrs !== 'string' || !validMassing
      || Object.keys(entry).some(key => !['type', 'version', 'provider', 'bounds', 'targetCrs', 'massing', 'groundGrid'].includes(key))) {
      throw new Error('Invalid prepared footprint descriptor');
    }
    const extent: [number, number, number, number] = [bounds[0], bounds[1], bounds[2], bounds[3]];
    validateFootprintRequest(extent, entry.targetCrs);
    const groundGrid = entry.groundGrid !== undefined ? parseGroundGrid(entry.groundGrid) : undefined;
    return {
      provider: 'prepared-footprints',
      bounds: extent,
      targetCrs: entry.targetCrs,
      ...(massing !== undefined ? { massing: massing as FootprintMassingMode } : {}),
      ...(groundGrid !== undefined ? { groundGrid } : {}),
    };
  }
  if (entry.type === 'IfcLiteContextSource' && entry.version === 1 && entry.provider === 'copernicus-pilot') {
    const bounds = entry.bounds;
    if (!Array.isArray(bounds) || bounds.length !== 4 || bounds.some(value => typeof value !== 'number' || !Number.isFinite(value))
      || Object.keys(entry).some(key => !['type', 'version', 'provider', 'bounds'].includes(key))) throw new Error('Invalid elevation bounds');
    return { provider: 'copernicus-pilot', bounds: [bounds[0], bounds[1], bounds[2], bounds[3]] };
  }
  const areaProvider = REGIONAL_AREA_PROVIDERS.find(provider => provider === entry.provider);
  if (entry.type === 'IfcLiteContextSource' && entry.version === 1 && areaProvider) {
    const { bounds, layer } = entry;
    if ((layer !== 'terrain' && layer !== 'buildings') || !Array.isArray(bounds) || bounds.length !== 4
      || bounds.some(value => typeof value !== 'number' || !Number.isFinite(value))
      || Object.keys(entry).some(key => !['type', 'version', 'provider', 'bounds', 'layer'].includes(key))) {
      throw new Error('Invalid regional area descriptor');
    }
    const kind: Partial<Record<RegionalAreaProvider, 'buildings' | 'terrain'>> = {
      'nyc-3dep': 'terrain', 'berlin-lod2': 'buildings', 'berlin-dgm1': 'terrain', 'montreal-lod2': 'buildings', 'montreal-mnt': 'terrain',
      helsinki: 'terrain', 'england-cog': 'terrain', 'pdok-ahn': 'terrain', 'bev-als': 'terrain',
      'bev-als-trieste': 'terrain', 'bev-als-vienna': 'terrain',
      'vienna-blocks': 'buildings', 'vienna-blocks-trieste': 'buildings',
    };
    if (kind[areaProvider] && kind[areaProvider] !== layer) throw new Error('Context provider does not supply this layer');
    return { provider: areaProvider, layer, bounds: [bounds[0], bounds[1], bounds[2], bounds[3]] };
  }
  if (entry.type === 'IfcLiteContextSource' && entry.version === 1 && entry.provider === '3dbag-area') {
    if (Object.keys(entry).some(key => !['type', 'version', 'provider', 'bounds', 'requireAll'].includes(key))
      || (entry.requireAll !== undefined && entry.requireAll !== true)) {
      throw new Error('Invalid 3DBAG area descriptor');
    }
    validateThreeDBagAreaBounds(entry.bounds);
    return { provider: '3dbag-area', bounds: entry.bounds, ...(entry.requireAll ? { requireAll: true } : {}) };
  }
  if (entry.type !== 'IfcLiteContextSource' || entry.version !== 1 || entry.provider !== '3dbag'
    || typeof entry.bagId !== 'string' || !/^NL\.IMBAG\.Pand\.\d{16}$/.test(entry.bagId)
    || Object.keys(entry).some(key => !['type', 'version', 'provider', 'bagId'].includes(key))) {
    throw new Error('Context source descriptor requires version1, provider3dbag and a full BAG identifier');
  }
  return { provider: '3dbag', bagId: entry.bagId };
}
