/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextBounds, ContextDatasetDescriptor } from '../../catalog/types.js';
import { VIENNA_INDEX } from './catalog.js';

const LIMIT = 1500;
const DATASET = 'wien-baumkataster';

export const VIENNA_TREES_DATASET: ContextDatasetDescriptor = {
  providerId: 'stadt-wien', datasetId: DATASET, adapterId: 'stadt-wien-baumkataster-v1', adapterRevision: '1',
  sourceRevision: 'ma42-baumkataster-live', release: null, layers: ['vegetation'],
  coverage: { bounds: [[16.18, 48.11, 16.59, 48.33]], confidence: 'hint' },
  status: 'supported', health: 'unknown', requiredCapabilities: ['streetscape-points'],
  frame: { crs: 'EPSG:4326', verticalCrs: null, horizontalUnitToMetres: null, verticalUnitToMetres: null, axes: null },
  attribution: [{
    datasetId: DATASET, text: 'Datenquelle: Stadt Wien – data.wien.gv.at (modified)', licence: 'CC BY 4.0',
    termsUrl: 'https://digitales.wien.gv.at/ogd-nutzungsbedingungen/',
    restrictions: ['Retain source attribution, link the licence and indicate modifications.'],
    termsVerifiedOn: '2026-12-16',
  }],
  policyId: 'cc-by-4.0',
  rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
  endpoint: { urls: [VIENNA_INDEX], hosts: ['data.wien.gv.at'], credentialScope: null },
  quality: { geometry: 'Municipal tree inventory points without ground elevation', placement: 'declared', acquiredOn: null },
  priority: 100, expectedWork: 1,
};

export interface ViennaTreePoint {
  id: string;
  kind: 'tree';
  geometry: { type: 'Point'; coordinates: [number, number] };
  elevation: null;
  meshRole: null;
  castsShadow: false;
  species: string | null;
}

export interface ViennaTreeOptions {
  /** WGS84 longitude/latitude bounds, at most 0.014° east/west and 0.009° north/south. */
  bounds: ContextBounds;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

export async function readViennaTrees(options: ViennaTreeOptions): Promise<{ features: ViennaTreePoint[]; gaps: string[] }> {
  const { bounds, signal } = options;
  const [w, s, e, n] = bounds;
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || w < 16.17 || e > 16.60 || s < 48.10 || n > 48.34
    || w >= e || s >= n || e - w > 0.014 || n - s > 0.009) throw new RangeError('Invalid Vienna tree inventory extent');
  const gaps: string[] = [];
  const byId = new Map<number, ViennaTreePoint>();
  const fetcher = new BudgetedFetcher({
    signal, timeoutMs: 10_000, maxRequests: 2, maxBytes: 4 * 1024 * 1024,
    fetch: async (url, init) => {
      const response = await (options.fetch ?? globalThis.fetch)(url, { ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
      if (response.ok && !response.body) throw new Error('Vienna tree inventory requires a streaming response');
      return response;
    },
  });
  let omissions = 0;
  /** Adds the trees of one box, and says whether the service returned all of them. */
  const read = async (box: ContextBounds): Promise<boolean> => {
    const query = new URLSearchParams({
      service: 'WFS', version: '1.0.0', request: 'GetFeature', typeName: 'ogdwien:BAUMKATOGD',
      outputFormat: 'application/json', srsName: 'EPSG:4326', maxFeatures: String(LIMIT),
      bbox: [...box, 'EPSG:4326'].join(','),
      propertyName: 'SHAPE,BAUM_ID,GATTUNG_ART',
    });
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await fetcher.get(VIENNA_INDEX + '?' + query)));
    if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features) || data.features.length > LIMIT) {
      throw new Error('Unexpected Vienna tree inventory response');
    }
    // A box without trees is answered without a CRS.
    const empty = data.features.length === 0 && data.numberMatched === 0;
    if (!empty && data.crs?.properties?.name !== 'urn:ogc:def:crs:EPSG::4326') throw new Error('Unexpected Vienna tree inventory CRS');
    const seen = new Set<number>();
    for (const tree of data.features) {
      const point: unknown = tree?.geometry?.coordinates;
      const id: unknown = tree?.properties?.BAUM_ID;
      if (tree?.geometry?.type !== 'Point' || !Array.isArray(point) || point.length !== 2
        || !point.every(Number.isFinite) || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || seen.has(id)) {
        omissions++;
        continue;
      }
      seen.add(id);
      // This WFS filters in its native grid before reprojecting to WGS84.
      if (point[0] < w || point[0] > e || point[1] < s || point[1] > n) continue;
      const name: unknown = tree.properties.GATTUNG_ART;
      byId.set(id, {
        id: DATASET + ':' + id, kind: 'tree', geometry: { type: 'Point', coordinates: [point[0], point[1]] },
        elevation: null, meshRole: null, castsShadow: false, species: typeof name === 'string' ? name.slice(0, 160) : null,
      });
    }
    return data.numberMatched === data.features.length && data.features.length < LIMIT;
  };
  try {
    if (!await read(bounds)) {
      gaps.push('The city did not return every tree of the area, or did not confirm the count.');
      // The service sorts by nothing and takes no distance filter. Half the box asks again for the trees around the site.
      const [dx, dy] = [(e - w) / 4, (n - s) / 4];
      if (await read([w + dx, s + dy, e - dx, n - dy])) gaps.push('The inner half of the area is complete.');
    }
    if (!byId.size) gaps.push('The municipal tree inventory returned no admitted tree points.');
  } catch (error) {
    signal?.throwIfAborted();
    gaps.push('Vienna tree inventory unavailable: ' + String(error));
  }
  if (omissions) gaps.push('Invalid or duplicate municipal tree records were omitted.');
  signal?.throwIfAborted();
  return { features: [...byId.values()], gaps };
}
