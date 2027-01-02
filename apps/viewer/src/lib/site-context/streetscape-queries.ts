/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which municipal and national services the 2D site plan asks, and for which area. */

import { nearCountry, WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import proj4 from 'proj4';
import type { EpsgIndex } from '@/hooks/useEpsgIndex';
import { requestCell } from './request-boxes';
import type { StreetscapeArea, StreetscapeBounds, StreetscapeQuery, StreetscapeWorkerRequest } from './streetscape-plan';

/** Every projected reader admits 1 km a side, and a grid cell takes up to 125 m of it. */
const PROJECTED_RADIUS = 430;

/** Half the widest WGS84 box each reader admits (500 m a side, Vienna 0.014° x 0.009°), less room for rounding. */
const WGS84_REACH = { berlin: 245, osm: 245, vienna: 495 } as const;

/**
 * `frame` is what the service takes its box in. A national service also names its country, because its catalogue box reaches into the neighbouring
 * ones; a city's own box is enough.
 */
const SERVICES = [
  { adapterId: 'pdok-bag-footprints-v1', provider: 'bag', frame: 'metres', country: 'NL' },
  { adapterId: 'bgt-context-v1', provider: 'bgt', frame: 'metres', country: 'NL' },
  { adapterId: 'helsinki-v1', provider: 'helsinki', frame: 'metres' },
  { adapterId: 'ign-france-v1', provider: 'france', frame: 'metres', country: 'FR' },
  { adapterId: 'berlin-dgm1', provider: 'berlin', frame: 'degrees' },
  { adapterId: 'stadt-wien-baumkataster-v1', provider: 'vienna', frame: 'degrees' },
] as const;

/**
 * A WGS84 box centred on the middle of the site's grid cell, so that it depends on the cell alone, and
 * wide enough for the radius from anywhere in the cell where the reader allows it.
 */
export function streetscapeArea(
  [west, south, east, north]: StreetscapeBounds, radius: number, provider: keyof typeof WGS84_REACH,
): StreetscapeArea {
  const lon = (west + east) / 2, lat = (south + north) / 2;
  const metresPerDegree = 111_320, metresPerLongitude = metresPerDegree * Math.cos((lat * Math.PI) / 180);
  const halfCell = Math.max((north - south) * metresPerDegree, (east - west) * metresPerLongitude) / 2;
  const reach = Math.min(radius + halfCell, WGS84_REACH[provider]);
  const dLon = reach / metresPerLongitude, dLat = reach / metresPerDegree;
  const bounds: StreetscapeBounds = [Math.max(-180, lon - dLon), lat - dLat, Math.min(180, lon + dLon), lat + dLat];
  return reach === radius + halfCell ? { bounds } : { bounds, limitedRadius: Math.floor((reach - halfCell) / 10) * 10 };
}

/** Convert centre (lon, lat) + metric radius into a finite geographic bounding box. */
export function boundsAroundWgs84(lon: number, lat: number, radiusMetres: number): [number, number, number, number] {
  const clampedLat = Math.max(-79.9, Math.min(83.9, lat));
  const dLat = radiusMetres / 111_320;
  const cos = Math.max(0.05, Math.cos((clampedLat * Math.PI) / 180));
  const dLon = Math.min(0.12, radiusMetres / (111_320 * cos));
  const south = Math.max(-80, clampedLat - dLat);
  const north = Math.min(84, clampedLat + dLat);
  const west = Math.max(-180, lon - dLon);
  const east = Math.min(180, lon + dLon);
  return [west, south, east, north];
}

/** Convert LV95 locally. Only the grid cell and radius determine which OpenFreeMap tiles to load. */
export function swissPlanRequest(index: EpsgIndex | null, centre: { x: number; y: number }, radius: number): StreetscapeWorkerRequest | null {
  const lv95 = index?.get('2056')?.proj4;
  if (!lv95) return null;
  const [lon, lat] = proj4(lv95, 'EPSG:4326', [centre.x, centre.y]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const area = streetscapeArea(requestCell(lon, lat), radius, 'osm');
  return {
    bounds: boundsAroundWgs84(lon, lat, radius),
    sources: [],
    fallback: area,
  };
}

export interface StreetscapeQueries {
  queries: StreetscapeQuery[];
  /** Services that apply here but could not be placed, for example because a datum grid did not download. */
  unplaced: StreetscapeQuery['provider'][];
}

export async function planStreetscapeQueries(site: {
  radius: number;
  /** The grid cell every request is made from. Its middle also decides which services are asked, so that they cannot tell where in it the site is. */
  cell: StreetscapeBounds;
  /** The box that holds `radius` around the cell, in the metres of `crs`. */
  project: (crs: string, radius: number) => Promise<StreetscapeBounds>;
}): Promise<StreetscapeQueries> {
  const [west, south, east, north] = site.cell;
  const lon = (west + east) / 2, lat = (south + north) / 2;
  const result: StreetscapeQueries = { queries: [], unplaced: [] };
  for (const service of SERVICES) {
    if ('country' in service && !nearCountry(service.country, lon, lat)) continue;
    const dataset = WORLDWIDE_CONTEXT_CATALOG.datasets.find(({ adapterId, coverage }) => adapterId === service.adapterId
      && coverage.bounds.some(([w, s, e, n]) => lon >= w && lat >= s && lon <= e && lat <= n));
    if (!dataset?.frame.crs) continue;
    try {
      let area: StreetscapeArea;
      if (service.frame === 'metres') {
        const radius = Math.min(site.radius, PROJECTED_RADIUS);
        const bounds = await site.project(dataset.frame.crs, radius);
        area = radius < site.radius ? { bounds, limitedRadius: radius } : { bounds };
      } else {
        area = streetscapeArea(site.cell, site.radius, service.provider);
      }
      result.queries.push({ provider: service.provider, ...area });
    } catch (error) {
      console.warn(`[site-context] Could not place the ${service.provider} street plan request:`, error);
      result.unplaced.push(service.provider);
    }
  }
  return result;
}
