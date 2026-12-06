/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How Render mode drives MuTracer's RenderLoop (#12386). Pure data and a
 * pure comparison, so the policy is testable without WebGPU.
 *
 * Navigation must feel real-time: while the camera moves, the loop's preview
 * render traces at a reduced, self-adjusting resolution with few bounces and
 * denoises every sample, so the path-traced view follows the cursor. When
 * the camera stops, the final render takes over at full resolution. It keeps
 * the GPU busy between display frames (batched samples) and shows denoised
 * intermediate images as it converges, instead of a blank wait for the last
 * sample.
 */

import type { RenderLoopOptions } from '@meimu/mutracer';
import type { PhotorealWorkerView } from './photoreal-worker-protocol.js';

export const PHOTOREAL_LOOP_OPTIONS = {
  preview: {
    resolutionScale: 0.5,
    // Aim for ~30 fps while moving; resolution drops on slower GPUs.
    timeBudgetMs: 33,
    adaptiveResolution: { targetFrameMs: 33, minScale: 0.35 },
    bounces: 2,
    bevel: false,
    dispersionWavelengths: 1,
    directLightCandidates: 2,
    denoiser: { type: 'oidn', model: 'small', schedule: 'every-sample' },
  },
  final: {
    batchSamples: true,
    denoiser: { type: 'oidn', schedule: 'progressive' },
  },
  // Camera edits arrive once per display frame while navigating.
  idleMs: 120,
  // Keep collecting camera edits while a preview denoises, then commit the
  // latest one: every preview completes and reaches the canvas mid-drag.
  coalesceSceneUpdates: true,
} as const satisfies RenderLoopOptions;

/**
 * True when only the camera differs: the loop can keep running and switch to
 * its preview. The session bumps `epoch` for everything else a view carries
 * (scene, trace settings, sun, HDRI, size); views arrive structured-cloned,
 * so identity comparisons would never match.
 */
export function photorealCameraOnlyChange(previous: PhotorealWorkerView, next: PhotorealWorkerView): boolean {
  return previous.epoch === next.epoch && previous.width === next.width && previous.height === next.height;
}
