/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One fixed-size Render still (#12437), in the Render worker. A separate
 * MuTracer `Render` at the export size converges on the committed scene with
 * its own camera, so the interactive image and its samples stay untouched.
 */

import { Render, type Engine } from '@meimu/mutracer';
import { applyViewerCamera } from './photoreal-camera.js';
import { PhotorealCamera } from './photoreal-projection.js';
import type { PhotorealSceneData } from './photoreal-scene.js';
import { photorealRenderSettings } from './photoreal-settings.js';
import type { PhotorealExportProgress, PhotorealExportRequest } from './photoreal-worker-protocol.js';

export async function renderPhotorealStill(
  engine: Engine,
  scene: Pick<PhotorealSceneData, 'anchor' | 'bounds'>,
  { view, backdrop }: PhotorealExportRequest,
  signal: AbortSignal,
  onProgress: (progress: PhotorealExportProgress) => void,
): Promise<Blob> {
  const { width, height, settings } = view;
  const camera = new PhotorealCamera({ projection: 'perspective', fov: 45, near: 0.05, far: 100_000 });
  // The export's own aspect: an orthographic view widens or narrows around
  // the same height, a perspective view keeps its vertical field of view.
  applyViewerCamera({ ...view.camera, aspect: width / height }, scene.anchor, scene.bounds, camera, settings);
  const { maxSamples, bounces } = photorealRenderSettings(settings);
  const render = new Render(engine, { width, height, maxSamples, bounces, denoiser: { type: 'oidn' } });
  try {
    // No time limit: a final-quality 4K still can outlast MuTracer's 10 minute
    // default on a slow GPU, and the user can stop it. Batches sized to the GPU
    // keep Stop responsive and each submission short.
    await render.converge({ samples: maxSamples, camera, signal, onProgress, timeoutMs: Infinity, targetBatchTimeMs: 200 });
    signal.throwIfAborted();
    const traced = await engine.display.toBlob(render, { type: 'image/png' });
    signal.throwIfAborted();
    return backdrop ? await composite(traced, backdrop, width, height) : traced;
  } finally {
    render.dispose();
  }
}

/** The image over a solid colour, as the viewport shows it over its background. */
async function composite(image: Blob, backdrop: string, width: number, height: number): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  try {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Render export could not composite its background.');
    context.fillStyle = backdrop;
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    bitmap.close();
  }
}
