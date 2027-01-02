/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds, ContextDatasetDescriptor } from '../catalog/types.js';
import { BGT_CREDIT } from './bgt.js';

/** RD New (EPSG:28992) metres. */
export type DutchContextBounds = readonly [west: number, south: number, east: number, north: number];

const BGT_ENDPOINT = 'https://api.pdok.nl/kadaster/bgt/ogc/v1';

// The Dutch national map sheets, joined into 25 km northing bands. BGT publishes one
// common collection box that also covers parts of Belgium and Germany. The band at 51.13
// leaves out Antwerp; its third part is the border strip near Putte.
export const DUTCH_BANDS: ContextBounds[] = [
  [5.59, 50.74, 6.10, 50.92], [5.67, 50.91, 6.18, 51.14],
  [3.30, 51.18, 4.25, 51.37], [5.10, 51.13, 6.25, 51.37], [4.25, 51.30, 4.50, 51.37],
  [3.30, 51.34, 6.26, 51.59], [3.43, 51.57, 6.19, 51.82], [3.79, 51.80, 6.85, 52.04],
  [4.14, 52.03, 7.08, 52.27], [4.43, 52.25, 7.08, 52.49], [4.50, 52.47, 7.09, 52.72],
  [4.57, 52.70, 7.18, 52.94], [4.64, 52.92, 7.26, 53.17], [4.78, 53.14, 7.27, 53.39],
  [5.16, 53.37, 6.97, 53.56],
];

/** BGT tree points. Its road, water and bridge outlines are planimetry and stand in for no terrain. */
export const DUTCH_TREES_DATASET: ContextDatasetDescriptor = {
  providerId: 'pdok', datasetId: 'bgt-vegetatieobject_punt', adapterId: 'bgt-context-v1', adapterRevision: '1', sourceRevision: 'ogc-v1',
  release: null, layers: ['vegetation'],
  coverage: { bounds: DUTCH_BANDS, confidence: 'hint' },
  status: 'supported', health: 'unknown', requiredCapabilities: ['bgt-context'],
  frame: { crs: 'EPSG:28992', verticalCrs: null, horizontalUnitToMetres: 1, verticalUnitToMetres: null, axes: null },
  attribution: [{ ...BGT_CREDIT, datasetId: 'bgt-vegetatieobject_punt' }],
  policyId: 'pdok-bgt-cc0', rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [`${BGT_ENDPOINT}/collections/vegetatieobject_punt`], hosts: ['api.pdok.nl'], credentialScope: null },
  quality: { geometry: '2D tree points; display symbols with unspecified heights', placement: 'declared', acquiredOn: null },
  priority: 30, expectedWork: 8,
};
