/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Waiting for the 3D view a load needs. The load itself mounts the viewport, so on a cold
 * viewer the renderer registers (#14218) and starts WebGPU only after the load has begun, and
 * either step can hang (#14242, #14247). Both waits end with the load or at `deadline`.
 */

import type { Renderer } from '@ifc-lite/renderer';
import { getGlobalRenderer, globalRendererFailure, isGlobalRendererConfigured } from '@/lib/renderer-ref';
import { RENDERER_START_MS, webGPUUnavailable } from '../useWebGPU.js';

const POLL_MS = 50;

/** One limit for the mount and the start together. */
export const rendererDeadline = () => performance.now() + RENDERER_START_MS;

/** Polled, because a load can stop being current without any signal; `wake` ends a pause early. */
async function waitUntil(done: () => boolean, deadline: number, wake?: Promise<void>): Promise<void> {
  while (!done() && performance.now() < deadline) {
    const pause = new Promise<void>(resolve => { setTimeout(resolve, POLL_MS); });
    await (wake ? Promise.race([wake, pause]) : pause);
  }
}

/** The registered renderer, or null when the load was cancelled, WebGPU is missing or the limit passed. */
export async function mountedRenderer(cancelled: () => boolean, deadline: number): Promise<Renderer | null> {
  await waitUntil(() => getGlobalRenderer() !== null || cancelled() || webGPUUnavailable(), deadline);
  return getGlobalRenderer();
}

/**
 * Whether a mounted viewport's `renderer` can draw or still may, for work that asks now and then instead of waiting
 * (#14598). It gives up where `waitRendererReady` does: once the start is reported as failed, which includes missing
 * WebGPU here, or `RENDERER_START_MS` after `since`.
 */
export function rendererExpected(renderer: Renderer | null, since: number): boolean {
  if (!renderer || globalRendererFailure(renderer) !== undefined) return false;
  if (renderer.getGPUDevice()) return true;
  return !isGlobalRendererConfigured(renderer) && performance.now() - since < RENDERER_START_MS;
}

export type RendererStart = { state: 'ready' } | { state: 'failed'; error: unknown } | { state: 'pending' };

/** `pending`: still starting when the load was cancelled or the limit passed. */
export async function rendererStart(renderer: Renderer, cancelled: () => boolean, deadline: number): Promise<RendererStart> {
  let start: RendererStart = { state: 'pending' };
  const settled = renderer.whenReady().then(
    () => { start = { state: 'ready' }; },
    (error: unknown) => { start = { state: 'failed', error }; },
  );
  await waitUntil(() => start.state !== 'pending' || cancelled(), deadline, settled);
  return start;
}
