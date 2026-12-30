/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds, ContextDatasetDescriptor } from '../../catalog/types.js';
import type { CityModelSource } from '../../city-model.js';
import type { ContextSourceFrame } from '../../snapshot-types.js';
import { inTriesteHeights, toTrieste } from './heights.js';
import { VIENNA_DOWNLOADS } from './zip-transport.js';

export const VIENNA_INDEX = 'https://data.wien.gv.at/daten/geo';
/** The city's map sheets 1:1000 in EPSG:31256. */
export const VIENNA_NATIVE_BOUNDS: ContextBounds = [-11_500, 331_000, 18_500, 354_000];
/** As the city publishes its models: heights above "Wiener Null", 156.68 m above the zero of the Trieste (Adriatic) heights. */
export const VIENNA_FRAME: ContextSourceFrame = {
  crs: 'EPSG:31256', verticalCrs: 'EPSG:8881', horizontalUnitToMetres: 1,
  verticalUnitToMetres: 1, axes: ['east', 'north', 'up'],
};

/** Convert EPSG:8881 to Austrian heights above the Trieste tide gauge (EPSG:5778). */
export function viennaHeightToAdria(height: number): number {
  if (!Number.isFinite(height)) throw new RangeError('Expected a finite Wiener Null height');
  return toTrieste(height);
}

const credit = (datasetId: string): ContextDatasetDescriptor['attribution'] => [{
  datasetId, text: 'Datenquelle: Stadt Wien – data.wien.gv.at', licence: 'CC BY 4.0',
  termsUrl: 'https://digitales.wien.gv.at/ogd-nutzungsbedingungen/',
  restrictions: ['Retain source attribution, link the licence and indicate modifications.'],
  termsVerifiedOn: '2026-12-16',
}];

function dataset(
  layer: 'buildings' | 'terrain', datasetId: string, adapterId: string,
  geometry: string, folder: string, capability: string,
): ContextDatasetDescriptor {
  return {
    providerId: 'stadt-wien', datasetId, adapterId, adapterRevision: '2',
    sourceRevision: 'ma41-geobasisdaten-live', release: null, layers: [layer],
    coverage: { bounds: [[16.18, 48.11, 16.59, 48.33]], confidence: 'hint' },
    status: 'degraded', health: 'unknown', requiredCapabilities: [capability, 'vienna-download-transport'],
    frame: VIENNA_FRAME,
    attribution: credit(datasetId),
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

/** Answers browsers directly, so it needs no relay. Kept up to date by the city, but without roof shapes. */
export const VIENNA_BLOCKS_DATASET: ContextDatasetDescriptor = {
  ...VIENNA_BUILDINGS_DATASET,
  datasetId: 'wien-baukoerpermodell', adapterId: 'stadt-wien-bkm-v1', adapterRevision: '1',
  status: 'supported', requiredCapabilities: [],
  attribution: credit('wien-baukoerpermodell'),
  endpoint: { urls: [VIENNA_INDEX], hosts: ['data.wien.gv.at'], credentialScope: null },
  quality: { ...VIENNA_BUILDINGS_DATASET.quality, geometry: 'Municipal building blocks LoD1.4 with flat tops at the eaves' },
  priority: 90, expectedWork: 3,
};

/** For projects in Trieste heights, which most Austrian projects outside the city's own works use. */
export const VIENNA_BLOCKS_TRIESTE_DATASET = inTriesteHeights(VIENNA_BLOCKS_DATASET);

export const VIENNA_TERRAIN_DATASET = dataset(
  'terrain', 'wien-dgm-1m', 'stadt-wien-dgm-v1',
  'Municipal 1 m bare-earth DGM, sampled at 4 m', 'dgm_tif', 'height-grid',
);

export function viennaSource(entry: ContextDatasetDescriptor, provenance: CityModelSource['provenance']) {
  return {
    id: entry.datasetId, name: entry.datasetId, providerId: entry.providerId, datasetId: entry.datasetId,
    release: entry.release, originalFrame: entry.frame, rights: entry.rights, attribution: entry.attribution,
    provenance: { ...provenance, sourceRevision: entry.sourceRevision, adapterRevision: entry.adapterRevision, policyId: entry.policyId },
  } satisfies CityModelSource;
}
