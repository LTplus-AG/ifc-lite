/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import catalog from './ahn-catalog.json' with { type: 'json' };
import type { ContextBounds, ContextDatasetDescriptor } from '../catalog/types.js';
import type { ContextSourceFrame } from '../snapshot-types.js';
import type { AhnTile, DutchContextBounds } from './ahn.js';

export const AHN_RELAY_PATH = '/api/context/dutch-ahn';
export const AHN_RANGE_LIMIT = 2 * 1024 * 1024;
export const AHN_TERMS = 'https://www.nationaalgeoregister.nl/geonetwork/opensearch/api/records/41daef8b-155e-4608-b49c-c87ea45d931c';
export const AHN_ATTRIBUTION = 'Actueel Hoogtebestand Nederland (AHN4), via Rijkswaterstaat / PDOK';
export const DUTCH_OPEN_POLICY = { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' } as const;
export const RD_NAP_FRAME: ContextSourceFrame = {
  crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'],
};

const AHN_ATOM_DIR = 'https://service.pdok.nl/rws/actueel-hoogtebestand-nederland/atom/downloads/dtm_05m';

export type AhnCatalogTile = Pick<AhnTile, 'url' | 'bounds' | 'byteLength'> & { key: string; geographic: ContextBounds };
const tiles: AhnCatalogTile[] = catalog.tiles.map(row => {
  const [key, west, south, byteLength, lonMin, latMin, lonMax, latMax] = row;
  return { key: String(key), url: `${AHN_ATOM_DIR}/${key}.tif`, bounds: [Number(west), Number(south), Number(west) + 5000, Number(south) + 6250],
    byteLength: Number(byteLength), geographic: [Number(lonMin), Number(latMin), Number(lonMax), Number(latMax)] };
});
const tileByKey = new Map(tiles.map(tile => [tile.key, tile]));
const tileByLocation = new Map(tiles.map(tile => [`${tile.bounds[0]},${tile.bounds[1]}`, tile]));

export function findAhnTile(key: string): AhnCatalogTile | undefined {
  return tileByKey.get(key);
}

/** All positively overlapping map sheets, including explicit holes in the source index. */
export function planDutchTileWindows(bounds: DutchContextBounds): { tile?: AhnCatalogTile; bounds: DutchContextBounds }[] {
  const [west, south, east, north] = bounds;
  const windows: { tile?: AhnCatalogTile; bounds: DutchContextBounds }[] = [];
  for (let y = Math.floor(south / 6250) * 6250; y < north; y += 6250) {
    for (let x = Math.floor(west / 5000) * 5000; x < east; x += 5000) {
      windows.push({ tile: tileByLocation.get(`${x},${y}`),
        bounds: [Math.max(west, x), Math.max(south, y), Math.min(east, x + 5000), Math.min(north, y + 6250)] });
    }
  }
  return windows;
}

// The planner admits at most 16 rectangles per dataset. Aggregate the 1,373
// verified sheet bounds into northing bands for discovery, then intersect the
// complete native catalogue during loading to distinguish offshore/index gaps.
const bands = new Map<number, ContextBounds>();
for (const tile of tiles) {
  const band = Math.floor(tile.bounds[1] / 25000);
  const [west, south, east, north] = tile.geographic;
  const extent = bands.get(band);
  bands.set(band, extent ? [Math.min(extent[0], west), Math.min(extent[1], south),
    Math.max(extent[2], east), Math.max(extent[3], north)] : [...tile.geographic]);
}
const catalogCoverage: ContextDatasetDescriptor['coverage'] = { bounds: [...bands.values()], confidence: 'hint' };

export const AHN_CONTEXT_DATASET: ContextDatasetDescriptor = {
  providerId: 'pdok', datasetId: 'ahn4-dtm-05m', adapterId: 'ahn4-dtm-05m-v1', adapterRevision: '1',
  sourceRevision: catalog.revision, release: 'AHN4', layers: ['terrain'],
  coverage: catalogCoverage, status: 'supported', health: 'unknown', requiredCapabilities: ['dutch-ahn-relay'],
  frame: RD_NAP_FRAME,
  attribution: [{ datasetId: 'ahn4-dtm-05m', text: AHN_ATTRIBUTION, licence: 'CC0-1.0', termsUrl: AHN_TERMS,
    restrictions: [], termsVerifiedOn: '2026-12-16' }],
  policyId: 'pdok-ahn4-cc0', rights: DUTCH_OPEN_POLICY,
  endpoint: { urls: [AHN_ATOM_DIR], hosts: ['service.pdok.nl'], credentialScope: null },
  quality: { geometry: '0.5 m bare-earth DTM grid with explicit omitted cells', placement: 'declared', acquiredOn: null },
  priority: 30, expectedWork: 4,
};
