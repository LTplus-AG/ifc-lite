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
 */

import { attributionFor } from './attribution.js';
import type { Geometry, MultiPolygonGeometry, PolygonGeometry, Sourced } from './contracts.js';
import type { HttpClient } from './http.js';
import { query } from './http.js';
import { assertLv95Point, LV95, pointInArea, ringArea } from './lv95.js';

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
/** How a GeoJSON `crs` may name EPSG:2056; GIS-ZH sends the URN (checked 2026-12-13). */
const EPSG_2056_NAMES = new Set([LV95, 'urn:ogc:def:crs:EPSG::2056']);

type AreaGeometry = PolygonGeometry | MultiPolygonGeometry;

/**
 * Limits the municipality recorded for the zone, verbatim; absent when the
 * field is empty. A 0 is passed through as recorded, but the cadastre also
 * stores 0 where a zone sets no value (`wohnanteil_min` 0 in Zürich's
 * Kernzone, `untergeschosse_max` 0 in its W4), so read 0 as "0 or not set"
 * and check the municipality's building and zoning regulations. Every
 * storey, ratio, height and share limit of the layer's schema (WFS
 * DescribeFeatureType, read 2026-12-13) is typed; `properties` keeps all fields.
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
  /** `ausnuetzungsziffer_min`, in percent. */
  minFloorAreaRatioPercent?: number;
  /** `ausnuetzungsziffer_max`, in percent (120 = 1.2). */
  maxFloorAreaRatioPercent?: number;
  /** `ueberbauungsziffer_min`, in percent. */
  minSiteCoveragePercent?: number;
  /** `ueberbauungsziffer_max`, in percent. */
  maxSiteCoveragePercent?: number;
  /** `baumassenziffer_min`, m³ per m² of site. */
  minBuildingVolumeRatio?: number;
  /** `baumassenziffer_max`, m³ per m² of site. */
  maxBuildingVolumeRatio?: number;
  /** `freiflaechenziffer_min`, in percent. */
  minOpenSpacePercent?: number;
  /** `gruenflaechenziffer_min`, in percent. */
  minGreenSpacePercent?: number;
  /** `gruenflaechenziffer_max`, in percent. */
  maxGreenSpacePercent?: number;
  /** `gebaeudehoehe_max`, metres. */
  maxBuildingHeight?: number;
  /** `gesamthoehe`, metres. */
  totalHeight?: number;
  /** `firsthoehe_max`, metres. */
  maxRidgeHeight?: number;
  /** `fassadenhoehe`, metres. */
  facadeHeight?: number;
  /** `fassadenhoehe_traufseitig`, metres, on the eaves side. */
  eavesFacadeHeight?: number;
  /** `fassadenhoehe_giebelseitig`, metres, on the gable side. */
  gableFacadeHeight?: number;
  /** `wohnanteil_min`, in percent. */
  minResidentialSharePercent?: number;
  /** `wohnanteil_max`, in percent. */
  maxResidentialSharePercent?: number;
  /** `gewerbeanteil_min`, in percent. */
  minCommercialSharePercent?: number;
  /** `gewerbeanteil_max`, in percent. */
  maxCommercialSharePercent?: number;
}

const LIMIT_FIELDS: Record<keyof ZurichZoneLimits, string> = {
  maxFullStoreys: 'vollgeschosse_max',
  maxAtticStoreys: 'dachgeschosse_max',
  maxBasementStoreys: 'untergeschosse_max',
  setBackStoreys: 'attikageschosse',
  minFloorAreaRatioPercent: 'ausnuetzungsziffer_min',
  maxFloorAreaRatioPercent: 'ausnuetzungsziffer_max',
  minSiteCoveragePercent: 'ueberbauungsziffer_min',
  maxSiteCoveragePercent: 'ueberbauungsziffer_max',
  minBuildingVolumeRatio: 'baumassenziffer_min',
  maxBuildingVolumeRatio: 'baumassenziffer_max',
  minOpenSpacePercent: 'freiflaechenziffer_min',
  minGreenSpacePercent: 'gruenflaechenziffer_min',
  maxGreenSpacePercent: 'gruenflaechenziffer_max',
  maxBuildingHeight: 'gebaeudehoehe_max',
  totalHeight: 'gesamthoehe',
  maxRidgeHeight: 'firsthoehe_max',
  facadeHeight: 'fassadenhoehe',
  eavesFacadeHeight: 'fassadenhoehe_traufseitig',
  gableFacadeHeight: 'fassadenhoehe_giebelseitig',
  minResidentialSharePercent: 'wohnanteil_min',
  maxResidentialSharePercent: 'wohnanteil_max',
  minCommercialSharePercent: 'gewerbeanteil_min',
  maxCommercialSharePercent: 'gewerbeanteil_max',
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
  /** As the service returned it. */
  geometry: AreaGeometry;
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
  /** As the service returned it. */
  geometry: AreaGeometry;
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
   * Polygon/MultiPolygon geometry, a non-finite position, or a ring that encloses no area.
   */
  untestedFeatures: { zones: number; noiseSensitivity: number };
}

/** A WFS feature that holds the point, as the mappers read it. */
interface Hit {
  props: Record<string, unknown>;
  geometry: AreaGeometry;
}

interface WfsFeature {
  properties?: Record<string, unknown> | null;
  geometry?: Geometry | null;
}

interface WfsAnswer {
  features?: Array<WfsFeature | null>;
  numberMatched?: unknown;
  crs?: { type?: unknown; properties?: { name?: unknown } } | null;
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** Below this a ring encloses nothing (m²): too few points, or all on one line. */
const MIN_RING_AREA = 1e-6;

/** A ring that can enclose a point: finite positions around more than `MIN_RING_AREA`. */
function isRing(r: unknown): boolean {
  return Array.isArray(r) && r.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) && ringArea(r) > MIN_RING_AREA;
}

/** Polygon or MultiPolygon geometry whose every ring can be tested; anything else is untested as a whole. */
function areaGeometry(g: Geometry | null | undefined): AreaGeometry | null {
  const members = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : null;
  const ok = Array.isArray(members) && members.length > 0 && members.every((m) => Array.isArray(m) && m.length > 0 && m.every(isRing));
  return ok ? (g as AreaGeometry) : null;
}

async function featuresAt(http: HttpClient, typeName: string, x: number, y: number, signal?: AbortSignal) {
  const d = QUERY_HALF_SIDE;
  const url = `${ZH_OEREB_WFS}?${query({
    SERVICE: 'WFS',
    VERSION: '2.0.0',
    REQUEST: 'GetFeature',
    TYPENAMES: typeName,
    SRSNAME: 'EPSG:2056',
    BBOX: `${x - d},${y - d},${x + d},${y + d},EPSG:2056`,
    OUTPUTFORMAT: 'geojson',
    COUNT: String(MAX_FEATURES),
  })}`;
  const body = await http.getJson<WfsAnswer | null>(url, { signal });
  const features = body?.features;
  if (!Array.isArray(features)) throw new Error(`${typeName}: the WFS answer has no "features" array (${url})`);
  // Any declared CRS but EPSG:2056 (another name, or a linked one) would make every point test wrong.
  const crs = body?.crs;
  const crsName = crs?.properties?.name;
  if (crs != null && !(crs.type === 'name' && typeof crsName === 'string' && EPSG_2056_NAMES.has(crsName))) {
    throw new Error(`${typeName}: the WFS declared a CRS other than ${LV95}: ${JSON.stringify(crs).slice(0, 200)} (${url})`);
  }
  const matched = num(body?.numberMatched);
  // Fewer features than matched is a cut-off answer; more is one that contradicts itself.
  if (matched !== undefined && matched !== features.length) {
    throw new Error(`${typeName}: the WFS matched ${matched} features but returned ${features.length} (${url})`);
  }
  if (matched === undefined && features.length >= MAX_FEATURES) {
    throw new Error(`${typeName}: the WFS returned ${features.length} features, the most asked for, without numberMatched; more may exist (${url})`);
  }
  const all = features.map((f) => ({ props: f?.properties ?? {}, geometry: areaGeometry(f?.geometry) }));
  const hits = all.flatMap(({ props, geometry }) => (geometry && pointInArea(x, y, geometry) ? [{ props, geometry }] : []));
  return { url, hits, untested: all.filter((f) => f.geometry === null).length };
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
