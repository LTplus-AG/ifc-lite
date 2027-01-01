/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import proj4 from 'proj4';
import { nycCovers } from './nyc-coverage';
import type { RequestBox } from './request-boxes';

export const USGS_IMAGE_SERVER = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer';
export const NYC_TERRAIN: (typeof WORLDWIDE_CONTEXT_CATALOG)['datasets'][number] = {
  providerId: 'usgs', datasetId: 'nyc-3dep', adapterId: 'nyc-3dep', adapterRevision: '1',
  sourceRevision: '3DEPElevation', release: null, layers: ['terrain'],
  coverage: { bounds: [[-74.26, 40.47, -73.7, 40.92]], confidence: 'hint' },
  status: 'supported', health: 'unknown', requiredCapabilities: ['height-grid'],
  frame: { crs: 'EPSG:32618', verticalCrs: 'EPSG:5703', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  attribution: [{
    datasetId: 'nyc-3dep', text: 'USGS 3DEP bare earth. Data available from U.S. Geological Survey, National Geospatial Program.',
    licence: 'Public domain', termsVerifiedOn: '2026-12-30', restrictions: [],
    termsUrl: 'https://www.usgs.gov/faqs/are-there-any-costs-or-restrictions-usage-data-downloaded-national-map',
  }],
  policyId: 'usgs-national-map', rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [USGS_IMAGE_SERVER], hosts: ['elevation.nationalmap.gov'], credentialScope: null },
  quality: { geometry: 'Bare-earth DEM resampled by USGS in NAVD88 metres', placement: 'declared', acquiredOn: null },
  priority: 15, expectedWork: 2,
};

/** Keep the outer sample centres on or beyond the requested bounds. USGS takes pixel edges. */
export function nycTerrainWindow(bounds: RequestBox) {
  const [west, south, east, north] = bounds;
  const side = Math.max(east - west, north - south);
  if (!bounds.every(Number.isSafeInteger) || Math.min(east - west, north - south) < 300 || side > 1200
    || west < 550_000 || east > 620_000 || south < 4_470_000 || north > 4_550_000) return null;
  const step = Math.max(2, Math.ceil(side / 240));
  const width = Math.ceil((east - west) / step) + 1;
  const height = Math.ceil((north - south) / step) + 1;
  const x = west - step / 2, y = north + step / 2;
  const edges: RequestBox = [x, y - height * step, x + width * step, y];

  // Check the actual exported rectangle, including padding, even for a file-supplied descriptor.
  const inverse = proj4('+proj=utm +zone=18 +datum=WGS84 +units=m +no_defs', 'EPSG:4326');
  const corners = [edges[0], edges[2]].flatMap(e => [edges[1], edges[3]].map(n => inverse.forward([e, n])));
  const lon = corners.map(p => p[0]), lat = corners.map(p => p[1]);
  const low = (values: number[]) => Math.floor(Math.min(...values) * 10000) / 10000;
  const high = (values: number[]) => Math.ceil(Math.max(...values) * 10000) / 10000;
  if (!nycCovers([low(lon), low(lat), high(lon), high(lat)])) return null;
  const [centreLon, centreLat] = inverse.forward([(west + east) / 2, (south + north) / 2]);
  return { width, height, step, edges, lon: centreLon, lat: centreLat };
}
