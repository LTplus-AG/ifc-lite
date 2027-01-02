/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A page for tests: just enough of a browser, and of what Vite adds to the modules, for the engine to start and run. */
import { registerHooks } from 'node:module';
import type { WebGLRenderer } from 'three';
import { testCard } from './test-card.js';

/** What Vite puts in when it builds: the list of files, and the levels, whose loaders the test brings along. */
export function withoutVite(files: readonly string[], levels: Record<string, () => Promise<unknown>>): void {
  Object.assign(globalThis, { levelsForTests: Object.fromEntries(Object.entries(levels).map(([id, load]) => [`./levels/${id}/index.ts`, load])) });
  const list = `export default ${JSON.stringify(files)}; export const folders = {};`;
  registerHooks({
    resolve: (name, context, next) => (name === 'virtual:world-files' ? { url: `data:text/javascript,${encodeURIComponent(list)}`, shortCircuit: true } : next(name, context)),
    load(url, context, next) {
      const made = next(url, context);
      if (!made.source || !url.includes('/src/world/')) return made;
      const source = typeof made.source === 'string' ? made.source : new TextDecoder().decode(made.source);
      return { ...made, source: source.replaceAll('import.meta.env', '({ BASE_URL: "/" })').replaceAll('import.meta.glob', '(() => globalThis.levelsForTests)') };
    },
  });
}

/** Stands in for `window` and `document`. Frames come when the test asks for them, and `frame` tells whether one was wanted. */
export function testPage(): { canvas: HTMLCanvasElement; renderer: WebGLRenderer; frame(): boolean } {
  const page = new EventTarget();
  const frames = new Map<number, FrameRequestCallback>();
  let asked = 0;
  const element = (): EventTarget => Object.assign(new EventTarget(), { style: {}, clientWidth: 900, clientHeight: 560, toggleAttribute: () => true });
  Object.assign(globalThis, {
    window: globalThis,
    document: Object.assign(new EventTarget(), { hidden: false, body: element(), documentElement: element() }),
    innerWidth: 900, innerHeight: 560, devicePixelRatio: 1, screen: { width: 900, height: 560 },
    addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), dispatchEvent: page.dispatchEvent.bind(page),
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (next: FrameRequestCallback) => { frames.set((asked += 1), next); return asked; }, cancelAnimationFrame: (one: number) => { frames.delete(one); },
    ResizeObserver: class { observe(): void {} disconnect(): void {} },
    createImageBitmap: async () => ({ width: 16, height: 9, close: () => undefined }), Image: class {}, ImageBitmap: class {}, Worker: class { postMessage(): void {} },
  });
  const { renderer } = testCard();
  Object.assign(renderer.capabilities, { getMaxAnisotropy: () => 1 });
  const nothing = (): void => undefined;
  const gl = { RENDERER: 1, NO_ERROR: 0, FRAMEBUFFER_COMPLETE: 2, getError: () => 0, checkFramebufferStatus: () => 2, getExtension: () => null, getParameter: () => 'a card' };
  Object.assign(renderer, {
    info: { reset: nothing }, dispose: nothing, setPixelRatio: nothing, setSize: nothing, getContext: () => gl, readRenderTargetPixelsAsync: async () => undefined,
  });
  const frame = (): boolean => {
    const due = [...frames];
    // One that is taken back by another one of the same frame does not come any more, as in a browser.
    for (const [one, next] of due) if (frames.delete(one)) next(performance.now());
    return due.length > 0;
  };
  return { canvas: element() as HTMLCanvasElement, renderer, frame };
}
