/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { readPinnedElevationWindow } from './elevation-read.js';
import type { ElevationCogSource, ElevationWindowOptions, ElevationWindowResult } from './elevation-types.js';

export type DutchContextBounds = readonly [west: number, south: number, east: number, north: number];
export type AhnTile = Pick<ElevationCogSource, 'id' | 'url' | 'etag' | 'byteLength' | 'revision' | 'bounds'>;
export type AhnTerrainOptions = Pick<ElevationWindowOptions, 'budget' | 'signal' | 'timeoutMs' | 'fetch'> & {
  bounds: DutchContextBounds;
  /** A pinned 0.5 m AHN4 DTM tile from the PDOK download catalog. */
  tile?: AhnTile;
};

export const AMSTERDAM_AHN_TILE: Readonly<AhnTile> = Object.freeze({
  id: 'ahn4:dtm_05m:M_25GN1',
  url: 'https://service.pdok.nl/rws/actueel-hoogtebestand-nederland/atom/downloads/dtm_05m/M_25GN1.tif',
  etag: '0x8DB16E24BC94A15',
  byteLength: 346218632,
  revision: 'AHN4; Last-Modified 2023-02-25T03:42:19Z; ETag 0x8DB16E24BC94A15',
  bounds: [120000, 481250, 125000, 487500] as const,
});

/** Full-resolution AHN DTM in RD New and metres NAP. Missing source cells retain their mask. */
export function readAhnTerrain(options: AhnTerrainOptions): Promise<ElevationWindowResult> {
  const tile = options.tile ?? AMSTERDAM_AHN_TILE;
  if (!/^https:\/\/service\.pdok\.nl\/rws\/actueel-hoogtebestand-nederland\/atom\/downloads\/dtm_05m\/[A-Za-z0-9_]+\.tif$/.test(tile.url)
    || !Number.isSafeInteger(tile.byteLength) || tile.byteLength < 1 || !tile.etag || !tile.revision || !tile.id) {
    return Promise.resolve({ kind: 'gap', code: 'invalid-request', message: 'Expected a pinned PDOK AHN DTM tile', transport: { requests: 0, bytes: 0 } });
  }
  return readPinnedElevationWindow({
    ...tile,
    kind: 'DTM',
    frame: { crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    attribution: 'Actueel Hoogtebestand Nederland (AHN4), via Rijkswaterstaat / PDOK',
    modifiedAttribution: null, liabilityNotice: null, noticeClauses: [],
    termsUrl: 'https://www.nationaalgeoregister.nl/geonetwork/opensearch/api/records/41daef8b-155e-4608-b49c-c87ea45d931c',
    rightsConditions: [],
    accuracyMetres: null, acquisition: null, overviewResampling: 'unknown',
    uncertainty: ['AHN DTM source raster values; per-cell measurement provenance and accuracy are unknown.',
      'NoData does not identify a cause or establish a water level, building base, or bridge deck.'],
  }, { ...options, imageIndex: 0, haloPixels: 0, budget: { maxSamples: 262144, maxBytes: 8 * 1024 * 1024, ...options.budget } });
}
