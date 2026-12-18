/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import init, { IfcAPI, initExtras, version } from '@ifc-lite/wasm';
import { prepareElevationSnapshot } from '@ifc-lite/site-context';

/** Canonical worker host for the shared bounded elevation snapshot adapter. */
export async function decodeElevationContext(bounds: [number, number, number, number]) {
  await Promise.all([init(), initExtras()]);
  // Use native 30 m Copernicus GLO-30 for site-scale extents (<= ~4 km); fall back to overview 3 for regional boxes.
  const spanDeg = Math.max(Math.abs(bounds[2] - bounds[0]), Math.abs(bounds[3] - bounds[1]));
  const imageIndex = spanDeg <= 0.04 ? 0 : 3;
  return prepareElevationSnapshot({
    query: { bounds, imageIndex, haloPixels: 1, catalog: 'service',
      transport: { kind: 'service', endpoint: import.meta.env.VITE_ELEVATION_SERVICE_URL || '/api/context/elevation' } },
    decoderVersion: version(),
    buildHeightGrid(bytes) {
      const api = new IfcAPI();
      try { return JSON.parse(api.buildHeightGridBytes(bytes)); }
      finally { api.free(); }
    },
    buildHeightGridSeam(bytes) {
      const api = new IfcAPI();
      try {
        const raw = typeof api.buildHeightGridSeamBytes === 'function' ? api.buildHeightGridSeamBytes(bytes) : undefined;
        return raw ? JSON.parse(raw) : null;
      } finally { api.free(); }
    },
  });
}
