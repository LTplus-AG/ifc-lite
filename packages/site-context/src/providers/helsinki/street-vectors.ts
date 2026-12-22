/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SiteContextAttribution } from '../../attribution.js';
import { HELSINKI_NATIVE_BOUNDS } from './catalog.js';
import { readHelsinkiResponse, TransferLimit, type HelsinkiBounds } from './terrain.js';

const WFS = 'https://kartta.hel.fi/ws/geoserver/avoindata/wfs';
const LAYERS = {
  buildings: 'Rakennukset_alue_rekisteritiedot',
  roads: 'YLRE_Katualue_alue',
} as const;
const MAX_FEATURES = 400;
const MAX_POINTS = 100_000;
const MAX_BYTES = 4 * 1024 * 1024;

export const HELSINKI_VECTORS_CREDIT: SiteContextAttribution = {
  datasetId: 'helsinki-vectors', text: 'City of Helsinki, Urban Environment Division (modified)',
  licence: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/',
  restrictions: ['Credit the City of Helsinki, link the licence and indicate modifications.'], termsVerifiedOn: '2026-12-16',
};

export type HelsinkiVectorLayer = keyof typeof LAYERS;
export interface HelsinkiVectorFeature {
  id: string;
  /** Polygon → rings → native easting/northing. No source vertical ordinates. */
  polygons: Array<Array<Array<[number, number]>>>;
}
export type HelsinkiVectorResult =
  | { kind: 'gap'; code: 'invalid-request' | 'outside-source' | 'budget-exceeded' | 'source-unavailable' | 'cancelled' }
  | {
      kind: 'vectors'; layer: HelsinkiVectorLayer; features: HelsinkiVectorFeature[];
      horizontalCrs: 'EPSG:3879'; verticalCrs: null; sourceUrl: string;
      credit: string; licenceUrl: string; complete: boolean; reasons: string[]; bytes: number;
    };

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Native municipal polygons for a 2D plan of streets and building outlines. */
export async function loadHelsinkiVectors(
  layer: HelsinkiVectorLayer, bounds: HelsinkiBounds, signal?: AbortSignal, fetchImpl: typeof fetch = fetch,
): Promise<HelsinkiVectorResult> {
  if (signal?.aborted) return { kind: 'gap', code: 'cancelled' };
  const [west, south, east, north] = bounds;
  if (!Object.hasOwn(LAYERS, layer) || !bounds.every(Number.isFinite) || west >= east || south >= north) return { kind: 'gap', code: 'invalid-request' };
  if (east - west > 1000 || north - south > 1000) return { kind: 'gap', code: 'budget-exceeded' };
  const [minE, minN, maxE, maxN] = HELSINKI_NATIVE_BOUNDS;
  if (west >= maxE || south >= maxN || east <= minE || north <= minN) return { kind: 'gap', code: 'outside-source' };
  const url = new URL(WFS);
  url.search = new URLSearchParams({
    service: 'WFS', version: '2.0.0', request: 'GetFeature', typeNames: `avoindata:${LAYERS[layer]}`,
    count: String(MAX_FEATURES), outputFormat: 'application/json', srsName: 'EPSG:3879',
    bbox: `${bounds.join(',')},EPSG:3879`, sortBy: layer === 'roads' ? 'katualue_id A' : 'tietopalvelu_id A',
  }).toString();
  const deadline = AbortSignal.timeout(15_000);
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const response = await fetchImpl(url, { signal: operation, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-cache' });
    if (!response.ok || !/^application\/(json|geo\+json)(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      void response.body?.cancel().catch(() => { /* swallow-ok: unusable response */ });
      return { kind: 'gap', code: 'source-unavailable' };
    }
    const buffer = await readHelsinkiResponse(response, operation, MAX_BYTES);
    const collection = record(JSON.parse(new TextDecoder().decode(buffer)));
    const crs = record(record(collection?.crs)?.properties)?.name;
    const rows = collection?.features;
    const count = collection?.numberMatched ?? collection?.totalFeatures;
    const empty = Array.isArray(rows) && rows.length === 0 && count === 0;
    if (collection?.type !== 'FeatureCollection' || (!empty && crs !== 'urn:ogc:def:crs:EPSG::3879') || !Array.isArray(rows)) {
      return { kind: 'gap', code: 'source-unavailable' };
    }
    const reasons = new Set<string>();
    if (rows.length > MAX_FEATURES || typeof count !== 'number' || count !== rows.length) {
      reasons.add('WFS did not confirm that all matching features were returned within the feature budget.');
    }
    if (west < minE || south < minN || east > maxE || north > maxN) reasons.add('Request crosses the municipal discovery envelope.');
    const features = new Map<string, HelsinkiVectorFeature>();
    let points = 0;
    for (const value of rows.slice(0, MAX_FEATURES)) {
      operation.throwIfAborted();
      const row = record(value);
      const geometry = record(row?.geometry);
      const coordinate = geometry?.coordinates;
      const polygons = geometry?.type === 'Polygon' ? [coordinate] : geometry?.type === 'MultiPolygon' ? coordinate : null;
      const id = row?.id;
      if (typeof id !== 'string' || id.length > 128 || !id.startsWith(`${LAYERS[layer]}.`) || !Array.isArray(polygons) || !polygons.length) {
        reasons.add('A source polygon or stable feature ID was missing.');
        continue;
      }
      const parsed: HelsinkiVectorFeature['polygons'] = [];
      let valid = true;
      for (const polygon of polygons) {
        if (!Array.isArray(polygon) || !polygon.length) { valid = false; break; }
        const rings: HelsinkiVectorFeature['polygons'][number] = [];
        for (const ring of polygon) {
          if (!Array.isArray(ring) || ring.length < 4) { valid = false; break; }
          points += ring.length;
          if (points > MAX_POINTS) return { kind: 'gap', code: 'budget-exceeded' };
          const pairs: Array<[number, number]> = [];
          for (const point of ring) {
            if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) { valid = false; break; }
            pairs.push([point[0], point[1]]);
          }
          const last = pairs.at(-1);
          if (!valid || !last || last[0] !== pairs[0][0] || last[1] !== pairs[0][1]) { valid = false; break; }
          rings.push(pairs);
        }
        if (!valid) break;
        parsed.push(rings);
      }
      if (!valid || features.has(id)) {
        reasons.add('A source feature had malformed rings or a repeated feature ID.');
        continue;
      }
      features.set(id, { id, polygons: parsed });
    }
    operation.throwIfAborted();
    return {
      kind: 'vectors', layer, horizontalCrs: 'EPSG:3879', verticalCrs: null, features: [...features.values()],
      sourceUrl: url.toString(), credit: HELSINKI_VECTORS_CREDIT.text,
      licenceUrl: HELSINKI_VECTORS_CREDIT.termsUrl, complete: reasons.size === 0, reasons: [...reasons], bytes: buffer.byteLength,
    };
  } catch (error) {
    if (signal?.aborted) return { kind: 'gap', code: 'cancelled' };
    return { kind: 'gap', code: error instanceof TransferLimit ? 'budget-exceeded' : 'source-unavailable' };
  }
}
