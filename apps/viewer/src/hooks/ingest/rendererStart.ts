/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Waiting for the 3D view a load needs. The load itself mounts the viewport, so on a cold
 * viewer the renderer registers (#14218) and starts WebGPU only after the load has begun, and
 * either step can hang (#14242, #14247). Both waits end with the load or at one shared limit.
 */

import type { Renderer } from '@ifc-lite/renderer';
import { getGlobalRenderer, globalRendererFailure, isGlobalRendererConfigured } from '@/lib/renderer-ref';
import { RENDERER_START_MS, webGPUUnavailable } from '../useWebGPU.js';

const POLL_MS = 50;

/** Polled, because a load can stop being current without any signal; `wake` ends a pause early. */
async function waitUntil(done: () => boolean, deadline: number, wake?: Promise<void>): Promise<void> {
  while (!done() && performance.now() < deadline) {
    const pause = new Promise<void>(resolve => { setTimeout(resolve, POLL_MS); });
    await (wake ? Promise.race([wake, pause]) : pause);
  }
}

/** The registered renderer, or null when the load was cancelled, WebGPU is missing or the limit passed. */
async function mountedRenderer(cancelled: () => boolean, deadline: number): Promise<Renderer | null> {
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
  if (isGlobalRendererConfigured(renderer)) return renderer.getGPUDevice() !== null;
  return performance.now() - since < RENDERER_START_MS; // also with a GPU device: the rest of the start can hang too
}

type RendererStart = { state: 'ready' } | { state: 'failed'; error: unknown } | { state: 'pending' };

/**
 * `pending`: not started when the load was cancelled, the limit passed or the viewport reported that the start failed.
 * `whenReady()` stays pending after a failed start, so only that report ends the wait early (#14645).
 */
async function rendererStart(renderer: Renderer, cancelled: () => boolean, deadline: number): Promise<RendererStart> {
  let start: RendererStart = { state: 'pending' };
  const settled = renderer.whenReady().then(
    () => { start = { state: 'ready' }; },
    (error: unknown) => { start = { state: 'failed', error }; },
  );
  await waitUntil(() => start.state !== 'pending' || cancelled() || globalRendererFailure(renderer) !== undefined, deadline, settled);
  return start;
}

/**
 * The renderer a load needs, once it is mounted and started, or how far it got. A viewport that goes away meanwhile
 * hands the wait on to the next one, as `waitRendererReady` does for a stored scene: a 3D view that was prepared in
 * the background and could not start is replaced by a fresh one (#14645).
 *
 * `needsStart` says whether to wait for a mounted renderer's start; without it every renderer is waited for.
 */
export async function startedRenderer(cancelled: () => boolean, needsStart: (renderer: Renderer) => boolean = () => true): Promise<{ renderer: Renderer | null; start: RendererStart }> {
  const deadline = performance.now() + RENDERER_START_MS;
  for (;;) {
    const renderer = await mountedRenderer(cancelled, deadline);
    if (!renderer) return { renderer, start: { state: 'pending' } };
    const start: RendererStart = needsStart(renderer) ? await rendererStart(renderer, cancelled, deadline) : { state: 'ready' };
    const replaced = getGlobalRenderer() !== renderer;
    if (start.state === 'ready' || !replaced || cancelled() || performance.now() >= deadline) return { renderer, start };
  }
}
