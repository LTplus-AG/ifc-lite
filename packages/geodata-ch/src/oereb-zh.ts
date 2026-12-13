/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Land-use zone and noise sensitivity level at a point in the canton of
 * Zurich, from the canton's ÖREB cadastre WFS (GIS-ZH).
 *
 * Checked live on 2026-12-13: `ms:nutzungsplanung` and
 * `ms:laermempfindlichkeitsstufen` answer WFS 2.0.0 GetFeature with
 * `OUTPUTFORMAT=geojson` in EPSG:2056. Fields the record leaves empty are
 * absent from the GeoJSON, not `null`. The BBOX filter matches by envelope,
 * so each returned feature is tested against the point here.
 *
 * Only what the cadastre records is returned. There are no per-zone default
 * heights, storeys or ratios: a limit the municipality did not record is
 * absent. This is the cadastre's data, not a legally binding extract; the
 * extract (`oerebExtract`) is.
 */

import { attributionFor } from './attribution.js';
import type { Geometry, MultiPolygonGeometry, PolygonGeometry, Position, Sourced } from './contracts.js';
import type { HttpClient } from './http.js';
import { query } from './http.js';
import { assertLv95Point, LV95, pointInArea } from './lv95.js';

const ZH_OEREB_WFS = 'https://maps.zh.ch/wfs/OerebKatasterZHWFS';
const ZONE_LAYER = 'ms:nutzungsplanung';
const NOISE_LAYER = 'ms:laermempfindlichkeitsstufen';
/** Half the side of the query box around the point, in metres. */
const QUERY_HALF_SIDE = 0.5;
/**
 * Features asked for per layer (WFS `COUNT`). GIS-ZH leaves `numberMatched` out of a capped answer
 * (checked 2026-12-13), so a full page without it is treated as possibly cut short.
 */
const MAX_FEATURES = 100;

type AreaGeometry = PolygonGeometry | MultiPolygonGeometry;

/**
 * Limits the municipality recorded for the zone, verbatim; absent when the
 * field is empty. A 0 is passed through as recorded, but the cadastre also
 * stores 0 where a zone sets no value (`wohnanteil_min` 0 in Zürich's
 * Kernzone, `untergeschosse_max` 0 in its W4), so read 0 as "0 or not set"
 * and check the municipality's building and zoning regulations.
 */
export interface ZurichZoneLimits {
  /** `vollgeschosse_max`. */
  maxFullStoreys?: number;
  /** `dachgeschosse_max`. */
  maxAtticStoreys?: number;
  /** `untergeschosse_max`. */
  maxBasementStoreys?: number;
  /** `attikageschosse`. */
  setBackStoreys?: number;
  /** `ausnuetzungsziffer_max`, in percent (120 = 1.2). */
  maxFloorAreaRatioPercent?: number;
  /** `ueberbauungsziffer_max`, in percent. */
  maxSiteCoveragePercent?: number;
  /** `baumassenziffer_max`, m³ per m² of site. */
  maxBuildingVolumeRatio?: number;
  /** `freiflaechenziffer_min`, in percent. */
  minOpenSpacePercent?: number;
  /** `gruenflaechenziffer_min`, in percent. */
  minGreenSpacePercent?: number;
  /** `gebaeudehoehe_max`, metres. */
  maxBuildingHeight?: number;
  /** `gesamthoehe`, metres. */
  totalHeight?: number;
  /** `firsthoehe_max`, metres. */
  maxRidgeHeight?: number;
  /** `fassadenhoehe`, metres. */
  facadeHeight?: number;
  /** `wohnanteil_min`, in percent. */
  minResidentialSharePercent?: number;
  /** `wohnanteil_max`, in percent. */
  maxResidentialSharePercent?: number;
}

const LIMIT_FIELDS: Record<keyof ZurichZoneLimits, string> = {
  maxFullStoreys: 'vollgeschosse_max',
  maxAtticStoreys: 'dachgeschosse_max',
  maxBasementStoreys: 'untergeschosse_max',
  setBackStoreys: 'attikageschosse',
  maxFloorAreaRatioPercent: 'ausnuetzungsziffer_max',
  maxSiteCoveragePercent: 'ueberbauungsziffer_max',
  maxBuildingVolumeRatio: 'baumassenziffer_max',
  minOpenSpacePercent: 'freiflaechenziffer_min',
  minGreenSpacePercent: 'gruenflaechenziffer_min',
  maxBuildingHeight: 'gebaeudehoehe_max',
  totalHeight: 'gesamthoehe',
  maxRidgeHeight: 'firsthoehe_max',
  facadeHeight: 'fassadenhoehe',
  minResidentialSharePercent: 'wohnanteil_min',
  maxResidentialSharePercent: 'wohnanteil_max',
};

export interface ZurichZone {
  /** `identifikator`, else `objid`. */
  id: string | null;
  /** `thema`, e.g. `GN_Zonenflaeche` (base zoning). */
  theme: string | null;
  /** The municipality's zone: abbreviation (`W4`), name, description. */
  code: string | null;
  name: string | null;
  description: string | null;
  /** The canton's harmonised zone type (`C1104`, "Wohnzonen 4 Vollgeschosse"). */
  cantonalCode: string | null;
  cantonalName: string | null;
  /** `rechtsstatus`, e.g. `inKraft`. */
  legalStatus: string | null;
  /** `publiziertab`, ISO date. */
  publishedFrom: string | null;
  municipality: string | null;
  bfsNumber: number | null;
  limits: ZurichZoneLimits;
  geometry: AreaGeometry | null;
  /** Every field of the record, as the service returned it. */
  properties: Record<string, unknown>;
}

export interface ZurichNoiseSensitivity {
  id: string | null;
  /** `typ_code`, e.g. `ES_III`. */
  level: string | null;
  /** `typ_bezeichnung`, e.g. "Empfindlichkeitsstufe III". */
  name: string | null;
  /** `aufgestuft`: whether the level was raised (`ja` / `nein`). */
  upgraded: string | null;
  legalStatus: string | null;
  municipality: string | null;
  geometry: AreaGeometry | null;
  properties: Record<string, unknown>;
}

/**
 * What the Zurich ÖREB cadastre records at a point. Both lists empty with
 * both `untestedFeatures` counts 0 means it has no zone there, which includes
 * every point outside the canton.
 */
export interface ZurichZoningAtPoint extends Sourced {
  crs: 'EPSG:2056';
  zones: ZurichZone[];
  noiseSensitivity: ZurichNoiseSensitivity[];
  /** The GetFeature URLs that were read. */
  requestUrls: string[];
  /**
   * Per list, features that could not be tested against the point and are not in the list: no
   * Polygon/MultiPolygon geometry, or none that contains the point while some member is empty or broken.
   */
  untestedFeatures: { zones: number; noiseSensitivity: number };
}

/** A WFS feature that holds the point, as the mappers read it. */
interface Hit {
  props: Record<string, unknown>;
  geometry: AreaGeometry | null;
}

interface WfsFeature {
  properties?: Record<string, unknown> | null;
  geometry?: Geometry | null;
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** A ring as usable data: `ok`, `flat` (finite but zero area, so it holds nothing), or `broken`. */
function ringState(r: unknown): 'ok' | 'flat' | 'broken' {
  if (!Array.isArray(r) || !r.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) return 'broken';
  if (r.length < 3) return 'broken';
  // Shoelace area relative to the first vertex, so LV95 magnitudes cancel before rounding.
  const [x0, y0] = r[0];
  let twice = 0;
  for (let i = 1; i + 1 < r.length; i++) twice += (r[i][0] - x0) * (r[i + 1][1] - y0) - (r[i + 1][0] - x0) * (r[i][1] - y0);
  return Math.abs(twice) / 2 < 1e-9 ? 'flat' : 'ok';
}

/**
 * Whether one polygon member holds the point: `unknown` when its shell is not a usable ring, or the point
 * is inside the shell and a hole is broken (it might lie in that hole). Holes with no area are ignored.
 */
function memberHolds(rings: unknown, x: number, y: number): 'hit' | 'miss' | 'unknown' {
  if (!Array.isArray(rings) || rings.length === 0 || ringState(rings[0]) !== 'ok') return 'unknown';
  const shell = rings[0] as Position[];
  if (!pointInArea(x, y, { type: 'Polygon', coordinates: [shell] })) return 'miss';
  const holes = rings.slice(1);
  if (holes.some((h) => ringState(h) === 'broken')) return 'unknown';
  const usable = holes.filter((h) => ringState(h) === 'ok') as Position[][];
  return pointInArea(x, y, { type: 'Polygon', coordinates: [shell, ...usable] }) ? 'hit' : 'miss';
}

/**
 * Whether a WFS feature holds the point: a hit when any member does, `unknown` when none does but one could
 * not be tested (or the geometry is not a Polygon/MultiPolygon at all), else a miss.
 */
function featureHolds(g: Geometry | null | undefined, x: number, y: number): 'hit' | 'miss' | 'unknown' {
  const members = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : null;
  if (!Array.isArray(members) || members.length === 0) return 'unknown';
  const results = members.map((m) => memberHolds(m, x, y));
  return results.includes('hit') ? 'hit' : results.includes('unknown') ? 'unknown' : 'miss';
}

function zurichWfsUrl(typeName: string, x: number, y: number): string {
  const d = QUERY_HALF_SIDE;
  return `${ZH_OEREB_WFS}?${query({
    SERVICE: 'WFS',
    VERSION: '2.0.0',
    REQUEST: 'GetFeature',
    TYPENAMES: typeName,
    SRSNAME: 'EPSG:2056',
    BBOX: `${x - d},${y - d},${x + d},${y + d},EPSG:2056`,
    OUTPUTFORMAT: 'geojson',
    COUNT: String(MAX_FEATURES),
  })}`;
}

async function featuresAt(http: HttpClient, typeName: string, x: number, y: number, signal?: AbortSignal) {
  const url = zurichWfsUrl(typeName, x, y);
  const body = await http.getJson<{ features?: Array<WfsFeature | null>; numberMatched?: unknown } | null>(url, { signal });
  const features = body?.features;
  if (!Array.isArray(features)) throw new Error(`${typeName}: the WFS answer has no "features" array (${url})`);
  const matched = num(body?.numberMatched);
  if (matched !== undefined && matched > features.length) {
    throw new Error(`${typeName}: the WFS matched ${matched} features but returned ${features.length} (${url})`);
  }
  if (matched === undefined && features.length >= MAX_FEATURES) {
    throw new Error(`${typeName}: the WFS returned ${features.length} features, the most asked for, without numberMatched; more may exist (${url})`);
  }
  const all = features.map((f) => ({ props: f?.properties ?? {}, geometry: f?.geometry, holds: featureHolds(f?.geometry, x, y) }));
  // A hit keeps the geometry the service returned, whole.
  const hits = all.filter((f) => f.holds === 'hit').map(({ props, geometry }) => ({ props, geometry: geometry as AreaGeometry }));
  return { url, hits, untested: all.filter((f) => f.holds === 'unknown').length };
}

function toZone({ props: p, geometry }: Hit): ZurichZone {
  const limits: ZurichZoneLimits = {};
  for (const [key, field] of Object.entries(LIMIT_FIELDS) as Array<[keyof ZurichZoneLimits, string]>) {
    const v = num(p[field]);
    if (v !== undefined) limits[key] = v;
  }
  return {
    id: text(p.identifikator) ?? text(p.objid),
    theme: text(p.thema),
    code: text(p.typ_gde_abkuerzung),
    name: text(p.typ_gde_bezeichnung),
    description: text(p.typ_gde_beschreibung),
    cantonalCode: text(p.typ_zh_code),
    cantonalName: text(p.typ_zh_bezeichnung),
    legalStatus: text(p.rechtsstatus),
    publishedFrom: text(p.publiziertab),
    municipality: text(p.gemeindename),
    bfsNumber: num(p.bfsnr) ?? null,
    limits,
    geometry,
    properties: p,
  };
}

function toNoise({ props: p, geometry }: Hit): ZurichNoiseSensitivity {
  return {
    id: text(p.identifikator) ?? text(p.objid),
    level: text(p.typ_code),
    name: text(p.typ_bezeichnung),
    upgraded: text(p.aufgestuft),
    legalStatus: text(p.rechtsstatus),
    municipality: text(p.gemeindename),
    geometry,
    properties: p,
  };
}

export async function zurichZoningAtPoint(
  http: HttpClient,
  x: number,
  y: number,
  options: { signal?: AbortSignal } = {},
): Promise<ZurichZoningAtPoint> {
  assertLv95Point(x, y);
  const [zones, noise] = await Promise.all([
    featuresAt(http, ZONE_LAYER, x, y, options.signal),
    featuresAt(http, NOISE_LAYER, x, y, options.signal),
  ]);
  return {
    zones: zones.hits.map(toZone),
    noiseSensitivity: noise.hits.map(toNoise),
    requestUrls: [zones.url, noise.url],
    untestedFeatures: { zones: zones.untested, noiseSensitivity: noise.untested },
    crs: LV95,
    attribution: [attributionFor('oerebZh')],
  };
}
