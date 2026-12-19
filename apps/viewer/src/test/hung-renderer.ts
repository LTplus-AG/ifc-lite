/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Renderer } from '@ifc-lite/renderer';
import type { TestContext } from 'node:test';

/** A real renderer whose real `init()` hangs: the browser never answers `requestDevice`. Sets `navigator.gpu`; the test restores it. */
export function hungRenderer(): Renderer {
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {
    getPreferredCanvasFormat: () => 'bgra8unorm',
    requestAdapter: async () => ({ features: new Set(), limits: {}, info: {}, requestDevice: () => new Promise(() => {}) }),
  } });
  const canvas = { width: 256, height: 256, getBoundingClientRect: () => ({ width: 256, height: 256 }) };
  const renderer = new Renderer(canvas as unknown as HTMLCanvasElement);
  void renderer.init().catch(() => { /* swallow-ok: teardown may end the hung init */ });
  return renderer;
}

/** The real clock, which a test can move forward. */
export function movableClock(t: TestContext) {
  const real = performance.now.bind(performance);
  let offset = 0;
  t.mock.method(performance, 'now', () => real() + offset);
  return { advance: (ms: number) => { offset += ms; }, real };
}
