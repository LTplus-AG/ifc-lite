/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unified declarative worldwide context catalog (W02 / W11 / W14).
 * Combines regional high-detail providers (Swiss swisstopo, Dutch 3DBAG,
 * Japan PLATEAU) with global baseline Copernicus elevation and bounded
 * prepared footprint previews. Selection stays purely declarative in `planContext`.
 */

import type { ContextCatalog, ContextDatasetDescriptor } from '../catalog/types.js';
import { AUSTRIA_TERRAIN_DATASETS } from './austria-bev.js';
import { BERLIN_DGM1_DATASET, BERLIN_LOD2_DATASET } from './berlin/catalog.js';
import { MONTREAL_LOD2_DATASET, MONTREAL_MNT_DATASET } from './montreal/catalog.js';
import { PRAGUE_DTM_DATASET, PRAGUE_LOD2_DATASET } from './prague/catalog.js';
import { DUTCH_TERRAIN_DATASET } from './dutch-ahn.js';
import { DUTCH_BAG_FOOTPRINTS_DATASET } from './dutch-bag-footprints.js';
import { DUTCH_TREES_DATASET } from './dutch-catalog.js';
import { englandCogTerrainDataset } from './england-cog.js';
import { VIENNA_TREES_DATASET } from './vienna/trees.js';
import {
  VIENNA_BLOCKS_DATASET, VIENNA_BLOCKS_TRIESTE_DATASET, VIENNA_BUILDINGS_DATASET, VIENNA_TERRAIN_DATASET,
} from './vienna/catalog.js';
import { HELSINKI_CONTEXT_CATALOG } from './helsinki/catalog.js';
import { FRANCE_CONTEXT_DATASETS } from './france-catalog.js';
import { MAPTERHORN_CREDIT } from './mapterhorn.js';
import { PLATEAU_CONTEXT_CATALOG } from './plateau.js';
import { SWISS_CONTEXT_CATALOG } from './swiss-catalog.js';
import { THREE_D_BAG_CONTEXT_CATALOG } from './three-d-bag.js';

export const GLOBAL_ELEVATION_ADAPTER_ID = 'copernicus-elevation-v1';
export const FOOTPRINT_PREVIEW_ADAPTER_ID = 'footprint-preview-v1';

const COPERNICUS_GLOBAL_DESCRIPTOR: ContextDatasetDescriptor = {
  providerId: 'copernicus',
  datasetId: 'copernicus-dsm-30m',
  adapterId: GLOBAL_ELEVATION_ADAPTER_ID,
  adapterRevision: '1',
  sourceRevision: 'copernicus-s3-metadata-v1',
  release: '2024',
  layers: ['terrain'],
  // Non-polar land domain; oceans and missing tiles are reported explicitly as gaps.
  coverage: { bounds: [[-180, -80, 180, 84]], confidence: 'hint' },
  status: 'supported',
  health: 'unknown',
  requiredCapabilities: ['elevation-relay'],
  frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
  attribution: [{
    datasetId: 'copernicus-dsm-30m',
    text: '© DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018 provided under COPERNICUS by the European Union and ESA',
    licence: 'Copernicus DEM licence',
    termsUrl: 'https://spacedata.copernicus.eu/documents/20123/121286/CSCDA_ESA_Mission-specific+Annex.pdf',
    restrictions: ['DSM includes canopy and structures; EGM2008 heights unchanged; not survey truth.'],
    termsVerifiedOn: '2026-12-09',
  }, MAPTERHORN_CREDIT],
  policyId: 'copernicus-dem-licence',
  rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: ['https://copernicus-dem-30m.s3.amazonaws.com/'], hosts: ['copernicus-dem-30m.s3.amazonaws.com'], credentialScope: null },
  quality: { geometry: '30m DSM height grid (EGM2008)', placement: 'declared', acquiredOn: '2024-01-01' },
  priority: -10,
  expectedWork: 2,
};

const FOOTPRINT_BASELINE_DESCRIPTOR: ContextDatasetDescriptor = {
  providerId: 'overture',
  datasetId: 'overture-footprints-preview',
  adapterId: FOOTPRINT_PREVIEW_ADAPTER_ID,
  adapterRevision: '1',
  sourceRevision: 'prepared-local-extract',
  release: null,
  layers: ['buildings'],
  coverage: { bounds: [[-180, -80, 180, 84]], confidence: 'unknown' },
  status: 'experimental',
  health: 'unknown',
  requiredCapabilities: ['footprint-service'],
  frame: { crs: 'EPSG:4326', verticalCrs: null, horizontalUnitToMetres: null, verticalUnitToMetres: null, axes: ['east', 'north', 'up'] },
  attribution: [{
    datasetId: 'overture-footprints-preview',
    text: '© OpenStreetMap contributors, Overture Maps Foundation',
    licence: 'ODbL-1.0',
    termsUrl: 'https://docs.overturemaps.org/attribution/',
    restrictions: ['Visualization plane or opt-in estimated massing; offline/export requires explicit rights approval.'],
    termsVerifiedOn: '2026-12-19',
  }],
  policyId: 'overture-review-required',
  rights: { display: 'allow', analysis: 'unknown', export: 'unknown', offline: 'unknown', cache: 'unknown' },
  // Configured at runtime by the caller's footprint service or prepared local extract; never hardcoded to localhost.
  endpoint: { urls: [], hosts: [], credentialScope: null },
  quality: { geometry: 'Building footprints + nullable height attributes', placement: 'unknown', acquiredOn: null },
  priority: -20,
  expectedWork: 3,
};

export const WORLDWIDE_CONTEXT_CATALOG: ContextCatalog = {
  schemaVersion: 1,
  revision: 'worldwide-context-2026-12-29.1',
  datasets: [
    ...SWISS_CONTEXT_CATALOG.datasets.map((d) => ({ ...d, priority: 20 })),
    ...THREE_D_BAG_CONTEXT_CATALOG.datasets.map((d) => ({ ...d, priority: 15 })),
    ...FRANCE_CONTEXT_DATASETS,
    DUTCH_TERRAIN_DATASET,
    DUTCH_TREES_DATASET,
    DUTCH_BAG_FOOTPRINTS_DATASET,
    BERLIN_LOD2_DATASET, BERLIN_DGM1_DATASET,
    MONTREAL_LOD2_DATASET, MONTREAL_MNT_DATASET,
    PRAGUE_LOD2_DATASET, PRAGUE_DTM_DATASET,
    ...HELSINKI_CONTEXT_CATALOG.datasets,
    ...AUSTRIA_TERRAIN_DATASETS,
    VIENNA_BUILDINGS_DATASET, VIENNA_BLOCKS_DATASET, VIENNA_BLOCKS_TRIESTE_DATASET, VIENNA_TERRAIN_DATASET, VIENNA_TREES_DATASET,
    englandCogTerrainDataset,
    ...PLATEAU_CONTEXT_CATALOG.datasets,
    COPERNICUS_GLOBAL_DESCRIPTOR,
    FOOTPRINT_BASELINE_DESCRIPTOR,
  ],
};
