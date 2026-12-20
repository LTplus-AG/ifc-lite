/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodePhotorealHdri } from '@/lib/photoreal/photoreal-rgbe';
import { rasterProbe } from './raster-probe.js';

self.onmessage = ({ data }: MessageEvent<{ bytes: ArrayBuffer; degrees: number }>) => {
  const image = decodePhotorealHdri(data.bytes)?.image;
  if (!image || !('data' in image) || !(image.data instanceof Float32Array)) {
    throw new Error('Unable to decode the raster environment');
  }
  self.postMessage(rasterProbe(image.data, image.width, image.height, data.degrees));
};
