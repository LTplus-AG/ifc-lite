/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextCatalog, ContextDatasetDescriptor } from '../../catalog/types.js';

export const HELSINKI_WCS = 'https://kartta.hel.fi/ws/geoserver/avoindata/wcs';
export const HELSINKI_COVERAGE = 'avoindata:Korkeusmalli_2021_1m';
export const HELSINKI_NATIVE_BOUNDS = [25487000, 6655000, 25516000, 6690000] as const;

export const HELSINKI_TERRAIN: ContextDatasetDescriptor = {
  providerId: 'helsinki', adapterId: 'helsinki-v1', adapterRevision: '1',
  datasetId: 'elevation-model', sourceRevision: 'Korkeusmalli_2021_1m', release: null, layers: ['terrain'],
  coverage: { bounds: [[24.7647329458, 60.0080107795, 25.289558716, 60.3224598823]], confidence: 'hint' },
  status: 'supported', health: 'unknown', requiredCapabilities: [],
  frame: { crs: 'EPSG:3879', verticalCrs: 'EPSG:3900', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  attribution: [{
    datasetId: 'elevation-model', text: 'City of Helsinki — Elevation model 2021 (modified)',
    licence: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
    restrictions: ['Credit the City of Helsinki, link the licence and indicate modifications.'],
    termsVerifiedOn: '2026-12-16',
  }],
  policyId: 'helsinki-cc-by-4.0',
  rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [HELSINKI_WCS], hosts: ['kartta.hel.fi'], credentialScope: null },
  quality: { placement: 'declared', geometry: '1 m bare-earth elevation grid', acquiredOn: null },
  priority: 0, expectedWork: 1,
};

export const HELSINKI_CONTEXT_CATALOG: ContextCatalog = {
  schemaVersion: 1, revision: 'helsinki-services-2', datasets: [HELSINKI_TERRAIN],
};
