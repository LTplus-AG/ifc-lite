/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds, ContextDatasetDescriptor } from '../../catalog/types.js';
import type { CityModelSource } from '../../city-model.js';

export const PRAGUE_CRS = 'EPSG:5514';
export const PRAGUE_VERTICAL_CRS = 'EPSG:8357';
export const PRAGUE_CATALOG_HOST = 'iprpraha.maps.arcgis.com';
export const PRAGUE_DATA_HOST = 'www.arcgis.com';
export const PRAGUE_DOWNLOAD_CAPABILITY = 'prague-download-transport';
export const PRAGUE_LICENCE_URL = 'https://geoportalpraha.cz/en/data-and-services/open-data';
export const PRAGUE_LOD2_CATALOG_URL =
  'https://geoportalpraha.cz/en/data-and-services/7e6316e95cfe4f36ae06bbfb687bf34b';
export const PRAGUE_DTM_CATALOG_URL =
  'https://geoportalpraha.cz/en/data-and-services/4e61cff9fad14031868f60e12d2a06ac';
export const PRAGUE_LOD2_METADATA_URL =
  'https://iprpraha.maps.arcgis.com/sharing/rest/content/items/7e6316e95cfe4f36ae06bbfb687bf34b/info/metadata/metadata.xml';
export const PRAGUE_DTM_METADATA_URL =
  'https://iprpraha.maps.arcgis.com/sharing/rest/content/items/4e61cff9fad14031868f60e12d2a06ac/info/metadata/metadata.xml';

/** Envelope of all 132 published IPR Praha SM5 GML sheets in S-JTSK / Krovak East North (EPSG:5514) metres. */
export const PRAGUE_NATIVE_BOUNDS: ContextBounds = [-757_500, -1_060_000, -722_500, -1_034_000];
export const PRAGUE_WGS84_BOUNDS: ContextBounds = [14.2004, 49.9180, 14.7340, 50.1924];

export const SM5_SHEET_WIDTH = 2500;
export const SM5_SHEET_HEIGHT = 2000;

const METADATA_PATH_RE = /^\/sharing\/rest\/content\/items\/[a-f0-9]{32}\/info\/metadata\/metadata\.xml$/;
const DATA_PATH_RE = /^\/sharing\/rest\/content\/items\/[a-f0-9]{32}\/data$/;

/**
 * Validate that a Prague request URL is in canonical HTTPS form (no whitespace, explicit port,
 * userinfo, backslashes, or query/hash) and matches the exact pinned host and path template.
 */
export function assertPinnedPragueUrl(url: string, kind: 'metadata' | 'data'): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid Prague request URL: ${url}`);
  }
  if (parsed.origin + parsed.pathname !== url || parsed.protocol !== 'https:' || parsed.port !== ''
    || parsed.username !== '' || parsed.password !== ''
    || parsed.search !== '' || parsed.hash !== '') {
    throw new Error(`Prague ${kind} URL must be a canonical HTTPS URL without port, userinfo, or query`);
  }
  if (kind === 'metadata') {
    if (parsed.hostname !== PRAGUE_CATALOG_HOST || !METADATA_PATH_RE.test(parsed.pathname)) {
      throw new Error(`Prague metadata URL "${url}" points outside pinned IPR ArcGIS metadata endpoint`);
    }
    return;
  }
  if (parsed.hostname !== PRAGUE_DATA_HOST || !DATA_PATH_RE.test(parsed.pathname)) {
    throw new Error(`Prague sheet URL "${url}" points outside pinned ArcGIS item data endpoint`);
  }
}

/**
 * Czech SM5 1:5000 base blocks (25 km × 20 km each, subdivided 10 × 10 into 2.5 km × 2.0 km sheets).
 * Each entry records the NE corner `(east, north)` in EPSG:5514 metres; sheet `<Block>_<a>-<b>`
 * covers `[east - (a + 1) * 2500, north - (b + 1) * 2000, east - a * 2500, north - b * 2000]`.
 */
const SM5_BLOCKS: ReadonlyArray<readonly [string, number, number]> = [
  ['Cbro', -700_000, -1_040_000],
  ['Prah', -725_000, -1_040_000],
  ['Bero', -750_000, -1_040_000],
  ['Krav', -725_000, -1_020_000],
  ['Klad', -750_000, -1_020_000],
];

const SM5_BLOCK_MAP = new Map<string, readonly [number, number]>(
  SM5_BLOCKS.map(([name, east, north]) => [name, [east, north]]),
);

export interface PragueSheetEntry {
  /** Normalized SM5 sheet key, e.g. `Prah_3-6`. */
  readonly sheet: string;
  /** Published IPR resource name, e.g. `BD3_Prah_3-6` or `TER_Prah_3-6_gml`. */
  readonly name: string;
  readonly url: string;
  /** Exact declared byte size from `<appProfile>`, or `null` if absent. */
  readonly declaredBytes: number | null;
  /** Exact 2,500 m × 2,000 m sheet extent in EPSG:5514 metres. */
  readonly bounds: ContextBounds;
}

/** Resolve an SM5 sheet key (`Prah_3-6`, `Bero_0-2`, …) to its exact EPSG:5514 bounds, or `null` if unknown. */
export function sm5SheetBounds(sheet: string): ContextBounds | null {
  const match = /^(Bero|Cbro|Klad|Krav|Prah)_([0-9])-([0-9])$/.exec(sheet);
  if (!match) return null;
  const origin = SM5_BLOCK_MAP.get(match[1]);
  if (!origin) return null;
  const a = Number(match[2]);
  const b = Number(match[3]);
  const east = origin[0] - a * SM5_SHEET_WIDTH;
  const north = origin[1] - b * SM5_SHEET_HEIGHT;
  return [east - SM5_SHEET_WIDTH, north - SM5_SHEET_HEIGHT, east, north];
}

/** Compute all SM5 1:5000 sheet keys whose 2.5 km × 2.0 km tile intersects `bounds` in EPSG:5514 metres. */
export function sm5SheetsForBounds(bounds: ContextBounds): string[] {
  const [w, s, e, n] = bounds;
  const sheets: string[] = [];
  for (const [block, originEast, originNorth] of SM5_BLOCKS) {
    const blockWest = originEast - 10 * SM5_SHEET_WIDTH;
    const blockSouth = originNorth - 10 * SM5_SHEET_HEIGHT;
    if (e <= blockWest || w >= originEast || n <= blockSouth || s >= originNorth) continue;
    const minA = Math.max(0, Math.floor((originEast - e) / SM5_SHEET_WIDTH));
    const maxA = Math.min(9, Math.floor((originEast - w - 1e-6) / SM5_SHEET_WIDTH));
    const minB = Math.max(0, Math.floor((originNorth - n) / SM5_SHEET_HEIGHT));
    const maxB = Math.min(9, Math.floor((originNorth - s - 1e-6) / SM5_SHEET_HEIGHT));
    for (let a = minA; a <= maxA; a++) {
      for (let b = minB; b <= maxB; b++) {
        sheets.push(`${block}_${a}-${b}`);
      }
    }
  }
  return sheets.sort();
}

function extractTagText(block: string, tag: string): string | null {
  const match = new RegExp(`<${tag}\\b[^>]*>([^<]*)</${tag}>`).exec(block);
  return match ? match[1].trim() : null;
}

/**
 * Parse an IPR Praha ISO-19139 `metadata.xml` catalog into verified GML sheet entries.
 * Only accepts `orDesc === 'GML'` records whose `linkage` passes strict ArcGIS data-endpoint pinning,
 * and rejects duplicate GML entries for the same SM5 sheet.
 */
export function parseIprMetadataCatalog(xml: string, kind: 'buildings' | 'terrain'): Map<string, PragueSheetEntry> {
  if (/<!DOCTYPE/i.test(xml)) throw new Error('Prague metadata catalog contains forbidden DTD');
  const namePattern = kind === 'buildings' ? /^BD3_([A-Za-z]+_[0-9]-[0-9])$/ : /^TER_([A-Za-z]+_[0-9]-[0-9])_gml$/;
  const entries = new Map<string, PragueSheetEntry>();
  const blocks = xml.matchAll(/<onLineSrc\b[^>]*>([\s\S]*?)<\/onLineSrc>/g);
  for (const [, block] of blocks) {
    if (extractTagText(block, 'orDesc') !== 'GML') continue;
    const name = extractTagText(block, 'orName');
    const url = extractTagText(block, 'linkage');
    if (!name || !url) continue;
    const sheetMatch = namePattern.exec(name);
    if (!sheetMatch) continue;
    const sheet = sheetMatch[1];
    const bounds = sm5SheetBounds(sheet);
    if (!bounds) continue;
    assertPinnedPragueUrl(url, 'data');
    if (entries.has(sheet)) {
      throw new Error(`Prague catalog contains duplicate GML entry for sheet ${sheet}`);
    }
    const rawSize = extractTagText(block, 'appProfile');
    const parsedSize = rawSize !== null ? Number(rawSize) : NaN;
    const declaredBytes = Number.isSafeInteger(parsedSize) && parsedSize > 0 ? parsedSize : null;
    entries.set(sheet, { sheet, name, url, declaredBytes, bounds });
  }
  return entries;
}

/**
 * Sheet data downloads on `www.arcgis.com/sharing/rest/content/items/<id>/data` issue HTTP 302
 * redirects on GET (refused by `redirect: 'error'`) and omit `Range` from `Access-Control-Allow-Headers`
 * on OPTIONS preflight, so both datasets stay `degraded` and require `prague-download-transport`
 * (same precedent as Vienna's `vienna-download-transport` and Montréal's `montreal-download-transport`).
 */
function dataset(
  datasetId: string,
  layer: 'buildings' | 'terrain',
  metadataUrl: string,
  geometry: string,
  restrictions: string[],
): ContextDatasetDescriptor {
  return {
    providerId: 'ipr-praha',
    datasetId,
    adapterId: datasetId,
    adapterRevision: '1',
    sourceRevision: 'ipr-praha-sm5-live',
    release: null,
    layers: [layer],
    coverage: { bounds: [PRAGUE_WGS84_BOUNDS], confidence: 'hint' },
    status: 'degraded',
    health: 'unknown',
    requiredCapabilities: [layer === 'terrain' ? 'height-grid' : 'citygml-2.0', PRAGUE_DOWNLOAD_CAPABILITY],
    frame: {
      crs: PRAGUE_CRS,
      verticalCrs: PRAGUE_VERTICAL_CRS,
      horizontalUnitToMetres: 1,
      verticalUnitToMetres: 1,
      axes: ['east', 'north', 'up'],
    },
    attribution: [{
      datasetId,
      text: 'data base © IPR Praha',
      licence: 'CC BY 4.0',
      termsUrl: PRAGUE_LICENCE_URL,
      restrictions,
      termsVerifiedOn: '2026-12-31',
    }],
    policyId: 'cc-by-4.0-ipr-praha',
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    endpoint: {
      urls: [metadataUrl],
      hosts: [PRAGUE_CATALOG_HOST, PRAGUE_DATA_HOST],
      credentialScope: null,
    },
    quality: { geometry, placement: 'declared', acquiredOn: null },
    priority: 100,
    expectedWork: layer === 'terrain' ? 2 : 4,
  };
}

export const PRAGUE_LOD2_DATASET = dataset(
  'prague-lod2',
  'buildings',
  PRAGUE_LOD2_METADATA_URL,
  'Official IPR Praha photogrammetric 3D buildings (CityGML 2.0 lod3MultiSurface pitched roofs, 128 SM5 sheets)',
  [
    'Required credit: "data base © IPR Praha" under CC BY 4.0; AOI-filtered CityGML 2.0 building members.',
    'Photogrammetric model (>=0.5 m stated accuracy; lod3 tag does not guarantee full LoD3 detail); S-JTSK (EPSG:5514) / statutory Bpv (EPSG:8357) heights unchanged (BD3 XML declares srsName="unknown").',
  ],
);

export const PRAGUE_DTM_DATASET = dataset(
  'prague-dtm',
  'terrain',
  PRAGUE_DTM_METADATA_URL,
  'Official IPR Praha bare-earth LiDAR TIN sampled onto a regular Bpv height grid (1 m spacing up to 199 m, stepped beyond; 132 SM5 sheets)',
  [
    'Required credit: "data base © IPR Praha" under CC BY 4.0; interpolated from bare-earth CityGML 2.0 TINRelief.',
    'LiDAR bare-earth DTM (~40 pts/m2 source density); S-JTSK (EPSG:5514) / statutory Bpv (EPSG:8357) heights unchanged (TER XML declares horizontal EPSG:5514 only).',
  ],
);

export function pragueSource(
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
