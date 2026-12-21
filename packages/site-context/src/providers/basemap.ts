/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextCatalog } from '../catalog/types.js';

const TERMS = 'https://basemap.de/data/produkte/3d/lizenzen/lizenz_basemapde_3D-Beta.pdf';
/** Published service-only terms do not admit the viewer's persistent snapshot path. */
export const BASEMAP_CONTEXT_CATALOG: ContextCatalog = {
  schemaVersion: 1, revision: 'basemap-service-terms-2026-12-09', datasets: [{
    providerId: 'bkg', datasetId: 'basemap-lod2-4326-dgm5', adapterId: 'basemap-service-v1', adapterRevision: '1',
    sourceRevision: 'live-service', release: null, layers: ['buildings'],
    coverage: { bounds: [[5.8, 47.2, 15.1, 55.1]], confidence: 'hint' },
    status: 'experimental', health: 'unknown', requiredCapabilities: ['service-only-runtime'],
    frame: { crs: 'EPSG:4326', verticalCrs: null, horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: null },
    attribution: [{ datasetId: 'basemap-lod2-4326-dgm5', text: '© GeoBasis-DE/BKG 2026', licence: 'basemap.de 3D-Beta service terms', termsUrl: TERMS,
      restrictions: ['Testing/service integration only.', 'Storage only during runtime; extraction and reuse outside the service prohibited.', 'Show the source credit and identify modifications.'], termsVerifiedOn: '2026-12-09' }],
    policyId: 'basemap-service-only-beta', rights: { display: 'allow', analysis: 'unknown', export: 'deny', offline: 'deny', cache: 'deny' },
    endpoint: { urls: ['https://sgx.geodatenzentrum.de/gdz_basemapde_3d_gebaeude/lod2_4326_dgm5.json'], hosts: ['sgx.geodatenzentrum.de'], credentialScope: null },
    quality: { geometry: 'LoD2 source surfaces', placement: 'unknown', acquiredOn: null }, priority: 0, expectedWork: 1,
  }],
};

/** Refuse before network access: canonical file loading currently stores source bytes and recents. */
export async function prepareBasemapContext(): Promise<never> {
  throw new Error(`basemap.de snapshot preparation is refused: published service terms prohibit persistent storage, extraction and reuse outside the service (${TERMS}). The emitted tile height datum is also unverified.`);
}
