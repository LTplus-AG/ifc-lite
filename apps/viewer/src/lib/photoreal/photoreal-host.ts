/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Eager, tiny entry for the path-traced Render mode (#12386, spike).
 *
 * The viewport registers its renderer here; nothing else loads until the mode
 * is switched on, at which point the MuTracer session chunk is imported. The
 * spike has no ribbon button yet: it is reached through
 * `window.__ifcLitePhotoreal.start()/stop()/stats()`.
 */

import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import type { PhotorealSession, PhotorealStats } from './photoreal-session.js';

interface Registration {
  renderer: Renderer;
  renderOptions: () => RenderOptions;
}

let registration: Registration | null = null;
let session: PhotorealSession | null = null;
let starting: Promise<void> | null = null;
let lastStats: PhotorealStats | null = null;

export async function startPhotoreal(): Promise<void> {
  if (session || starting) return starting ?? undefined;
  const current = registration;
  if (!current) throw new Error('photoreal: no viewer renderer registered');
  starting = (async () => {
    const { PhotorealSession } = await import('./photoreal-session.js');
    if (registration !== current) return;
    const next = new PhotorealSession({
      renderer: current.renderer,
      renderOptions: current.renderOptions,
      onStats: (stats) => { lastStats = stats; },
    });
    session = next;
    try {
      await next.start();
    } catch (error) {
      console.error('[photoreal] start failed:', error);
      next.dispose();
      if (session === next) session = null;
      throw error;
    }
  })().finally(() => { starting = null; });
  return starting;
}

export function stopPhotoreal(): void {
  session?.dispose();
  session = null;
}

export function photorealStats(): PhotorealStats | null {
  return session?.getStats() ?? lastStats;
}

/** Called each viewer frame so the session follows sun/time-of-day edits. */
export function notifyPhotorealFrame(): void {
  session?.refreshEnvironment();
}

/** Register the viewport's renderer; returns the unregister function. */
export function registerPhotorealHost(renderer: Renderer, renderOptions: () => RenderOptions): () => void {
  const entry: Registration = { renderer, renderOptions };
  registration = entry;
  const handle = { start: startPhotoreal, stop: stopPhotoreal, stats: photorealStats };
  (globalThis as { __ifcLitePhotoreal?: typeof handle }).__ifcLitePhotoreal = handle;
  return () => {
    if (registration !== entry) return;
    stopPhotoreal();
    registration = null;
  };
}
