/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeArrayBuffer } from 'geotiff';

/** Surveyed points, and the shift from the national datum to WGS84 there, in arc-seconds of latitude and longitude. */
export const WESTERTOREN = { crs: 'EPSG:28992', projected: [120_700.723, 487_525.501], wgs84: [4.88352559, 52.37453253], shift: [-3.6396165, -1.2867032] } as const;
/** From Ordnance Survey's published test points for OSTN15. */
export const LONDON = { crs: 'EPSG:27700', projected: [530_624.974, 178_388.464], wgs84: [-0.1199255718, 51.48936564611], shift: [1.8492128, -5.6939498] } as const;

const [WEST, NORTH, STEP] = [-12, 60, 20];

/**
 * A datum grid from 12° W to 8° E and 40° to 60° N, as cdn.proj.org would serve it. It is exact at the
 * surveyed point and changes by half an arc-second per degree both ways, so that a grid read upside
 * down or mirrored puts the point tens of metres off.
 */
export function datumGrid({ wgs84: [lon, lat], shift: [latitude, longitude] }: typeof WESTERTOREN | typeof LONDON): ArrayBuffer {
  const pixels = [NORTH, NORTH - STEP].flatMap(row => [WEST, WEST + STEP].flatMap(column => {
    const change = (row - (lat - latitude / 3600) + column - (lon - longitude / 3600)) / 2;
    return [latitude + change, longitude + change];
  }));
  return writeArrayBuffer(new Float32Array(pixels), {
    width: 2, height: 2, SamplesPerPixel: [2], ModelPixelScale: [STEP, STEP, 0], ModelTiepoint: [0, 0, 0, WEST, NORTH, 0], GeographicTypeGeoKey: 4326,
  }) as ArrayBuffer;
}

/** Two pixels a side, 30° apart, from 5° W to 25° E and 35° to 65° N that shift nothing: it admits a national system where its accuracy does not matter. */
export const zeroShiftGrid = (): ArrayBuffer => writeArrayBuffer(new Float32Array(8), {
  width: 2, height: 2, SamplesPerPixel: [2], ModelPixelScale: [30, 30, 0], ModelTiepoint: [0, 0, 0, -5, 65, 0], GeographicTypeGeoKey: 4326,
}) as ArrayBuffer;
