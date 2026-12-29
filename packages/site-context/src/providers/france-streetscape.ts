/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CrsTransformer } from '@ifc-lite/geo';
import { BudgetedFetcher } from '@ifc-lite/tiles3d';
import type { ContextBounds } from '../catalog/types.js';
import { FranceResponseCache } from './france-cache.js';
import { resolveFranceBounds } from './france-bounds.js';
import { parseFranceWfsPage } from './france-wfs.js';
import { creditLastUpdate, FRANCE_CONTEXT_DATASETS, FRANCE_FRAME, FRANCE_WFS } from './france-catalog.js';
import type { FranceStreetFeature, FranceStreetGeometry, FranceStreetKind, FranceStreetLayer, FranceStreetPosition,
  FranceStreetSource, FranceStreetscapeOptions, FranceStreetscapeResult } from './france-streetscape-types.js';
export type { FranceStreetscapeOptions, FranceStreetscapeResult } from './france-streetscape-types.js';

/**
 * Lambert-93 extent of the commune of Paris (INSEE 75056), rounded outward to 100 m.
 * Source: geo.api.gouv.fr commune boundaries, Licence Ouverte / Open Licence 2.0.
 */
const PARIS: ContextBounds = [643000, 6857400, 661100, 6867100];
const TREE_URL = 'https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/les-arbres/records';
const TREES_PAGE_SIZE = 100;
const VECTORS_PAGE_SIZE = 250;
const MAX_VECTOR_PAGES = 4;
const MAX_TREE_PAGES = 8;
const cache = new FranceResponseCache(12, 5 * 1024 * 1024);
const MAX_COORDINATES = 50_000;
const MAX_FEATURE_COORDINATES = 8192;
const TIMEOUT = 15_000;

const vectorQuery = {
  road: { kind: 'troncon_de_route', prefix: 'TRONROUT', properties: 'cleabs,geometrie,nature,nom_voie_ban_gauche,nom_voie_ban_droite,largeur_de_chaussee,fictif,position_par_rapport_au_sol,date_modification' },
  water: { kind: 'surface_hydrographique', prefix: 'SURF_EAU', properties: 'cleabs,geometrie,nature,date_modification' },
} as const;

function ignSource(kind: 'road' | 'water', name: string): FranceStreetSource {
  const datasetId = `bd-topo-${kind}`;
  const base = FRANCE_CONTEXT_DATASETS[0];
  return { id: `ign:${datasetId}`, datasetId, providerId: 'ign', endpoint: FRANCE_WFS, release: null,
    publication: 'https://www.data.gouv.fr/datasets/bd-topo-r', sourceFrame: { ...base.frame },
    attribution: [{ ...base.attribution[0], datasetId, text: `IGN – BD TOPO® – ${name}` }],
    rights: { ...base.rights },
  };
}

export const FRANCE_STREETSCAPE_SOURCES: Record<FranceStreetKind, FranceStreetSource> = {
  road: ignSource('road', 'Tronçon de route'),
  water: ignSource('water', 'Surface hydrographique'),
  tree: {
    id: 'paris-data:les-arbres', datasetId: 'les-arbres', providerId: 'paris-data', endpoint: TREE_URL,
    publication: 'https://opendata.paris.fr/explore/dataset/les-arbres/', release: null,
    sourceFrame: { crs: 'EPSG:4326', verticalCrs: null, horizontalUnitToMetres: null, verticalUnitToMetres: null, axes: null },
    attribution: [{ datasetId: 'les-arbres', text: 'Ville de Paris – Direction des Espaces Verts et de l’Environnement – Arbres',
      licence: 'Open Database License 1.0', termsUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
      restrictions: ['Credit the source and link to the ODbL when publicly using a produced work.',
        'The municipal inventory covers only part of the tree stock; redistribution requires a rights-aware path.'],
      termsVerifiedOn: '2026-12-16' }],
    rights: { display: 'allow', analysis: 'unknown', export: 'unknown', offline: 'unknown', cache: 'allow' },
  },
};

/** The inventory covers Paris alone. Only boxes that touch the city ask for it. */
export function hasParisTrees([west, south, east, north]: ContextBounds): boolean {
  return west < PARIS[2] && east > PARIS[0] && south < PARIS[3] && north > PARIS[1];
}

function wfsUrl(kind: 'road' | 'water', bounds: ContextBounds, offset: number) {
  const type = vectorQuery[kind];
  return `${FRANCE_WFS}?${new URLSearchParams({ SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature',
    TYPENAMES: `BDTOPO_V3:${type.kind}`, OUTPUTFORMAT: 'application/json', SRSNAME: 'EPSG:2154',
    BBOX: `${bounds.join(',')},EPSG:2154`, COUNT: String(VECTORS_PAGE_SIZE), SORTBY: 'cleabs',
    STARTINDEX: String(offset), PROPERTYNAME: type.properties })}`;
}

function treeUrl(bounds: ContextBounds, crs: CrsTransformer, offset: number) {
  const [west, south, east, north] = bounds;
  const corners = ([[west, south], [west, north], [east, south], [east, north]] as const).map(p => crs.toWgs84(p)!);
  const longitudes = corners.map(p => p[0]);
  const latitudes = corners.map(p => p[1]);
  // Slightly pad the geographic rectangle; projected filtering below clips the returned points.
  const delta = 0.000002;
  const bbox = [Math.min(...latitudes) - delta, Math.min(...longitudes) - delta, Math.max(...latitudes) + delta, Math.max(...longitudes) + delta];
  return `${TREE_URL}?${new URLSearchParams({ where: `typeemplacement = "Arbre" and in_bbox(geo_point_2d, ${bbox.join(', ')})`,
    select: 'idbase,geo_point_2d,hauteurenm,circonferenceencm,libellefrancais,genre,espece,domanialite,stadedeveloppement',
    limit: String(TREES_PAGE_SIZE), offset: String(offset), order_by: 'idbase asc' })}`;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a streetscape object');
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_FEATURE_COORDINATES) throw new Error('Invalid streetscape coordinate sequence');
  return value;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 256 ? value : null;
}

function positive(value: unknown, max: number): number | null {
  return typeof value === 'number' && value > 0 && value <= max ? value : null;
}

function projectedGeometry(value: unknown, kind: 'road' | 'water'): { geometry: FranceStreetGeometry; coordinates: number; hasZ: boolean } {
  const geometry = record(value);
  let coordinates = 0;
  let hasZ = false;
  const position = (item: unknown): FranceStreetPosition => {
    if (++coordinates > MAX_FEATURE_COORDINATES) throw new Error('Streetscape feature coordinate budget exceeded');
    if (!Array.isArray(item) || !(item[0] > 0 && item[0] < 1_400_000 && item[1] > 6_000_000 && item[1] < 7_300_000)
      || !Number.isFinite(item[0]) || !Number.isFinite(item[1])) throw new Error('Invalid Lambert-93 streetscape coordinate');
    if (Number.isFinite(item[2]) && item[2] >= -500 && item[2] <= 6000) {
      hasZ = true;
      return [item[0], item[1], item[2]];
    }
    return [item[0], item[1]];
  };
  if (kind === 'road' && (geometry.type === 'LineString' || geometry.type === 'MultiLineString')) {
    const lines = geometry.type === 'LineString' ? [geometry.coordinates] : list(geometry.coordinates);
    const lineCoordinates = lines.map(line => {
      const points = list(line).map(position);
      if (points.length < 2) throw new Error('A road line requires at least two positions');
      return points;
    });
    return { geometry: { type: 'MultiLineString', coordinates: lineCoordinates }, coordinates, hasZ };
  }
  if (kind === 'water' && (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon')) {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : list(geometry.coordinates);
    const polygonCoordinates = polygons.map(polygon => list(polygon).map(ring => {
      const points = list(ring).map(position);
      const start = points[0], end = points[points.length - 1];
      if (points.length < 4 || start[0] !== end[0] || start[1] !== end[1]) throw new Error('Open or degenerate water ring');
      return points;
    }));
    return { geometry: { type: 'MultiPolygon', coordinates: polygonCoordinates }, coordinates, hasZ };
  }
  throw new Error('Unexpected IGN streetscape geometry');
}

function treeFeature(value: unknown, bounds: ContextBounds, crs: CrsTransformer, sourceId: string): FranceStreetFeature | null {
  const data = record(value);
  const point = record(data.geo_point_2d);
  if (!Number.isSafeInteger(data.idbase) || typeof point.lon !== 'number' || typeof point.lat !== 'number') {
    throw new Error('Missing Paris inventory ID or coordinates');
  }
  const xy = crs.fromWgs84([point.lon, point.lat]);
  if (!xy) throw new Error('Paris inventory point could not be projected');
  if (xy[0] < bounds[0] || xy[0] > bounds[2] || xy[1] < bounds[1] || xy[1] > bounds[3]) return null;
  const heightMetres = positive(data.hauteurenm, 100);
  return { id: `${sourceId}:${data.idbase}`, sourceId, sourceObjectId: String(data.idbase), kind: 'tree',
    geometry: { type: 'Point', coordinates: [xy[0], xy[1]] }, meshRole: 'canopy', verticalCrs: null,
    heightMetres, heightMethod: heightMetres === null ? null : 'inventory-mensuration', baseElevationMetres: null,
    locationMethod: 'position-reprojected', castsShadow: false,
    properties: { name: text(data.libellefrancais), genus: text(data.genre), species: text(data.espece),
      management: text(data.domanialite), circumferenceCm: positive(data.circonferenceencm, 3000),
      developmentStage: text(data.stadedeveloppement) },
  };
}

function vectorFeature(kind: 'road' | 'water', value: unknown, sourceId: string) {
  const data = record(value);
  const p = record(data.properties);
  if (data.type !== 'Feature' || typeof p.cleabs !== 'string' || !p.cleabs.startsWith(vectorQuery[kind].prefix)
    || !/^[A-Z0-9_]{4,100}$/.test(p.cleabs)) throw new Error('Missing stable IGN CLEABS');
  if (kind === 'road' && p.fictif === true) return null;
  const { geometry, coordinates, hasZ } = projectedGeometry(data.geometry, kind);
  const feature: FranceStreetFeature = {
    id: `${sourceId}:${p.cleabs}`, sourceId, sourceObjectId: p.cleabs, kind, geometry, meshRole: kind,
    verticalCrs: hasZ ? 'EPSG:5720' : null, heightMetres: null, heightMethod: null, baseElevationMetres: null,
    locationMethod: 'source-projected', castsShadow: false,
    properties: { nature: text(p.nature), dateModification: text(p.date_modification), name: text(p.nom_voie_ban_gauche) ?? text(p.nom_voie_ban_droite),
      carriagewayWidthMetres: positive(p.largeur_de_chaussee, 100), relativeGroundPosition: text(p.position_par_rapport_au_sol) },
  };
  return { feature, coordinates };
}

function parseTreePage(payload: Uint8Array) {
  const page = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)));
  if (typeof page.total_count !== 'number' || !Number.isSafeInteger(page.total_count) || page.total_count < 0
    || !Array.isArray(page.results) || page.results.length > TREES_PAGE_SIZE) throw new Error('Invalid Paris tree inventory response');
  return { features: page.results as unknown[], matched: page.total_count, timestamp: null };
}

async function readLayer(kind: FranceStreetKind, bounds: ContextBounds, crs: CrsTransformer,
  signal: AbortSignal, fetchPage: typeof globalThis.fetch, allowCache: boolean, caller?: AbortSignal): Promise<FranceStreetLayer> {
  const source = FRANCE_STREETSCAPE_SOURCES[kind];
  const pageLimit = kind === 'tree' ? MAX_TREE_PAGES : MAX_VECTOR_PAGES;
  const requestUrl = (offset: number) => kind === 'tree' ? treeUrl(bounds, crs, offset) : wfsUrl(kind, bounds, offset);
  const key = `france-streetscape-v1:${requestUrl(0)}`;
  const hit = allowCache ? cache.read(key) : undefined;
  const pages: Uint8Array[] = [];
  const client = new BudgetedFetcher({ maxBytes: kind === 'tree' ? 1024 * 1024 : 2 * 1024 * 1024, maxRequests: pageLimit,
    timeoutMs: TIMEOUT, signal, fetch: async (url, init) => {
      const result = await fetchPage(url, { ...init, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (result.ok && !result.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
        await result.body?.cancel();
        throw new Error('Unexpected streetscape response type');
      }
      return result;
    } });
  const features = new Map<string, FranceStreetFeature>();
  const reasons: string[] = [];
  const responseTimestamps: string[] = [];
  let received = 0, invalid = 0, remaining = MAX_COORDINATES, done = false;
  let matched: number | null = null;
  let failed = false;
  try {
    for (let i = 0; i < pageLimit; i++) {
      caller?.throwIfAborted();
      const payload = hit?.pages[i] ?? await client.get(requestUrl(received));
      const page = kind === 'tree' ? parseTreePage(payload) : parseFranceWfsPage(payload, VECTORS_PAGE_SIZE);
      if (matched !== null && page.matched !== matched) throw new Error('Streetscape match count changed during pagination');
      if (page.timestamp) responseTimestamps.push(page.timestamp);
      received += page.features.length;
      matched = page.matched;
      pages.push(payload);
      if (matched !== null && (received > matched || received < matched && !page.features.length)) {
        throw new Error('Inconsistent streetscape page count');
      }
      for (const value of page.features) {
        try {
          const result = kind === 'tree'
            ? { feature: treeFeature(value, bounds, crs, source.id), coordinates: 1 }
            : vectorFeature(kind, value, source.id);
          if (!result?.feature) continue;
          if (features.has(result.feature.id)) { invalid++; continue; }
          remaining -= result.coordinates;
          if (remaining < 0) break;
          features.set(result.feature.id, result.feature);
        } catch {
          invalid++;
        }
      }
      if (remaining < 0) { reasons.push('Streetscape coordinate budget reached.'); break; }
      done = matched === received || (matched === null && !page.features.length);
      if (done) break;
    }
    if (!done && !reasons.length) reasons.push('Streetscape page limit reached.');
  } catch (err) {
    caller?.throwIfAborted();
    failed = true;
    reasons.push(err instanceof Error ? err.message.slice(0, 300) : 'Streetscape source unavailable.');
  }
  if (allowCache && !hit && !failed && !invalid) cache.write(key, pages, Date.now());
  if (invalid) reasons.push(`${invalid} malformed or duplicate source features were omitted.`);
  if (kind === 'tree') reasons.push('The municipal inventory covers part of the managed tree stock and can lag actual site conditions.');
  else if (done && !received) reasons.push('The source returned no features for this layer.');
  const status = reasons.length ? 'partial' : 'complete';
  const attribution = creditLastUpdate(source.attribution, [...features.values()].map(feature => feature.properties.dateModification));
  return { kind, source: { ...source, attribution }, features: [...features.values()], received, matched, invalid, responseTimestamps, cacheHit: Boolean(hit),
    fallback: features.size ? 'retain-primary' : 'missing-layer',
    coverage: { status, requestedExtent: bounds, receivedExtent: status === 'complete' ? bounds : null, reasons },
    transport: { requests: client.stats.requests, bytes: client.stats.bytes },
  };
}

/** Visual streetscape inputs. Outside Paris the result has no tree layer. Missing layers or tree heights do not imply physical absence or an occluder. */
export async function fetchFranceStreetscape(options: FranceStreetscapeOptions): Promise<FranceStreetscapeResult> {
  options.signal?.throwIfAborted();
  const bounds: ContextBounds = [...options.bounds];
  const crs = await resolveFranceBounds(bounds);
  const kinds = new Set<FranceStreetKind>(options.layers ?? ['road', 'water', 'tree']);
  if (!kinds.size || [...kinds].some(kind => !Object.hasOwn(FRANCE_STREETSCAPE_SOURCES, kind))) {
    throw new RangeError('Expected road, water and/or tree');
  }
  if (!hasParisTrees(bounds)) kinds.delete('tree');
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(options.signal ? [options.signal] : [])]);
  const layers = await Promise.all([...kinds].map(kind => readLayer(kind, bounds, crs, signal, options.fetch ?? globalThis.fetch, !options.fetch && options.cache !== 'bypass', options.signal)));
  options.signal?.throwIfAborted();
  return { frame: { ...FRANCE_FRAME }, layers };
}
