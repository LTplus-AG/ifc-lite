/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextDatasetDescriptor } from '../catalog/types.js';

const ENGLAND_TERRAIN_ADAPTER_ID = 'ea-dtm-wcs';
const ENGLAND_TERRAIN_ENDPOINT = 'https://environment.data.gov.uk/spatialdata/lidar-composite-digital-terrain-model-dtm-1m/wcs';

export const englandTerrainDataset: ContextDatasetDescriptor = {
  providerId: 'environment-agency',
  datasetId: 'ea-lidar-composite-dtm-1m',
  adapterId: ENGLAND_TERRAIN_ADAPTER_ID,
  adapterRevision: '1',
  sourceRevision: 'ea-lidar-composite-2022-wcs',
  release: null, // The live catalogue identifies the 2022 composite, but the WCS is mutable.
  layers: ['terrain'],
  coverage: {
    // WCS GetCapabilities WGS84BoundingBox. Actual coverage is qualified by the raster mask.
    bounds: [[-7.104775741839742, 49.85060473351981, 2.0842821419111135, 55.87708724246775]],
    confidence: 'hint',
  },
  status: 'experimental',
  health: 'unknown',
  requiredCapabilities: [ENGLAND_TERRAIN_ADAPTER_ID],
  frame: { crs: 'EPSG:27700', verticalCrs: 'EPSG:5701', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  attribution: [{
    datasetId: 'ea-lidar-composite-dtm-1m',
    text: '© Environment Agency copyright and/or database right 2022. All rights reserved.',
    licence: 'Open Government Licence v3.0',
    termsUrl: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
    restrictions: ['Credit the Environment Agency and the Open Government Licence when distributing derived outputs.'],
    termsVerifiedOn: '2026-12-16',
  }],
  policyId: 'uk-ogl-3',
  rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [ENGLAND_TERRAIN_ENDPOINT], hosts: ['environment.data.gov.uk'], credentialScope: null },
  quality: { geometry: '1 m bare-earth composite DTM in Ordnance Datum Newlyn, surveys from 2000 to 2022', placement: 'declared', acquiredOn: null },
  priority: 15,
  expectedWork: 2,
};
