/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextCatalog } from '../catalog/types.js';
import type { SiteContextAttribution } from '../attribution.js';
import type { ContextUsePolicy } from '../snapshot-types.js';

const COPYRIGHT = 'https://docs.3dbag.nl/en/copyright/';
const RIGHTS: ContextUsePolicy = { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' };
const ATTRIBUTION: SiteContextAttribution = { datasetId: '3dbag-api-pand', text: '© 3DBAG by tudelft3d and 3DGI', licence: 'CC BY 4.0', termsUrl: COPYRIGHT,
  restrictions: ['Credit the source and link to its copyright page and https://creativecommons.org/licenses/by/4.0/.', 'Indicate changes; this adapter assembles the API envelope and the shared decoder tessellates geometry.'], termsVerifiedOn: '2026-12-09' };

export const THREE_D_BAG_CONTEXT_CATALOG: ContextCatalog = {
  schemaVersion: 1, revision: '3dbag-api-2026-12-09', datasets: [{
    providerId: '3dbag', datasetId: '3dbag-api-pand', adapterId: '3dbag-api-single-building-v1', adapterRevision: '1', sourceRevision: 'live-api', release: null,
    layers: ['buildings'], coverage: { bounds: [[3.2, 50.7, 7.3, 53.7]], confidence: 'hint' }, status: 'experimental', health: 'unknown',
    requiredCapabilities: ['cityjson-2.0', 'explicit-building-id'],
    frame: { crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    attribution: [ATTRIBUTION], policyId: '3dbag-cc-by-4.0', rights: RIGHTS,
    endpoint: { urls: ['https://api.3dbag.nl/collections/pand/items/'], hosts: ['api.3dbag.nl'], credentialScope: null },
    quality: { geometry: 'Building/BuildingPart source LoD2.2', placement: 'declared', acquiredOn: null }, priority: 0, expectedWork: 1,
  }],
};

export interface ThreeDBagBuildingSource {
  id: string; name: string; format: 'CityJSON'; providerId: string; datasetId: string; release: null;
  rights: ContextUsePolicy; attribution: SiteContextAttribution[];
  provenance: { apiUrl: string; bagId: string; sourceVersion: string; sourceHeightDeclaration: string; changes: string };
}
export interface ThreeDBagBuildingOptions {
  /** Full declared BAG identifier; a query never expands into paging or a tile crawl. */
  bagId: string;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

function object(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`3DBAG ${what} must be an object`);
  return value as Record<string, unknown>;
}
/** Bounded one-building transport/envelope assembly. Rust remains the only geometry decoder. */
export async function fetchThreeDBagBuilding(options: ThreeDBagBuildingOptions): Promise<{ bytes: Uint8Array; source: ThreeDBagBuildingSource }> {
  if (!/^NL\.IMBAG\.Pand\.\d{16}$/.test(options.bagId)) throw new RangeError('Expected a full NL.IMBAG.Pand identifier with 16 digits');
  const apiUrl = `https://api.3dbag.nl/collections/pand/items/${options.bagId}`;
  const inner = options.fetch ?? globalThis.fetch;
  const client = new BudgetedFetcher({ maxRequests: 1, maxBytes: 2 * 1024 * 1024, timeoutMs: 15_000, signal: options.signal,
    fetch: (url, init) => {
      if (url !== apiUrl) throw new Error('3DBAG single-building request refused an unscoped URL');
      return inner(url, { ...init, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
    },
  });
  const raw = await client.get(apiUrl);
  options.signal?.throwIfAborted();
  const envelope = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)), 'API envelope');
  if (envelope.id !== options.bagId) throw new Error('3DBAG API returned a different building identifier');
  const metadata = object(envelope.metadata, 'CityJSON metadata');
  const feature = object(envelope.feature, 'CityJSON feature');
  if (metadata.type !== 'CityJSON' || metadata.version !== '2.0' || feature.type !== 'CityJSONFeature' || feature.id !== options.bagId) throw new Error('Unsupported 3DBAG CityJSON envelope revision or feature identity');
  const declaration = object(metadata.metadata, 'source metadata').referenceSystem;
  if (declaration !== 'https://www.opengis.net/def/crs/EPSG/0/7415' && declaration !== 'http://www.opengis.net/def/crs/EPSG/0/7415') throw new Error('3DBAG source must explicitly declare EPSG:7415 (RD New + NAP)');
  const cityObjects = object(feature.CityObjects, 'CityObjects');
  if (!Object.hasOwn(cityObjects, options.bagId) || Object.keys(cityObjects).length > 128 || !Array.isArray(feature.vertices)) throw new Error('3DBAG response exceeds a single bounded building and its parts');
  const assembled = { ...metadata, CityObjects: cityObjects, vertices: feature.vertices };
  const bytes = new TextEncoder().encode(JSON.stringify(assembled));
  if (bytes.byteLength > 2 * 1024 * 1024) throw new RangeError('Assembled 3DBAG CityJSON exceeds 2 MiB');
  return { bytes, source: { id: `3dbag:${options.bagId}`, name: `${options.bagId}.city.json`, format: 'CityJSON', providerId: '3dbag', datasetId: '3dbag-api-pand', release: null,
    rights: { ...RIGHTS }, attribution: [{ ...ATTRIBUTION, restrictions: [...ATTRIBUTION.restrictions] }],
    provenance: { apiUrl, bagId: options.bagId, sourceVersion: 'live-api', sourceHeightDeclaration: 'EPSG:7415 (Amersfoort / RD New + NAP height), declared by API metadata and publisher documentation', changes: 'API metadata and one feature assembled without rewriting vertices or indices; shared Rust parser tessellates source surfaces.' } } };
}
