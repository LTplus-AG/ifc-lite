/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { SiteContextAttribution } from '../../attribution.js';
import type { ContextBounds } from '../../catalog/types.js';
import type { JsonValue } from '../../types.js';
import { berlinError } from './request.js';

const WFS = 'https://gdi.berlin.de/services/wfs/';
const CRS84 = 'urn:ogc:def:crs:OGC:1.3:CRS84';
const MAX_FEATURES = 1000;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_POINTS = 80_000;
const TIMEOUT = 15_000;
const WATER = new Set(['AX_Fliessgewaesser', 'AX_StehendesGewaesser', 'AX_Hafenbecken']);
const LAYERS = {
  road: ['detailnetz', 'c_strassenabschnitte', null],
  water: ['alkis', 'tatsaechlichenutzungflaechen', `bezeich IN ('${[...WATER].join("','")}')`],
  bridge: ['detailnetz', 'b_bauwerke', "bauwerksart = 'BR'"],
  tree: ['baumbestand', 'strassenbaeume', null],
} as const;

export const BERLIN_STREETSCAPE_CREDIT: SiteContextAttribution = {
  datasetId: 'berlin-streetscape-v1', text: 'Land Berlin / Geoportal Berlin',
  licence: 'Datenlizenz Deutschland – Zero – Version 2.0', termsUrl: 'https://www.govdata.de/dl-de/zero-2-0',
  restrictions: [], termsVerifiedOn: null,
};

export type BerlinStreetscapeKind = keyof typeof LAYERS;
type Point = [number, number];
export type BerlinStreetscapeGeometry =
  | { type: 'Point'; coordinates: Point }
  | { type: 'LineString'; coordinates: Point[] }
  | { type: 'Polygon'; coordinates: Point[][] }
  | { type: 'MultiPolygon'; coordinates: Point[][][] };

export interface BerlinStreetscapeOptions {
  /** [west, south, east, north] in WGS84 degrees, with sides at most 500 m. */
  bounds: ContextBounds;
  layers?: readonly BerlinStreetscapeKind[];
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

export interface BerlinStreetscapeFeature {
  id: string;
  sourceId: string;
  kind: BerlinStreetscapeKind;
  geometry: BerlinStreetscapeGeometry;
  properties: Record<string, JsonValue>;
}

export interface BerlinStreetscapeResult {
  features: BerlinStreetscapeFeature[];
  coverage: Partial<Record<BerlinStreetscapeKind, { status: 'complete' | 'partial'; reasons: string[] }>>;
  source: {
    adapterId: 'berlin-streetscape-v1'; crs: 'OGC:CRS84'; verticalCrs: null; geometryUse: 'display-only';
    attribution: string; licence: string; termsUrl: string;
    urls: Partial<Record<BerlinStreetscapeKind, string>>;
  };
  usage: { requests: number; bytes: number; points: number };
}

function validateBounds(bounds: ContextBounds) {
  const [west, south, east, north] = bounds;
  // Upper bound degrees-to-metres across the request; avoid underestimating its width.
  if (bounds.length !== 4 || !bounds.every(Number.isFinite) || west >= east || south >= north
    || west < 13.04 || east > 13.80 || south < 52.30 || north > 52.70
    || (east - west) * 111_320 * Math.cos(south * Math.PI / 180) > 500
    || (north - south) * 111_320 > 500) {
    throw new RangeError('Berlin streetscape needs a WGS84 rectangle in the Berlin envelope, at most 500 m per side');
  }
}

function featureUrl(kind: BerlinStreetscapeKind, bounds: ContextBounds) {
  const [service, layer, filter] = LAYERS[kind];
  const params = new URLSearchParams({
    service: 'WFS', version: '2.0.0', request: 'GetFeature', typeNames: `${service}:${layer}`,
    srsName: CRS84, outputFormat: 'application/json', count: String(MAX_FEATURES),
  });
  if (filter) {
    // GeoServer does not allow the BBOX KVP with a CQL filter.
    params.set('CQL_FILTER', `BBOX(geom,${bounds.join(',')},'${CRS84}') AND ${filter}`);
  } else {
    params.set('bbox', `${bounds.join(',')},${CRS84}`);
  }
  return `${WFS}${service}?${params}`;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid Berlin WFS object');
  return value as Record<string, unknown>;
}

function list(value: unknown, minimum = 1): unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > MAX_POINTS) throw new TypeError('Invalid Berlin WFS array');
  return value;
}

function point(value: unknown, budget: { remaining: number }): Point {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)
    || value[0] < 12 || value[0] > 15 || value[1] < 51 || value[1] > 54) throw new TypeError('Invalid Berlin CRS84 position');
  if (--budget.remaining < 0) throw new RangeError('Berlin streetscape point budget exhausted');
  return [value[0], value[1]];
}

function geometries(raw: unknown, kind: BerlinStreetscapeKind, budget: { remaining: number }): BerlinStreetscapeGeometry[] {
  const { type, coordinates } = object(raw);
  const line = (value: unknown) => list(value, 2).map(position => point(position, budget));
  const polygon = (value: unknown) => list(value).map(ring => {
    const positions = list(ring, 4).map(position => point(position, budget));
    const last = positions.at(-1)!;
    if (positions[0][0] !== last[0] || positions[0][1] !== last[1]) throw new TypeError('Unclosed Berlin water ring');
    return positions;
  });
  if (kind === 'tree' && type === 'Point') return [{ type, coordinates: point(coordinates, budget) }];
  if ((kind === 'road' || kind === 'bridge') && type === 'LineString') return [{ type, coordinates: line(coordinates) }];
  if (kind === 'bridge' && type === 'MultiLineString') {
    return list(coordinates).map(value => ({ type: 'LineString', coordinates: line(value) }));
  }
  if (kind === 'water' && type === 'Polygon') return [{ type, coordinates: polygon(coordinates) }];
  if (kind === 'water' && type === 'MultiPolygon') return [{ type, coordinates: list(coordinates).map(polygon) }];
  throw new TypeError(`Unexpected geometry for Berlin ${kind}`);
}

const PROPERTIES = {
  road: ['strassenname', 'verkehrsebene'],
  water: ['nam', 'bezeich'],
  bridge: ['bauwerksname', 'bauwerksnummer'],
  tree: ['art_dtsch', 'kronedurch', 'baumhoehe'],
} as const;

function readLayer(bytes: Uint8Array, kind: BerlinStreetscapeKind, budget: { remaining: number }) {
  const collection = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  const entries = list(collection.features, 0);
  if (collection.type !== 'FeatureCollection' || entries.length > MAX_FEATURES || collection.numberReturned !== entries.length) {
    throw new TypeError('Unexpected Berlin WFS collection or feature count');
  }
  // GeoServer emits crs:null for a proved empty query, which has no coordinates to interpret.
  if (entries.length || collection.crs !== null || collection.numberMatched !== 0) {
    if (object(object(collection.crs).properties).name !== 'urn:ogc:def:crs:CRS::84') {
      throw new TypeError('Unexpected Berlin WFS feature CRS');
    }
  }
  const features: BerlinStreetscapeFeature[] = [];
  const ids = new Set<string>();
  let omitted = 0;
  for (const entry of entries) {
    try {
      const feature = object(entry);
      const properties = object(feature.properties);
      if (typeof feature.id !== 'string' || !/^[\w.-]{1,128}$/.test(feature.id) || feature.type !== 'Feature') {
        throw new TypeError('Invalid Berlin WFS feature identifier');
      }
      if (ids.has(feature.id)) throw new TypeError('Duplicate Berlin WFS feature identifier');
      ids.add(feature.id);
      if ((kind === 'water' && !WATER.has(String(properties.bezeich))) || (kind === 'bridge' && properties.bauwerksart !== 'BR')) continue;
      const attributes: Record<string, JsonValue> = {};
      for (const key of PROPERTIES[kind]) {
        const value = properties[key];
        if ((typeof value === 'string' && value.length <= 256) || (typeof value === 'number' && Number.isFinite(value))) attributes[key] = value;
      }
      const sourceId = feature.id;
      geometries(feature.geometry, kind, budget).forEach((geometry, index) => {
        features.push({ id: `${kind}:${sourceId}:${index}`, sourceId, kind, geometry, properties: attributes });
      });
    } catch (error) {
      if (error instanceof RangeError) throw error;
      omitted++;
    }
  }
  const reasons: string[] = [];
  if (collection.numberMatched !== entries.length) reasons.push(`Berlin ${kind} WFS response did not prove a complete feature count.`);
  if (omitted) reasons.push(`Berlin ${kind} WFS omitted ${omitted} malformed or repeated features.`);
  return { features, reasons };
}

/** Fetch municipal locations and shapes for display. This path supplies no terrain or deck heights. */
export async function readBerlinStreetscape(options: BerlinStreetscapeOptions): Promise<BerlinStreetscapeResult> {
  const bounds: ContextBounds = [...options.bounds];
  validateBounds(bounds);
  const defaults: BerlinStreetscapeKind[] = ['road', 'water', 'bridge', 'tree'];
  const selected = [...new Set(options.layers ?? defaults)];
  if (selected.some(kind => !defaults.includes(kind))) throw new TypeError('Unsupported Berlin streetscape layer');
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(options.signal ? [options.signal] : [])]);
  signal.throwIfAborted();
  const fetchResource = options.fetch ?? globalThis.fetch;
  const client = new BudgetedFetcher({
    maxRequests: defaults.length, maxBytes: MAX_BYTES, signal, timeoutMs: TIMEOUT,
    fetch: (url, init) => fetchResource(url, { ...init, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }),
  });
  const result: BerlinStreetscapeResult = {
    features: [], coverage: {}, usage: { requests: 0, bytes: 0, points: 0 },
    source: {
      adapterId: 'berlin-streetscape-v1', crs: 'OGC:CRS84', verticalCrs: null, geometryUse: 'display-only',
      attribution: BERLIN_STREETSCAPE_CREDIT.text, licence: BERLIN_STREETSCAPE_CREDIT.licence,
      termsUrl: BERLIN_STREETSCAPE_CREDIT.termsUrl, urls: {},
    },
  };
  const budget = { remaining: MAX_POINTS };
  // Asked side by side, so that a hanging layer takes no time from the others.
  const replies = selected.map(kind => {
    const url = featureUrl(kind, bounds);
    result.source.urls[kind] = url;
    return client.get(url);
  });
  await Promise.allSettled(replies);
  for (const [index, kind] of selected.entries()) {
    options.signal?.throwIfAborted();
    const before = budget.remaining;
    try {
      const { features, reasons } = readLayer(await replies[index], kind, budget);
      result.features.push(...features);
      result.coverage[kind] = { status: reasons.length ? 'partial' : 'complete', reasons };
    } catch (error) {
      // A refused layer takes no points from the others.
      budget.remaining = before;
      result.coverage[kind] = { status: 'partial', reasons: [`Berlin ${kind} WFS unavailable: ${berlinError(error)}`] };
    }
  }
  result.usage = { requests: client.stats.requests, bytes: client.stats.bytes, points: MAX_POINTS - budget.remaining };
  return result;
}
