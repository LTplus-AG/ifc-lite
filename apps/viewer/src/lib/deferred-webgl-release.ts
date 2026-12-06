/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Defer synchronous `WEBGL_lose_context.loseContext()` teardowns while a model
 * load is in flight.
 *
 * In Chromium, `loseContext()` synchronously flushes the shared GPU process.
 * When a secondary WebGL surface (the start screen's 3D mark or the Location
 * panel's MapLibre minimap) unmounts during `clearAllModels()` / `beginLoad()`,
 * that synchronous GPU flush can block the main thread for 100 ms to >2.5 s
 * behind WebGPU shader compiles, delaying the incoming model's first frame.
 *
 * Outside an active load (panel collapse, route unmount, tests) the release
 * runs immediately and synchronously. During an active load it runs once
 * loading finishes (or after a bounded fallback timer), so the WebGL context is
 * still deterministically returned to the browser.
 */

import { useViewerStore } from '@/store';

const FALLBACK_RELEASE_MS = 3_000;

export function runOrDeferWebglRelease(release: () => void): void {
  if (!useViewerStore.getState().loading) {
    release();
    return;
  }
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  const finish = () => {
    if (done) return;
    done = true;
    if (timer !== undefined) clearTimeout(timer);
    unsubscribe?.();
    release();
  };
  unsubscribe = useViewerStore.subscribe((state) => {
    if (!state.loading) {
      if (timer !== undefined) clearTimeout(timer);
      // Let the settled frame paint before flushing the GPU process; re-check loading in case another model started.
      timer = setTimeout(() => { if (!useViewerStore.getState().loading) finish(); }, 50);
    }
  });
  timer = setTimeout(finish, FALLBACK_RELEASE_MS);
}
