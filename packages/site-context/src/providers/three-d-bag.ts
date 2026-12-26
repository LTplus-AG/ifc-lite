/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextCatalog } from '../catalog/types.js';
import type { SiteContextAttribution } from '../attribution.js';
import type { ContextUsePolicy } from '../snapshot-types.js';

export const THREE_D_BAG_AREA_ADAPTER_ID = '3dbag-api-area-v1';
/**
 * The publisher's current feature service. `api.3dbag.nl` answers with a redirect to it, and these
 * requests refuse redirects so that a site's bounds only ever reach a declared host.
 */
export const THREE_D_BAG_ITEMS_URL = 'https://archive.3dbag.nl/v20250903/api/features/collections/pand/items';
const THREE_D_BAG_HOST = new URL(THREE_D_BAG_ITEMS_URL).hostname;
export const THREE_D_BAG_ID = /^NL\.IMBAG\.Pand\.\d{16}$/;

const COPYRIGHT = 'https://docs.3dbag.nl/en/copyright/';
export const THREE_D_BAG_RIGHTS: ContextUsePolicy = { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' };
export const THREE_D_BAG_ATTRIBUTION: SiteContextAttribution = { datasetId: '3dbag-api-pand', text: '© 3DBAG by tudelft3d and 3DGI (modified)', licence: 'CC BY 4.0', termsUrl: COPYRIGHT,
  restrictions: ['Credit the source and link to its copyright page and https://creativecommons.org/licenses/by/4.0/.', 'Indicate changes; this adapter assembles the API envelope and the shared decoder tessellates geometry.'], termsVerifiedOn: '2026-12-16' };

export const THREE_D_BAG_AREA_ATTRIBUTION: SiteContextAttribution = {
  ...THREE_D_BAG_ATTRIBUTION, datasetId: '3dbag-api-pand-area',
};

export const THREE_D_BAG_CONTEXT_CATALOG: ContextCatalog = {
  schemaVersion: 1, revision: '3dbag-api-2026-12-25.1', datasets: [{
    providerId: '3dbag', datasetId: '3dbag-api-pand', adapterId: '3dbag-api-single-building-v1', adapterRevision: '1', sourceRevision: 'live-api', release: null,
    layers: ['buildings'], coverage: { bounds: [[3.2, 50.7, 7.3, 53.7]], confidence: 'hint' }, status: 'experimental', health: 'unknown',
    requiredCapabilities: ['cityjson-2.0', 'explicit-building-id'],
    frame: { crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    attribution: [THREE_D_BAG_ATTRIBUTION], policyId: '3dbag-cc-by-4.0', rights: THREE_D_BAG_RIGHTS,
    endpoint: { urls: [`${THREE_D_BAG_ITEMS_URL}/`], hosts: [THREE_D_BAG_HOST], credentialScope: null },
    quality: { geometry: 'LoD2.2 building solids', placement: 'declared', acquiredOn: null }, priority: 0, expectedWork: 1,
  }, {
    providerId: '3dbag', datasetId: THREE_D_BAG_AREA_ATTRIBUTION.datasetId, adapterId: THREE_D_BAG_AREA_ADAPTER_ID, adapterRevision: '2', sourceRevision: 'live-api', release: null,
    layers: ['buildings'], coverage: { bounds: [[3.2, 50.7, 7.3, 53.7]], confidence: 'hint' }, status: 'experimental', health: 'unknown',
    requiredCapabilities: ['cityjson-2.0', '3dbag-rd-area'],
    frame: { crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    attribution: [THREE_D_BAG_AREA_ATTRIBUTION], policyId: '3dbag-cc-by-4.0', rights: THREE_D_BAG_RIGHTS,
    endpoint: { urls: [THREE_D_BAG_ITEMS_URL], hosts: [THREE_D_BAG_HOST], credentialScope: null },
    quality: { geometry: 'LoD2.2 building solids', placement: 'declared', acquiredOn: null }, priority: 0, expectedWork: 3,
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

export function bagObject(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`3DBAG ${what} must be an object`);
  return value as Record<string, unknown>;
}
/** Bounded one-building transport/envelope assembly. Rust remains the only geometry decoder. */
export async function fetchThreeDBagBuilding(options: ThreeDBagBuildingOptions): Promise<{ bytes: Uint8Array; source: ThreeDBagBuildingSource }> {
  if (!THREE_D_BAG_ID.test(options.bagId)) throw new RangeError('Expected a full NL.IMBAG.Pand identifier with 16 digits');
  const apiUrl = `${THREE_D_BAG_ITEMS_URL}/${options.bagId}`;
  const inner = options.fetch ?? globalThis.fetch;
  const client = new BudgetedFetcher({ maxRequests: 1, maxBytes: 2 * 1024 * 1024, timeoutMs: 15_000, signal: options.signal,
    fetch: (url, init) => {
      if (url !== apiUrl) throw new Error('3DBAG single-building request refused an unscoped URL');
      return inner(url, { ...init, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
    },
  });
  const raw = await client.get(apiUrl);
  options.signal?.throwIfAborted();
  const envelope = bagObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)), 'API envelope');
  if (envelope.id !== options.bagId) throw new Error('3DBAG API returned a different building identifier');
  const metadata = bagObject(envelope.metadata, 'CityJSON metadata');
  const feature = bagObject(envelope.feature, 'CityJSON feature');
  if (metadata.type !== 'CityJSON' || metadata.version !== '2.0' || feature.type !== 'CityJSONFeature' || feature.id !== options.bagId) throw new Error('Unsupported 3DBAG CityJSON envelope revision or feature identity');
  const declaration = bagObject(metadata.metadata, 'source metadata').referenceSystem;
  if (declaration !== 'https://www.opengis.net/def/crs/EPSG/0/7415' && declaration !== 'http://www.opengis.net/def/crs/EPSG/0/7415') throw new Error('3DBAG source must explicitly declare EPSG:7415 (RD New + NAP)');
  const cityObjects = bagObject(feature.CityObjects, 'CityObjects');
  if (!Object.hasOwn(cityObjects, options.bagId) || Object.keys(cityObjects).length > 128 || !Array.isArray(feature.vertices)) throw new Error('3DBAG response exceeds a single bounded building and its parts');
  const assembled = { ...metadata, CityObjects: cityObjects, vertices: feature.vertices };
  const bytes = new TextEncoder().encode(JSON.stringify(assembled));
  if (bytes.byteLength > 2 * 1024 * 1024) throw new RangeError('Assembled 3DBAG CityJSON exceeds 2 MiB');
  return { bytes, source: { id: `3dbag:${options.bagId}`, name: `${options.bagId}.city.json`, format: 'CityJSON', providerId: '3dbag', datasetId: '3dbag-api-pand', release: null,
    rights: { ...THREE_D_BAG_RIGHTS }, attribution: [{ ...THREE_D_BAG_ATTRIBUTION, restrictions: [...THREE_D_BAG_ATTRIBUTION.restrictions] }],
    provenance: { apiUrl, bagId: options.bagId, sourceVersion: 'live-api', sourceHeightDeclaration: 'EPSG:7415 (Amersfoort / RD New + NAP height), declared by API metadata and publisher documentation', changes: 'API metadata and one feature assembled without rewriting vertices or indices; shared Rust parser tessellates source surfaces.' } } };
}
