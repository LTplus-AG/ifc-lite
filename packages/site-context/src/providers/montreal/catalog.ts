/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds, ContextDatasetDescriptor } from '../../catalog/types.js';
import type { CityModelSource } from '../../city-model.js';

export const MONTREAL_CRS = 'EPSG:2950';
export const MONTREAL_VERTICAL_CRS = 'EPSG:5713';
export const MONTREAL_HOST = 'donnees.montreal.ca';
export const MONTREAL_DOWNLOAD_CAPABILITY = 'montreal-download-transport';
export const MONTREAL_LICENCE_URL = 'https://www.donneesquebec.ca/licence/#cc-by';
export const MONTREAL_LOD2_CATALOG_URL =
  'https://donnees.montreal.ca/fr/dataset/79029901-8e40-4f7b-8aca-a2f10abde023';
export const MONTREAL_MNT_CATALOG_URL =
  'https://donnees.montreal.ca/dataset/08a528e3-5bff-4bd8-b28d-85e584d5cc1d';

/** Island of Montréal envelope in NAD83(CSRS) / MTM zone 8 (EPSG:2950) metres. */
export const MONTREAL_NATIVE_BOUNDS: ContextBounds = [267_000, 5_028_000, 308_000, 5_064_000];

export interface MontrealArchiveEntry {
  readonly id: string;
  readonly borough: string;
  readonly url: string;
  /** Approximate MTM zone 8 (EPSG:2950) coverage envelope used to select candidate archives. */
  readonly bounds: ContextBounds;
}

const LOD2_BASE = 'https://donnees.montreal.ca/fr/dataset/79029901-8e40-4f7b-8aca-a2f10abde023/resource';
const MNT_BASE = 'https://donnees.montreal.ca/dataset/08a528e3-5bff-4bd8-b28d-85e584d5cc1d/resource';

/**
 * Verified 2020 CityGML LoD2 archives from Données Québec (`vmtl-batiments-3d-2020-maquette-lod2-avec-textures`).
 * Only boroughs published as GML are listed; archives whose CKAN links point to Rhino 3DM files are omitted.
 */
export const MONTREAL_LOD2_ARCHIVES: readonly MontrealArchiveEntry[] = [
  {
    id: 'outremont-01-03',
    borough: 'Outremont',
    url: `${LOD2_BASE}/d023bf77-fba3-48d5-8934-3348a8a9a12d/download/o01_2020_gml_01_03.zip`,
    bounds: [294_800, 5_040_450, 297_800, 5_043_150],
  },
  {
    id: 'cdnndg-01-06',
    borough: 'Côte-des-Neiges–Notre-Dame-de-Grâce',
    url: `${LOD2_BASE}/50bcf610-7da4-4e7b-ae04-73494a5e03dd/download/cdnndg_2020_gml_01_06.zip`,
    bounds: [292_250, 5_035_000, 296_950, 5_041_100],
  },
  {
    id: 'ville-marie-01-06',
    borough: 'Ville-Marie',
    url: `${LOD2_BASE}/7bff216d-bf3f-4c90-8677-2aceca08a360/download/vm_2020_gml_01_06.zip`,
    bounds: [297_200, 5_038_300, 302_500, 5_043_950],
  },
  {
    id: 'ville-marie-07-12',
    borough: 'Ville-Marie',
    url: `${LOD2_BASE}/dd94451d-2265-48cf-83c2-3003e1f7f6c2/download/vm_2020_gml_07_12.zip`,
    bounds: [297_200, 5_038_300, 302_500, 5_043_950],
  },
  {
    id: 'ville-marie-13-18',
    borough: 'Ville-Marie',
    url: `${LOD2_BASE}/f472fbe4-566f-428a-8072-1343b1fe5a89/download/vm_2020_gml_13_18.zip`,
    bounds: [297_200, 5_038_300, 302_500, 5_043_950],
  },
];

/**
 * Verified 2015 bare-earth MNT CityGML TIN archives (`vmtl-modele-numerique-de-terrain-mnt`, CGVD28).
 */
export const MONTREAL_MNT_ARCHIVES: readonly MontrealArchiveEntry[] = [
  {
    id: 'mnt-2015-outremont',
    borough: 'Outremont',
    url: `${MNT_BASE}/b15dfc66-8bee-462c-b229-d0051ff3ce12/download/tin-2015-outremont.zip`,
    bounds: [294_899, 5_040_464, 297_753, 5_043_102],
  },
  {
    id: 'mnt-2015-ville-marie',
    borough: 'Ville-Marie',
    url: `${MNT_BASE}/97c2118e-ce9e-4776-b236-9587953664fb/download/tin-2015-ville-marie.zip`,
    bounds: [297_200, 5_038_300, 302_500, 5_043_950],
  },
  {
    id: 'mnt-2015-cdnndg',
    borough: 'Côte-des-Neiges–Notre-Dame-de-Grâce',
    url: `${MNT_BASE}/a71c9a6b-abdc-4006-9b99-76d1ce7c2d91/download/tin-2015-cote-des-neiges-notre-dame-de-grace.zip`,
    bounds: [292_250, 5_035_000, 296_950, 5_041_100],
  },
  {
    id: 'mnt-2015-plateau-mont-royal',
    borough: 'Plateau-Mont-Royal',
    url: `${MNT_BASE}/8ce62b82-9703-4891-b038-029fe47a2e2e/download/tin-2015-plateau-mont-royal.zip`,
    bounds: [297_400, 5_041_100, 300_550, 5_045_050],
  },
  {
    id: 'mnt-2015-sud-ouest',
    borough: 'Le Sud-Ouest',
    url: `${MNT_BASE}/21e27ee9-d761-45d4-8721-67198aeaed36/download/tin-2015-sud-ouest.zip`,
    bounds: [295_800, 5_033_850, 301_300, 5_039_800],
  },
  {
    id: 'mnt-2015-westmount',
    borough: 'Westmount',
    url: `${MNT_BASE}/6e7bd1c9-6c12-4722-a4e3-bd068c9cb63e/download/tin-2015-westmount.zip`,
    bounds: [295_800, 5_037_200, 298_560, 5_040_050],
  },
  {
    id: 'mnt-2015-verdun',
    borough: 'Verdun',
    url: `${MNT_BASE}/50acb4b5-f0f2-4170-90fc-d51f7f2274e6/download/tin-2015-verdun.zip`,
    bounds: [297_350, 5_032_750, 302_100, 5_037_250],
  },
  {
    id: 'mnt-2015-rosemont',
    borough: 'Rosemont–La Petite-Patrie',
    url: `${MNT_BASE}/785aff49-933c-424b-8c44-72084d2a4cde/download/vcarto_basedtmmntmnt-2015citygml-2015-lidar-mkptin-2015-rosemont-la-petite-patrie.zip`,
    bounds: [295_400, 5_043_300, 301_300, 5_048_350],
  },
  {
    id: 'mnt-2015-villeray',
    borough: 'Villeray–Saint-Michel–Parc-Extension',
    url: `${MNT_BASE}/bc6e0a74-738e-403e-8093-bcdf0d4e9901/download/tin-2015-villeray-st-michel-parc-extension.zip`,
    bounds: [293_050, 5_042_750, 297_800, 5_048_360],
  },
  {
    id: 'mnt-2015-mont-royal',
    borough: 'Mont-Royal',
    url: `${MNT_BASE}/eeefde00-051e-49fc-827a-245549051ef3/download/tin-2015-mont-royal.zip`,
    bounds: [291_100, 5_039_450, 295_100, 5_043_920],
  },
];

/**
 * Portal downloads on `donnees.montreal.ca` issue HTTP 302 redirects to signed GCS URLs without
 * CORS headers on HEAD, so both datasets stay `degraded` and require `montreal-download-transport`
 * (same precedent as Vienna's `vienna-download-transport`) until a same-origin transport exists.
 */
function dataset(
  datasetId: string,
  layer: 'buildings' | 'terrain',
  url: string,
  bounds: ContextBounds,
  geometry: string,
  acquiredOn: string,
  restrictions: string[],
): ContextDatasetDescriptor {
  return {
    providerId: 'montreal',
    datasetId,
    adapterId: datasetId,
    adapterRevision: '1',
    sourceRevision: acquiredOn.slice(0, 4),
    release: acquiredOn.slice(0, 4),
    layers: [layer],
    coverage: { bounds: [bounds], confidence: 'hint' },
    status: 'degraded',
    health: 'unknown',
    requiredCapabilities: [layer === 'terrain' ? 'height-grid' : 'citygml-2.0', MONTREAL_DOWNLOAD_CAPABILITY],
    frame: {
      crs: MONTREAL_CRS,
      verticalCrs: MONTREAL_VERTICAL_CRS,
      horizontalUnitToMetres: 1,
      verticalUnitToMetres: 1,
      axes: ['east', 'north', 'up'],
    },
    attribution: [{
      datasetId,
      text: 'Ville de Montréal via Données Québec',
      licence: 'CC BY 4.0',
      termsUrl: MONTREAL_LICENCE_URL,
      restrictions,
      termsVerifiedOn: '2026-12-30',
    }],
    policyId: 'cc-by-4.0-donnees-quebec',
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    endpoint: { urls: [url], hosts: [MONTREAL_HOST], credentialScope: null },
    quality: { geometry, placement: 'declared', acquiredOn },
    priority: 100,
    expectedWork: layer === 'terrain' ? 2 : 4,
  };
}

export const MONTREAL_LOD2_DATASET = dataset(
  'montreal-lod2',
  'buildings',
  MONTREAL_LOD2_CATALOG_URL,
  [-73.66, 45.455, -73.53, 45.535],
  'Official 2020 CityGML 2.0 LoD2 buildings with pitched roofs (Outremont, Ville-Marie, CDN-NDG)',
  '2020-01-01',
  [
    'Adapted from Ville de Montréal Bâtiments 3D 2020 via Données Québec under CC BY 4.0; spatially filtered with textures omitted.',
    'Photogrammetry LoD2 (±30–40 cm stated roof accuracy); NAD83(CSRS) MTM 8 / CGVD28 heights unchanged; partial borough coverage.',
  ],
);

export const MONTREAL_MNT_DATASET = dataset(
  'montreal-mnt',
  'terrain',
  MONTREAL_MNT_CATALOG_URL,
  [-73.68, 45.435, -73.53, 45.575],
  'Official 2015 bare-earth MNT TIN interpolated to 1 m CGVD28 cell centres',
  '2015-01-01',
  [
    'Adapted from Ville de Montréal Modèle numérique de terrain (MNT) 2015 via Données Québec under CC BY 4.0; interpolated from bare-earth TIN.',
    '2015 LiDAR key-point TIN (±20 cm stated horizontal/vertical accuracy, five years older than 2020 buildings); CGVD28 heights unchanged.',
  ],
);

export function montrealSource(
  entry: ContextDatasetDescriptor,
  format: CityModelSource['format'],
  provenance: CityModelSource['provenance'],
): CityModelSource {
  return {
    id: entry.datasetId,
    name: entry.datasetId,
    format,
    providerId: entry.providerId,
    datasetId: entry.datasetId,
    release: entry.release,
    originalFrame: entry.frame,
    rights: entry.rights,
    attribution: entry.attribution,
    provenance: {
      ...provenance,
      sourceRevision: entry.sourceRevision,
      adapterRevision: entry.adapterRevision,
      policyId: entry.policyId,
    },
  };
}
