/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeArrayBuffer } from 'geotiff';

/** Surveyed points, and the shift from the national datum to WGS84 there, in arc-seconds of latitude and longitude. */
export const WESTERTOREN = { crs: 'EPSG:28992', projected: [120_700.723, 487_525.501], wgs84: [4.88352559, 52.37453253], shift: [-3.6396165, -1.2867032] } as const;
/** From Ordnance Survey's published test points for OSTN15. */
export const LONDON = { crs: 'EPSG:27700', projected: [530_624.974, 178_388.464], wgs84: [-0.1199255718, 51.48936564611], shift: [1.8492128, -5.6939498] } as const;

/** A datum grid from 10° W to 10° E and 40° to 60° N with one shift everywhere, as cdn.proj.org would serve it. */
export function constantDatumGrid([latitude, longitude]: readonly [number, number]): ArrayBuffer {
  const pixels = Array.from({ length: 4 }, () => [latitude, longitude]).flat();
  return writeArrayBuffer(new Float32Array(pixels), {
    width: 2, height: 2, SamplesPerPixel: [2], ModelPixelScale: [20, 20, 0], ModelTiepoint: [0, 0, 0, -10, 60, 0], GeographicTypeGeoKey: 4326,
  }) as ArrayBuffer;
}
