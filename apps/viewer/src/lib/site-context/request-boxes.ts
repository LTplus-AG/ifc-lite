/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The boxes providers are asked for. A request must not give the building's exact position away, so
 * every box is made from the site's grid cell and the radius alone. All sources, whatever their
 * coordinate system, and all radii share this one cell: two grids would narrow the position to the
 * overlap of their cells.
 */

import proj4 from 'proj4';
import { resolveProjectionId } from '@/lib/geo/reproject';

/** [west, south, east, north] */
export type RequestBox = [number, number, number, number];

const MIN_CELL_METRES = 100;
const LAT_STEP = 0.001;
/** On the equator, where a degree of latitude is shortest. */
const METRES_PER_LATITUDE = 110_574;

/** Metres per degree of longitude where the box is nearest to a pole, and so narrowest. */
const metresPerLongitude = (south: number, north: number) =>
  111_320 * Math.cos((Math.max(Math.abs(south), Math.abs(north)) * Math.PI) / 180);

const degrees = (value: number) => Number(value.toFixed(4));

/** The WGS84 grid cell the site lies in, at least 100 m wide in both directions between 80° S and 84° N. */
export function requestCell(lon: number, lat: number): RequestBox {
  const south = degrees(Math.min(Math.floor(lat / LAT_STEP) * LAT_STEP, 84 - LAT_STEP));
  const north = degrees(south + LAT_STEP);
  // The same for the whole row of cells, and never for the radius: a step of its own per radius would cut the cell.
  const lonStep = Math.ceil((MIN_CELL_METRES / metresPerLongitude(south, north)) * 10_000) / 10_000;
  const west = degrees(Math.max(-180, Math.min(Math.floor(lon / lonStep) * lonStep, 180 - lonStep)));
  return [west, south, degrees(west + lonStep), north];
}

/** The cell widened by whole cells, so that it holds the radius around every point of the cell. */
export function geographicBox([west, south, east, north]: RequestBox, radius: number): RequestBox {
  const latReach = Math.ceil(radius / (LAT_STEP * METRES_PER_LATITUDE)) * LAT_STEP;
  const [bottom, top] = [south - latReach, north + latReach];
  const lonStep = east - west;
  const lonReach = Math.ceil(radius / (lonStep * metresPerLongitude(bottom, top))) * lonStep;
  return [
    Math.max(-180, degrees(west - lonReach)), Math.max(-80, degrees(bottom)),
    Math.min(180, degrees(east + lonReach)), Math.min(84, degrees(top)),
  ];
}

/** The same in the metres of `crs`: the box around the projected cell, widened by the radius to whole metres. */
export async function projectedBox([west, south, east, north]: RequestBox, radius: number, crs: string): Promise<RequestBox> {
  const projection = await resolveProjectionId(crs);
  if (!projection) throw new Error(`No projection from EPSG:4326 to ${crs}`);
  const corners = [[west, south], [west, north], [east, south], [east, north]].map(corner => proj4('EPSG:4326', projection, corner));
  const x = corners.map(corner => corner[0]), y = corners.map(corner => corner[1]);
  const box: RequestBox = [
    Math.floor(Math.min(...x) - radius), Math.floor(Math.min(...y) - radius),
    Math.ceil(Math.max(...x) + radius), Math.ceil(Math.max(...y) + radius),
  ];
  if (!box.every(Number.isFinite)) throw new Error(`The site has no position in ${crs}`);
  return box;
}
