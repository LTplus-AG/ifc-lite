/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ensureOptionalBlobRasterDecoder, isOptionalBlobRasterDecoderLoaded } from '../blob-raster-extras.js';
import { remeshOnApi, remeshUnlessBlobTextured, type RemeshApi, type RemeshRequest, type RemeshResult } from './remesh-core.js';

/**
 * Longest an edit waits for the raster decoder. `RemeshClient` stops a worker
 * whose request takes 30 s, and an edited element without its picture is better
 * than no element. A load that finishes later serves the next edit.
 */
export const DECODER_WAIT_MS = 10_000;

/** Set once a wait ran out: edits queued behind a hanging load must not each wait again. */
let gaveUp = false;

async function waitForDecoder(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), gaveUp ? 0 : DECODER_WAIT_MS); });
  try {
    if (await Promise.race([ensureOptionalBlobRasterDecoder(), timeout]) === 'timeout' && !gaveUp) {
      gaveUp = true;
      console.warn(`[remesh] The IfcBlobTexture decoder did not load within ${DECODER_WAIT_MS} ms; re-meshing without embedded textures.`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Re-mesh like `remeshOnApi`, loading the optional raster decoder first when
 * the targets carry an `IfcBlobTexture` (#16045). Nothing is held on `api`
 * while it waits: the first pass releases its pre-pass cache.
 */
export async function remeshWithTextures(api: RemeshApi, req: RemeshRequest): Promise<RemeshResult> {
  if (isOptionalBlobRasterDecoderLoaded()) return remeshOnApi(api, req);
  const result = remeshUnlessBlobTextured(api, req);
  if (result) return result;
  await waitForDecoder();
  return remeshOnApi(api, req);
}
