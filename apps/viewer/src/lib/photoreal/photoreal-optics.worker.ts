/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { sourceBytesFromTransferable, type IfcSourceTransfer } from '@ifc-lite/parser';
import init, { readSurfaceOptics } from '@ifc-lite/wasm/render-optics';

self.onmessage = async ({ data }: MessageEvent<IfcSourceTransfer>) => {
  try {
    await init();
    const source = sourceBytesFromTransferable(data);
    const values = source.withMaterialized(readSurfaceOptics);
    self.postMessage({ values });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
