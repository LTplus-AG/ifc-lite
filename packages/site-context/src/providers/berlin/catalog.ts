/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds, ContextDatasetDescriptor } from '../../catalog/types.js';
import type { CityModelSource } from '../../city-model.js';

export const LOD2_ROOT = 'https://gdi.berlin.de/data/a_lod2/atom/';
export const LOD2_FEED = LOD2_ROOT + '0.atom';
export const DGM_ROOT = 'https://gdi.berlin.de/data/dgm1/atom/';
export const DGM_WCS = 'https://gdi.berlin.de/services/wms/el_dgm';
export const BERLIN_COMPOUND = 'urn:adv:crs:ETRS89_UTM33*DE_DHHN2016_NH';
export const BERLIN_NATIVE_BOUNDS: ContextBounds = [368000, 5798000, 418000, 5838000];

function dataset(datasetId: string, layer: 'buildings' | 'terrain', urls: string[], bounds: ContextBounds, geometry: string): ContextDatasetDescriptor {
  return {
    providerId: 'berlin', datasetId, adapterId: datasetId, adapterRevision: '1', sourceRevision: 'live', release: null,
    layers: [layer], coverage: { bounds: [bounds], confidence: 'hint' },
    status: 'supported', health: 'unknown', requiredCapabilities: [layer === 'terrain' ? 'height-grid' : 'citygml-1.0'],
    frame: { crs: 'EPSG:25833', verticalCrs: 'EPSG:7837', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    attribution: [{
      datasetId, text: 'Land Berlin, Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen',
      licence: 'Datenlizenz Deutschland – Zero – Version 2.0', termsUrl: 'https://www.govdata.de/dl-de/zero-2-0',
      restrictions: [], termsVerifiedOn: '2026-12-16',
    }],
    policyId: 'dl-zero-de/2.0',
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    endpoint: { urls, hosts: ['gdi.berlin.de'], credentialScope: null },
    quality: { geometry, placement: 'declared', acquiredOn: null },
    priority: 100, expectedWork: layer === 'terrain' ? 1 : 4,
  };
}

export const BERLIN_LOD2_DATASET = dataset('berlin-lod2', 'buildings', [LOD2_FEED],
  [13.079, 52.3284, 13.7701, 52.6877], 'Official LoD2 with generalized roofs');
export const BERLIN_DGM1_DATASET = dataset('berlin-dgm1', 'terrain', [DGM_WCS, DGM_ROOT + '0.atom'],
  [13.04758, 52.31643, 13.79676, 52.68572], 'Official bare-earth DGM1 samples');

export function berlinSource(dataset: ContextDatasetDescriptor, format: CityModelSource['format'], provenance: CityModelSource['provenance']): CityModelSource {
  return {
    id: dataset.datasetId, name: dataset.datasetId, format, providerId: dataset.providerId, datasetId: dataset.datasetId,
    release: dataset.release, originalFrame: dataset.frame, rights: dataset.rights, attribution: dataset.attribution,
    provenance: { ...provenance, sourceRevision: dataset.sourceRevision, adapterRevision: dataset.adapterRevision, policyId: dataset.policyId },
  };
}
