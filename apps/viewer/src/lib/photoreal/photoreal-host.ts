/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Eager, tiny entry for the path-traced Render mode (#12386).
 *
 * The viewport registers its renderer here; nothing else loads until the mode
 * is switched on (View ribbon → Render, the command palette, or
 * `window.__ifcLitePhotoreal` for automation), at which point the MuTracer
 * session chunk is imported. The on/off state is an external store so the
 * ribbon can show it without a viewer-store field.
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
/** Bumped by every stop, so a start that is still importing knows it was cancelled. */
let generation = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Render mode is on (or starting). Snapshot for `useSyncExternalStore`. */
export function photorealActive(): boolean {
  return session !== null || starting !== null;
}

export function subscribePhotoreal(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A renderer is registered, so Render mode can start. */
export function photorealAvailable(): boolean {
  return registration !== null;
}

export async function startPhotoreal(): Promise<void> {
  if (session || starting) return starting ?? undefined;
  const current = registration;
  if (!current) throw new Error('photoreal: no viewer renderer registered');
  const ticket = generation;
  starting = (async () => {
    const { PhotorealSession } = await import('./photoreal-session.js');
    if (registration !== current || generation !== ticket) return;
    const next = new PhotorealSession({
      renderer: current.renderer,
      renderOptions: current.renderOptions,
      onStats: (stats) => { lastStats = stats; },
    });
    session = next;
    try {
      await next.start();
    } catch (error) {
      next.dispose();
      if (session === next) session = null;
      throw error;
    }
  })().finally(() => { starting = null; notify(); });
  notify();
  return starting;
}

export function stopPhotoreal(): void {
  generation++;
  session?.dispose();
  session = null;
  notify();
}

/** Ribbon / palette entry: flip the mode; a failed start rejects with the reason. */
export function togglePhotoreal(): Promise<void> {
  if (photorealActive()) {
    stopPhotoreal();
    return Promise.resolve();
  }
  return startPhotoreal();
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
  notify();
  return () => {
    if (registration !== entry) return;
    stopPhotoreal();
    registration = null;
    notify();
  };
}
