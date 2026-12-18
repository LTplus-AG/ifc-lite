/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextCatalog, ContextDatasetDescriptor } from '../../catalog/types.js';

export const HELSINKI_WCS = 'https://kartta.hel.fi/ws/geoserver/avoindata/wcs';
export const HELSINKI_BUILDINGS_URL = 'https://kartta.hel.fi/3d/datasource-data/16fc3fd5-df6d-4f48-bfd5-9aeee430a02f/tileset.json';
export const HELSINKI_COVERAGE = 'avoindata:Korkeusmalli_2021_1m';
export const HELSINKI_NATIVE_BOUNDS = [25487000, 6655000, 25516000, 6690000] as const;

function descriptor(kind: 'terrain' | 'buildings'): ContextDatasetDescriptor {
  const terrain = kind === 'terrain';
  const datasetId = terrain ? 'elevation-model' : 'lod2-buildings';
  return {
    providerId: 'helsinki', adapterId: 'helsinki-v1', adapterRevision: '1',
    datasetId, sourceRevision: terrain ? 'Korkeusmalli_2021_1m' : 'live-tileset',
    release: null, layers: [kind],
    coverage: { bounds: [terrain ? [24.7647329458, 60.0080107795, 25.289558716, 60.3224598823] : [24.8294267505, 60.0909854883, 25.2470181644, 60.2959123153]], confidence: 'hint' },
    status: 'supported',
    health: 'unknown',
    requiredCapabilities: terrain ? [] : ['helsinki-lod2-tiles'],
    frame: { crs: 'EPSG:3879', verticalCrs: 'EPSG:3900', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    attribution: [{
      datasetId, text: terrain ? 'City of Helsinki — Elevation model 2021' : 'City of Helsinki — 3D city information model',
      licence: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
      restrictions: ['Credit the City of Helsinki, link the licence and indicate modifications.'],
      termsVerifiedOn: '2026-12-16',
    }],
    policyId: 'helsinki-cc-by-4.0',
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    endpoint: { urls: [terrain ? HELSINKI_WCS : HELSINKI_BUILDINGS_URL], hosts: ['kartta.hel.fi'], credentialScope: null },
    quality: { placement: 'declared', geometry: terrain ? '1 m bare-earth elevation grid' : 'Building solids', acquiredOn: null },
    priority: 0, expectedWork: 1,
  };
}

export const HELSINKI_TERRAIN = descriptor('terrain');
export const HELSINKI_BUILDINGS = descriptor('buildings');

export const HELSINKI_CONTEXT_CATALOG: ContextCatalog = {
  schemaVersion: 1, revision: 'helsinki-services-1', datasets: [HELSINKI_TERRAIN, HELSINKI_BUILDINGS],
};
