/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { bakeDaylight } from './daylight-volume.js';
import type { PhotorealSceneData } from '@/lib/photoreal/photoreal-scene';

self.onmessage = (event: MessageEvent<PhotorealSceneData>) => {
  const volume = bakeDaylight(event.data);
  self.postMessage(volume, { transfer: volume ? [volume.light.buffer] : [] });
};
