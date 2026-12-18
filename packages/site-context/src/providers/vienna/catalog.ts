/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextDatasetDescriptor } from '../../catalog/types.js';
import type { ContextSourceFrame } from '../../snapshot-types.js';

export const VIENNA_INDEX = 'https://data.wien.gv.at/daten/geo';
export const VIENNA_DOWNLOADS = 'https://www.wien.gv.at/ma41datenviewer/downloads/geodaten/';
export const VIENNA_FRAME: ContextSourceFrame = {
  crs: 'EPSG:31256', verticalCrs: 'EPSG:8881', horizontalUnitToMetres: 1,
  verticalUnitToMetres: 1, axes: ['east', 'north', 'up'],
};

/** Convert EPSG:8881 to Austrian heights above the Trieste tide gauge (EPSG:5778). */
export function viennaHeightToAdria(height: number): number {
  if (!Number.isFinite(height)) throw new RangeError('Expected a finite Wiener Null height');
  return height + 156.68;
}

function dataset(
  layer: 'buildings' | 'terrain', datasetId: string, adapterId: string,
  geometry: string, folder: string, capability: string,
): ContextDatasetDescriptor {
  return {
    providerId: 'stadt-wien', datasetId, adapterId, adapterRevision: '1',
    sourceRevision: 'ma41-geobasisdaten-live', release: null, layers: [layer],
    coverage: { bounds: [[16.18, 48.11, 16.59, 48.33]], confidence: 'hint' },
    status: 'degraded', health: 'unknown', requiredCapabilities: [capability, 'vienna-download-transport'],
    frame: VIENNA_FRAME,
    attribution: [{
      datasetId, text: 'Datenquelle: Stadt Wien – data.wien.gv.at', licence: 'CC BY 4.0',
      termsUrl: 'https://digitales.wien.gv.at/ogd-nutzungsbedingungen/',
      restrictions: ['Retain source attribution, link the licence and indicate modifications.'],
      termsVerifiedOn: '2026-12-16',
    }],
    policyId: 'cc-by-4.0',
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    endpoint: { urls: [VIENNA_INDEX, VIENNA_DOWNLOADS + folder + '/'], hosts: ['data.wien.gv.at', 'www.wien.gv.at'], credentialScope: null },
    quality: { geometry, placement: 'declared', acquiredOn: null },
    priority: 100, expectedWork: layer === 'terrain' ? 4 : 16,
  };
}

export const VIENNA_BUILDINGS_DATASET = dataset(
  'buildings', 'wien-generalisierte-dachmodelle', 'stadt-wien-lod21-v1',
  'Municipal generalized roofs LoD2.1 (CityGML 1.0)', 'lod2_gml', 'citygml-1.0',
);

export const VIENNA_TERRAIN_DATASET = dataset(
  'terrain', 'wien-dgm-1m', 'stadt-wien-dgm-v1',
  'Municipal 1 m bare-earth DGM, sampled at 4 m', 'dgm_tif', 'height-grid',
);
