/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The MuTracer engine behind a Render mode session (#12386). */

import { Engine } from '@meimu/mutracer';

/**
 * Sharing is opt-in: the viewer's device requests only the default 8 storage
 * buffers per stage, and MuTracer's ray-trace pipeline needs 9.
 * `Engine.init()` does not reject that (the pipeline fails at first sample
 * instead), so a shared device would render nothing on most adapters until
 * the renderer raises its requested limits. MuTracer caches its own device
 * per page, so toggling Render does not create a new one each time.
 */
export async function createPhotorealEngine(
  canvas: HTMLCanvasElement,
  viewerDevice: GPUDevice | null,
): Promise<{ engine: Engine; shared: boolean }> {
  if (viewerDevice) {
    const shared = new Engine({ canvas, device: viewerDevice });
    try {
      await shared.init();
      return { engine: shared, shared: true };
    } catch (error) {
      console.warn('[photoreal] the viewer GPUDevice was rejected; using a dedicated device:', error);
      shared.dispose();
    }
  }
  const own = new Engine({ canvas, backend: 'webgpu' });
  try { await own.init(); } catch (error) {
    own.dispose();
    throw error;
  }
  return { engine: own, shared: false };
}
