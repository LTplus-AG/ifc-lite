/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { attributionFor } from '@ifc-lite/geodata-ch';
import { SWISSTOPO_BUILDINGS_TILESET_URL } from '@ifc-lite/tiles3d';
import { SWISSTOPO_HOSTS } from '../host-allowlist.js';
import type { ContextCatalog, ContextDatasetDescriptor } from '../catalog/types.js';

function descriptor(datasetId: string, kind: 'terrain' | 'parcel' | 'buildings' | 'vegetation', url: string): ContextDatasetDescriptor {
  return {
    providerId: 'swisstopo', datasetId, adapterId: 'swiss-v1', adapterRevision: '1',
    sourceRevision: 'live-service', release: null, layers: [kind],
    // Discovery envelope only. A service query decides whether data is actually present.
    coverage: { bounds: [[5.4, 45.3, 11.3, 48.3]], confidence: 'hint' },
    status: 'supported', health: 'unknown', requiredCapabilities: [],
    frame: { crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    attribution: [attributionFor(kind === 'terrain' ? 'swissalti3d' : kind === 'parcel' ? 'cadastre' : kind === 'vegetation' ? 'vector25' : 'swissbuildings3d')],
    policyId: kind === 'parcel' ? 'cantonal-terms-unverified' : 'swisstopo-fsdi',
    // Existing display action remains available. Other uses require their own rights admission.
    rights: { display: 'allow', analysis: 'unknown', export: 'unknown', offline: 'unknown', cache: 'unknown' },
    endpoint: { urls: [url], hosts: [...SWISSTOPO_HOSTS], credentialScope: null },
    quality: { geometry: kind === 'buildings' ? 'source-solid' : kind === 'terrain' ? 'elevation-grid' : kind === 'vegetation' ? 'terrain-draped-ribbon' : 'cadastral-polygon', placement: 'declared', acquiredOn: null },
    priority: 0, expectedWork: 1,
  };
}
/** Only existing Swiss services are admitted; no worldwide provider is implied. */
export const SWISS_CONTEXT_CATALOG: ContextCatalog = {
  schemaVersion: 1, revision: 'swiss-services-1', datasets: [
    descriptor('swissalti3d', 'terrain', 'https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d'),
    descriptor('cadastre', 'parcel', 'https://api3.geo.admin.ch/rest/services/api/MapServer/identify'),
    descriptor('swissbuildings3d', 'buildings', SWISSTOPO_BUILDINGS_TILESET_URL),
    descriptor('vector25', 'vegetation', 'https://api3.geo.admin.ch/rest/services/api/MapServer/identify'),
  ],
};
