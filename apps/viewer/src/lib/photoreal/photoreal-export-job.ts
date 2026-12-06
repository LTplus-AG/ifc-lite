/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fixed-size Render images (#12437), in the Render worker. A separate
 * MuTracer `Render` at the export size converges on the committed scene with
 * its own camera, so the interactive image and its samples stay untouched.
 */

import { Render, type Engine } from '@meimu/mutracer';
import { applyViewerCamera, type ViewerCameraSnapshot } from './photoreal-camera.js';
import { PhotorealCamera } from './photoreal-projection.js';
import type { PhotorealSceneData } from './photoreal-scene.js';
import { photorealRenderSettings } from './photoreal-settings.js';
import type { PhotorealExportProgress, PhotorealExportRequest } from './photoreal-worker-protocol.js';

type ExportScene = Pick<PhotorealSceneData, 'anchor' | 'bounds'>;

export async function renderPhotorealStill(
  engine: Engine,
  scene: ExportScene,
  { view, backdrop }: PhotorealExportRequest,
  signal: AbortSignal,
  onProgress: (progress: PhotorealExportProgress) => void,
): Promise<Blob> {
  const { width, height } = view;
  for await (const traced of tracePhotorealFrames(engine, scene, view, [view.camera], signal, onProgress)) {
    if (!backdrop) return traced;
    const canvas = new OffscreenCanvas(width, height);
    await drawFrame(canvas, traced, backdrop);
    return await canvas.convertToBlob({ type: 'image/png' });
  }
  throw new Error('Render export traced no image.');
}

/**
 * One PNG per camera, traced one after another in a single `Render` at the
 * export size, so a video holds one image's GPU memory however long it is.
 * Every frame starts the same sample sequence (MuTracer suggests disjoint
 * offsets per frame; a fixed one is chosen here): noise the denoiser leaves
 * stays put on screen instead of crawling from frame to frame.
 */
export async function* tracePhotorealFrames(
  engine: Engine,
  scene: ExportScene,
  view: PhotorealExportRequest['view'],
  cameras: readonly ViewerCameraSnapshot[],
  signal: AbortSignal,
  onProgress: (progress: PhotorealExportProgress) => void,
): AsyncGenerator<Blob> {
  const { width, height, settings } = view;
  const camera = new PhotorealCamera({ projection: 'perspective', fov: 45, near: 0.05, far: 100_000 });
  const { maxSamples, bounces } = photorealRenderSettings(settings);
  const render = new Render(engine, { width, height, maxSamples, bounces, denoiser: { type: 'oidn' } });
  let previous = null as { key: string; traced: Blob } | null; // widened: TS narrows a `let` across yields to null
  try {
    for (const snapshot of cameras) {
      // A view's settle hold repeats one camera: its image is the same, deterministically.
      const key = JSON.stringify(snapshot);
      if (previous?.key === key) {
        onProgress({ stage: 'final', samples: maxSamples, targetSamples: maxSamples });
        yield previous.traced;
        continue;
      }
      // The export's own aspect: an orthographic view widens or narrows around
      // the same height, a perspective view keeps its vertical field of view.
      applyViewerCamera({ ...snapshot, aspect: width / height }, scene.anchor, scene.bounds, camera, settings);
      // No time limit: a final-quality 4K still can outlast MuTracer's 10 minute
      // default on a slow GPU, and the user can stop it. Batches sized to the GPU
      // keep Stop responsive and each submission short.
      await render.converge({ samples: maxSamples, camera, signal, onProgress, timeoutMs: Infinity, targetBatchTimeMs: 200 });
      signal.throwIfAborted();
      const traced = await engine.display.toBlob(render, { type: 'image/png' });
      signal.throwIfAborted();
      previous = { key, traced };
      yield traced;
    }
  } finally {
    render.dispose();
  }
}

/** Draws a traced image onto `canvas`, over a solid colour as the viewport shows it over its background. */
export async function drawFrame(canvas: OffscreenCanvas, image: Blob, backdrop: string | null): Promise<void> {
  const bitmap = await createImageBitmap(image);
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Render export could not composite its background.');
    if (backdrop) {
      context.fillStyle = backdrop;
      context.fillRect(0, 0, canvas.width, canvas.height);
    } else {
      context.clearRect(0, 0, canvas.width, canvas.height);
    }
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
}
