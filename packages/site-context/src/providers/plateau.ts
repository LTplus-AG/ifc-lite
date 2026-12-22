/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Project PLATEAU (MLIT Japan) regional context provider descriptor and bounded
 * CityGML adapter (W14 reuse witness outside Europe). Uses shared Rust CityGML
 * decoding and generic snapshot contracts with zero viewer/renderer country logic.
 */

import type { SiteContextAttribution } from '../attribution.js';
import type { ContextCatalog } from '../catalog/types.js';
import { contextSnapshotFromCityModel, type CityModelData } from '../city-model.js';
import type { ContextSnapshot, ContextUsePolicy } from '../snapshot-types.js';

export const PLATEAU_ADAPTER_ID = 'plateau-japan-v1';

const PLATEAU_RIGHTS: ContextUsePolicy = {
  display: 'allow',
  analysis: 'allow',
  export: 'allow',
  offline: 'allow',
  cache: 'allow',
};

const PLATEAU_ATTRIBUTION: SiteContextAttribution = {
  datasetId: 'mlit-plateau-bldg',
  text: 'Project PLATEAU — Ministry of Land, Infrastructure, Transport and Tourism (MLIT), Japan',
  licence: 'CC BY 4.0',
  termsUrl: 'https://www.mlit.go.jp/plateau/site-policy/',
  restrictions: [
    'Attribute Project PLATEAU (MLIT Japan) and note any transformation or tessellation applied.',
    'Unsupported PLATEAU uro/bldg ADE extensions are reported as diagnostics, never silently fabricated.',
  ],
  termsVerifiedOn: '2026-12-09',
};

/** Declarative catalog descriptor for PLATEAU Tokyo 23-ku / Japan Plane Rectangular IX. */
export const PLATEAU_CONTEXT_CATALOG: ContextCatalog = {
  schemaVersion: 1,
  revision: 'plateau-mlit-2026-12-09',
  datasets: [{
    providerId: 'plateau',
    datasetId: 'mlit-plateau-bldg',
    adapterId: PLATEAU_ADAPTER_ID,
    adapterRevision: '1',
    sourceRevision: 'plateau-v4',
    release: '2024',
    layers: ['buildings'],
    // Japan Plane Rectangular CS Zone IX (EPSG:6677: Tokyo / Kanto applicability bounds).
    coverage: { bounds: [[138.9, 34.8, 140.9, 36.6]], confidence: 'hint' },
    status: 'experimental',
    health: 'unknown',
    requiredCapabilities: ['citygml-2.0'],
    frame: {
      crs: 'EPSG:6677',
      verticalCrs: 'EPSG:6695',
      horizontalUnitToMetres: 1,
      verticalUnitToMetres: 1,
      axes: ['east', 'north', 'up'],
    },
    attribution: [PLATEAU_ATTRIBUTION],
    policyId: 'plateau-cc-by-4.0',
    rights: PLATEAU_RIGHTS,
    endpoint: {
      urls: ['https://www.geospatial.jp/ckan/dataset/plateau'],
      hosts: ['www.geospatial.jp', 'assets.cms.plateau.reearth.io'],
      credentialScope: null,
    },
    quality: {
      geometry: 'CityGML 2.0 LoD1/LoD2 buildings (JGD2011 / Japan Plane Rectangular IX)',
      placement: 'declared',
      acquiredOn: '2024-03-01',
    },
    priority: 10,
    expectedWork: 2,
  }],
};

export interface PlateauCityGmlOptions {
  /** Parsed CityModel produced by the shared Rust `parseCityGmlBytes` decoder. */
  model: CityModelData;
  meshCode: string;
}

/** Wrap a Rust-decoded PLATEAU CityGML model into a canonical ContextSnapshot.
 * Retains the file's own declared JGD2011 referenceSystem without host CRS override. */
export async function preparePlateauCityGmlContext(options: PlateauCityGmlOptions): Promise<ContextSnapshot> {
  if (!/^\d{6,10}$/.test(options.meshCode)) {
    throw new RangeError('Expected a Japan Standard Area Mesh code (6..10 digits)');
  }
  return contextSnapshotFromCityModel(options.model, {
    id: `plateau:${options.meshCode}`,
    name: `PLATEAU ${options.meshCode}`,
    format: 'CityGML',
    providerId: 'plateau',
    datasetId: 'mlit-plateau-bldg',
    release: '2024',
    rights: { ...PLATEAU_RIGHTS },
    attribution: [{ ...PLATEAU_ATTRIBUTION, restrictions: [...PLATEAU_ATTRIBUTION.restrictions] }],
    provenance: {
      meshCode: options.meshCode,
      sourceStandard: 'PLATEAU CityGML 2.0 (i-UR)',
    },
  });
}
