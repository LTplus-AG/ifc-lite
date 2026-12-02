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
 *
 * While on, the session watches the viewer. When the geometry or the visible
 * set changes, the scene is collected again (the mode stays on). When the
 * view needs something Render mode cannot draw yet (a section, a shifted
 * lens) or tracing fails, the mode turns off and a notice says why.
 */

import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import type { PhotorealSession, PhotorealStats } from './photoreal-session.js';
import type { PhotorealBlocker } from './photoreal-watch.js';

interface Registration {
  renderer: Renderer;
  renderOptions: () => RenderOptions;
}

/** Why Render mode turned itself off (or refused to start). */
export type PhotorealNotice =
  | { kind: 'blocked'; blocker: PhotorealBlocker }
  | { kind: 'failed'; message: string };

/** Content edits arriving within this window restart the session once. */
const RESTART_DEBOUNCE_MS = 250;

let registration: Registration | null = null;
let session: PhotorealSession | null = null;
/** The in-flight start; cleared by `stopPhotoreal` so the UI flips off at once. */
let starting: Promise<void> | null = null;
let lastStats: PhotorealStats | null = null;
/** Bumped by every stop, so a start that is still loading knows it was cancelled. */
let generation = 0;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let noticeHandler: ((notice: PhotorealNotice) => void) | null = null;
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

/** Where notices go (the ribbon command turns them into toasts). One handler. */
export function setPhotorealNoticeHandler(handler: ((notice: PhotorealNotice) => void) | null): void {
  noticeHandler = handler;
}

function stopWithNotice(notice: PhotorealNotice): void {
  stopPhotoreal();
  noticeHandler?.(notice);
}

export function startPhotoreal(): Promise<void> {
  if (starting) return starting;
  if (session) return Promise.resolve();
  const current = registration;
  if (!current) return Promise.reject(new Error('photoreal: no viewer renderer registered'));
  const ticket = generation;
  const attempt: Promise<void> = (async () => {
    const { PhotorealSession } = await import('./photoreal-session.js');
    if (registration !== current || generation !== ticket) return;
    const next = new PhotorealSession({
      renderer: current.renderer,
      renderOptions: current.renderOptions,
      onStats: (stats) => { lastStats = stats; },
      onInvalidated: (reason) => {
        if (session !== next) return;
        if (reason === 'content') scheduleRestart();
        else stopWithNotice({ kind: 'blocked', blocker: reason });
      },
      onError: (error) => {
        if (session !== next) return;
        console.error('[photoreal] tracing failed', error);
        stopWithNotice({ kind: 'failed', message: error.message });
      },
    });
    session = next;
    try {
      await next.start();
    } catch (error) {
      next.dispose();
      if (session === next) session = null;
      throw error;
    }
  })().finally(() => {
    if (starting === attempt) starting = null;
    notify();
  });
  starting = attempt;
  notify();
  return attempt;
}

/** Collect the scene again after a content change, keeping the mode on. */
function scheduleRestart(): void {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    if (!session) return;
    stopPhotoreal();
    startPhotoreal().catch((error: unknown) => {
      // `start` refuses a blocked view; anything else is a failure.
      const blocker = (error as { blocker?: PhotorealBlocker } | null)?.blocker;
      noticeHandler?.(blocker
        ? { kind: 'blocked', blocker }
        : { kind: 'failed', message: error instanceof Error ? error.message : String(error) });
    });
  }, RESTART_DEBOUNCE_MS);
}

export function stopPhotoreal(): void {
  generation++;
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  starting = null;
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

/** Latest session stats, for diagnostics and automation. */
export function photorealStats(): PhotorealStats | null {
  return session?.getStats() ?? lastStats;
}

/** Called each viewer frame so the session follows sun/time-of-day edits. */
export function notifyPhotorealFrame(): void {
  session?.refreshEnvironment();
}

type AutomationHandle = { start: typeof startPhotoreal; stop: typeof stopPhotoreal; stats: typeof photorealStats };

/** Register the viewport's renderer; returns the unregister function. */
export function registerPhotorealHost(renderer: Renderer, renderOptions: () => RenderOptions): () => void {
  const entry: Registration = { renderer, renderOptions };
  if (registration) stopPhotoreal();
  registration = entry;
  const handle: AutomationHandle = { start: startPhotoreal, stop: stopPhotoreal, stats: photorealStats };
  const global = globalThis as { __ifcLitePhotoreal?: AutomationHandle };
  global.__ifcLitePhotoreal = handle;
  notify();
  return () => {
    if (registration !== entry) return;
    stopPhotoreal();
    registration = null;
    if (global.__ifcLitePhotoreal === handle) delete global.__ifcLitePhotoreal;
    notify();
  };
}
