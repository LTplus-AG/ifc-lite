/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import type { ContextDatasetDescriptor } from '../catalog/types.js';
import { AHN_CONTEXT_DATASET, DUTCH_OPEN_POLICY, RD_NAP_FRAME } from './ahn-catalog.js';

const BGT_ENDPOINT = 'https://api.pdok.nl/kadaster/bgt/ogc/v1';

function bgtDataset(collection: string, layer: 'terrain' | 'vegetation', geometry: string): ContextDatasetDescriptor {
  const datasetId = `bgt-${collection}`;
  return {
    providerId: 'pdok', datasetId, adapterId: 'bgt-context-v1', adapterRevision: '1', sourceRevision: 'ogc-v1',
    release: null, layers: [layer],
    // Admit BGT only in the verified Dutch AHN4 discovery domain. BGT publishes
    // a much larger common collection bbox; it does not qualify data in adjacent countries.
    coverage: AHN_CONTEXT_DATASET.coverage,
    status: 'supported', health: 'unknown', requiredCapabilities: ['bgt-context'],
    frame: { ...RD_NAP_FRAME, axes: null, verticalCrs: null, verticalUnitToMetres: null },
    attribution: [{ datasetId, text: 'Kadaster (LV-BGT), via PDOK', licence: 'CC0-1.0',
      termsUrl: `${BGT_ENDPOINT}?f=html`, restrictions: [], termsVerifiedOn: '2026-12-16' }],
    policyId: 'pdok-bgt-cc0', rights: DUTCH_OPEN_POLICY,
    endpoint: { urls: [`${BGT_ENDPOINT}/collections/${collection}`], hosts: ['api.pdok.nl'], credentialScope: null },
    quality: { geometry, placement: 'declared', acquiredOn: null },
    priority: 30, expectedWork: 8,
  };
}

/** Descriptors eligible for ordinary elevation and vegetation selection. */
export const DUTCH_CONTEXT_DATASETS: ContextDatasetDescriptor[] = [
  AHN_CONTEXT_DATASET,
  bgtDataset('vegetatieobject_punt', 'vegetation', '2D tree points; display symbols with unspecified heights'),
];

/** Supplemental descriptors. Surface footprints may accompany an elevation result but cannot replace it. */
export const DUTCH_BGT_SURFACE_DATASETS: ContextDatasetDescriptor[] = [
  bgtDataset('waterdeel', 'terrain', '2D water footprints; independent water level required'),
  bgtDataset('wegdeel', 'terrain', '2D road footprints; drape at grade over valid terrain for display'),
  bgtDataset('overbruggingsdeel', 'terrain', '2D bridge-part footprints; independent deck height required'),
];
