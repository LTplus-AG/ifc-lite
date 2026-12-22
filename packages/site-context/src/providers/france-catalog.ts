/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds, ContextDatasetDescriptor } from '../catalog/types.js';

export const FRANCE_WFS = 'https://data.geopf.fr/wfs/ows';
export const FRANCE_WMS = 'https://data.geopf.fr/wms-r/wms';
export const FRANCE_FRAME = { crs: 'EPSG:2154', verticalCrs: 'EPSG:5720' } as const;

// EPSG:5720 area of use, mainland France onshore. The box also holds Luxembourg and
// Turin, so it is a hint; the source query and nodata decide at any one place.
export const FRANCE_MAINLAND: Readonly<ContextBounds> = [-4.87, 42.33, 8.23, 51.14];

function descriptor(layer: 'buildings' | 'terrain', datasetId: string, title: string, url: string): ContextDatasetDescriptor {
  return {
    providerId: 'ign', adapterId: 'ign-france-v1', adapterRevision: '2',
    datasetId, sourceRevision: 'live-geoplateforme', release: null, layers: [layer],
    coverage: { bounds: [[...FRANCE_MAINLAND]], confidence: 'hint' },
    status: 'supported', health: 'unknown', requiredCapabilities: [],
    frame: { ...FRANCE_FRAME, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    attribution: [{
      datasetId, text: `IGN – ${title}`, licence: 'Licence Ouverte / Open Licence 2.0',
      termsUrl: 'https://www.data.gouv.fr/pages/legal/licences/etalab-2-0',
      restrictions: ['Credit IGN and the dataset. Include the date of its latest update when available.'],
      termsVerifiedOn: '2026-12-16',
    }],
    policyId: 'etalab-open-licence-2.0',
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    endpoint: { urls: [url], hosts: ['data.geopf.fr'], credentialScope: null },
    quality: { geometry: layer === 'buildings' ? 'Building footprints with gutter heights' : 'Bare-earth elevation grid',
      placement: 'declared', acquiredOn: null },
    priority: 0, expectedWork: layer === 'buildings' ? 12 : 1,
  };
}

export const FRANCE_CONTEXT_DATASETS = [
  descriptor('buildings', 'bd-topo-buildings', 'BD TOPO® – Bâtiment', FRANCE_WFS),
  // The map service returns no date. IGN's record IGNF_RGE-ALTI ends the data on this day and says updates stopped in 2024.
  descriptor('terrain', 'rge-alti', 'RGE ALTI® (updated 2024-11-26)', FRANCE_WMS),
] as const;
