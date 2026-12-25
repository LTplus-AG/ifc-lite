/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Renderer } from '@ifc-lite/renderer';
import type { TestContext } from 'node:test';
import * as rendererRef from '@/lib/renderer-ref';

/** A real renderer that has not called `init()`. Sets `navigator.gpu`; the test restores it. */
function rendererOn(t: TestContext, requestDevice: () => Promise<GPUDevice>): Renderer {
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {
    getPreferredCanvasFormat: () => 'bgra8unorm',
    requestAdapter: async () => ({ features: new Set(), limits: {}, info: {}, requestDevice }),
  } });
  const renderer = new Renderer(document.createElement('canvas'));
  t.after(() => renderer.destroy());
  return renderer;
}

/** Its real `init()` hangs: the browser never answers `requestDevice`. */
export function hungRenderer(t: TestContext): Renderer {
  const renderer = rendererOn(t, () => new Promise(() => {}));
  void renderer.init().catch(() => { /* swallow-ok: teardown may end the hung init */ });
  return renderer;
}

/** Registered as `Viewport` does it. Its real `init()` fails once `refuse` is called, and the viewport's report follows. */
export function failingRenderer(t: TestContext) {
  let refuse!: () => void;
  const refused = new Promise<GPUDevice>((_, reject) => { refuse = () => reject(new Error('no device')); });
  const renderer = rendererOn(t, () => refused);
  rendererRef.setGlobalRendererRef({ current: renderer }, { awaitingConfiguration: true });
  const failed = renderer.init().then(
    () => { throw new Error('the start must fail'); },
    () => { rendererRef.markGlobalRendererFailed(renderer, 'no device'); },
  );
  return { renderer, refuse, failed };
}

/**
 * The container swaps a 3D view that could not start in the background for a fresh one. That failure is not reported:
 * the old view disposes of its renderer, and the new one registers its own.
 */
export function replaceView(old: Renderer, next: Renderer): void {
  old.destroy();
  rendererRef.setGlobalRendererRef(null);
  setTimeout(() => rendererRef.setGlobalRendererRef({ current: next }), 20);
}

/** The real clock, which a test can move forward. */
export function movableClock(t: TestContext) {
  const real = performance.now.bind(performance);
  let offset = 0;
  t.mock.method(performance, 'now', () => real() + offset);
  return { advance: (ms: number) => { offset += ms; }, real };
}

/** A load that hangs fails its test: the timer keeps node from cancelling the whole file instead. */
export async function ended<T>(load: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the load never ended')), 10_000); });
  try { return await Promise.race([load, hung]); } finally { clearTimeout(timer); }
}
