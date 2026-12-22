/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which municipal and national services the 2D site plan asks, and for which area. */

import { nearCountry, WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';
import type { StreetscapeArea, StreetscapeBounds, StreetscapeQuery } from './streetscape-plan';

/** Half the largest projected box, before it is widened to the request grid. */
const PROJECTED_RADIUS = 450;

/** Half the widest WGS84 box each reader admits (500 m a side, Vienna 0.014° x 0.009°), less room for rounding. */
const WGS84_REACH = { berlin: 245, osm: 245, vienna: 495 } as const;

/**
 * `frame` is what the request box is drawn on. A host gets one grid only: boxes on a metre grid and on
 * a degree grid together would narrow the position to the overlap of two cells. Berlin's terrain and
 * buildings are asked for in metres, so its WGS84 plan box is drawn around the same metre cell.
 * A national service also names its country, because its catalogue box reaches into the neighbouring
 * ones; a city's own box is enough.
 */
const SERVICES = [
  { adapterId: 'pdok-bag-footprints-v1', provider: 'bag', frame: 'metres', country: 'NL' },
  { adapterId: 'bgt-context-v1', provider: 'bgt', frame: 'metres', country: 'NL' },
  { adapterId: 'helsinki-v1', provider: 'helsinki', frame: 'metres' },
  { adapterId: 'ign-france-v1', provider: 'france', frame: 'metres', country: 'FR' },
  { adapterId: 'berlin-dgm1', provider: 'berlin', frame: 'degrees-around-metre-cell' },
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

export interface StreetscapeQueries {
  queries: StreetscapeQuery[];
  /** Services that apply here but could not be placed, for example because a datum grid did not download. */
  unplaced: StreetscapeQuery['provider'][];
}

export async function planStreetscapeQueries(site: {
  lon: number;
  lat: number;
  radius: number;
  /** The site's cell on the WGS84 grid. */
  degreeCell: StreetscapeBounds;
  /** The site's cell on the metre grid of `crs`, in WGS84. */
  metreCell: (crs: string) => Promise<StreetscapeBounds>;
  /** A box in the metres of `crs`. */
  project: (crs: string, radius: number) => Promise<StreetscapeBounds>;
}): Promise<StreetscapeQueries> {
  const { lon, lat } = site;
  const result: StreetscapeQueries = { queries: [], unplaced: [] };
  for (const service of SERVICES) {
    if ('country' in service && !nearCountry(service.country, lon, lat)) continue;
    const dataset = WORLDWIDE_CONTEXT_CATALOG.datasets.find(({ adapterId, coverage }) => adapterId === service.adapterId
      && coverage.bounds.some(([west, south, east, north]) => lon >= west && lat >= south && lon <= east && lat <= north));
    if (!dataset?.frame.crs) continue;
    try {
      let area: StreetscapeArea;
      if (service.frame === 'metres') {
        const radius = Math.min(site.radius, PROJECTED_RADIUS);
        const bounds = await site.project(dataset.frame.crs, radius);
        area = radius < site.radius ? { bounds, limitedRadius: radius } : { bounds };
      } else {
        const cell = service.frame === 'degrees' ? site.degreeCell : await site.metreCell(dataset.frame.crs);
        area = streetscapeArea(cell, site.radius, service.provider);
      }
      result.queries.push({ provider: service.provider, ...area });
    } catch (error) {
      console.warn(`[site-context] Could not place the ${service.provider} street plan request:`, error);
      result.unplaced.push(service.provider);
    }
  }
  return result;
}
