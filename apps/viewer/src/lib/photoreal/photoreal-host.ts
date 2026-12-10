/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewport host for the opt-in path-traced Render mode (#12386).
 *
 * The viewport registers its renderer here; nothing else loads until the mode
 * is switched on (View ribbon → Render, the command palette, or
 * `window.__ifcLitePhotoreal` for automation), at which point the MuTracer
 * session chunk is imported. The on/off state is an external store so the
 * ribbon can show it without a viewer-store field.
 *
 * While on, the session watches the viewer. When the geometry or the visible
 * set changes, it re-collects the scene in place (the mode stays on). When the
 * view needs something Render mode cannot draw yet (a section, a shifted
 * lens) or tracing fails, the mode turns off and a notice says why.
 */

import { isAbortError } from '@/lib/runs/abort';
import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import type { PhotorealSession } from './photoreal-session.js';
import {
  PHOTOREAL_UNKNOWN_LIMITS, PhotorealExportSizeError, photorealExportSizeProblem, photorealTraceSize,
  type PhotorealExportLimits, type PhotorealExportSize,
} from './photoreal-export-size.js';
import type { PhotorealAnimation, PhotorealExportProgress } from './photoreal-worker-protocol.js';
import { photorealVideoCameras } from './photoreal-video.js';
import type { CameraViewpoint } from '@/store/types';
import type { PhotorealStats } from './photoreal-types.js';
import { PhotorealBlockedError, type PhotorealBlocker } from './photoreal-watch.js';
import { PhotorealParking } from './photoreal-park.js';
import {
  getPhotorealHdri, getPhotorealSettings, loadPhotorealHdri, subscribePhotorealSettings,
} from './photoreal-settings-store.js';
import { cancelPhotorealStartRequest, photorealActive, publishPhotorealStatus } from './photoreal-state.js';

export { photorealActive, photorealAvailable, subscribePhotoreal } from './photoreal-state.js';

interface Registration {
  renderer: Renderer;
  renderOptions: () => RenderOptions;
  worldContext?: () => boolean;
}

/** Why Render mode turned itself off (or refused to start). */
export type PhotorealNotice =
  | { kind: 'blocked'; blocker: PhotorealBlocker }
  | { kind: 'failed'; message: string };

let registration: Registration | null = null;
let session: PhotorealSession | null = null;
/** The in-flight start; cleared by `stopPhotoreal` so the UI flips off at once. */
let starting: Promise<void> | null = null;
let lastStats: PhotorealStats | null = null;
/** Bumped by every stop, so a start that is still loading knows it was cancelled. */
let generation = 0;
let noticeHandler: ((notice: PhotorealNotice) => void) | null = null;
let unsubscribeSettings: (() => void) | null = null;
/** How long a stopped session stays warm for the next start. */
const PARK_MS = 30_000;
const parking = new PhotorealParking<PhotorealSession, Registration>(PARK_MS);

function notify(): void {
  publishPhotorealStatus(registration !== null, session !== null || starting !== null);
}

/** Where notices go (the ribbon command turns them into toasts). One handler. */
export function setPhotorealNoticeHandler(handler: ((notice: PhotorealNotice) => void) | null): void {
  noticeHandler = handler;
}

function stopWithNotice(notice: PhotorealNotice): void {
  // A blocked or failed session is not kept warm.
  endSession(false);
  noticeHandler?.(notice);
}

/** Follow settings edits while `next` is the session. */
function followSettings(next: PhotorealSession): void {
  unsubscribeSettings = subscribePhotorealSettings(() => {
    if (session !== next) return;
    next.applySettings();
    // Switched to an HDRI that is still in IndexedDB: apply again once restored.
    if (getPhotorealSettings().environment === 'hdri' && !getPhotorealHdri()) {
      void loadPhotorealHdri().then(() => { if (session === next) next.refreshEnvironment(); });
    }
  });
}

/** A parked session for this renderer traces again; false when there is none or it cannot. */
function resumeParked(current: Registration): boolean {
  const warm = parking.take(current);
  if (!warm) return false;
  lastStats = null;
  session = warm;
  followSettings(warm);
  if (warm.resume()) return true;
  unsubscribeSettings?.();
  unsubscribeSettings = null;
  if (session === warm) session = null;
  warm.dispose();
  return false;
}

export function startPhotoreal(): Promise<void> {
  const ticket = generation;
  return startPhotorealAttempt().catch((error: unknown) => {
    if (generation === ticket) throw error;
  });
}

function startPhotorealAttempt(): Promise<void> {
  if (starting) return starting;
  if (session) return Promise.resolve();
  const current = registration;
  if (!current) return Promise.reject(new Error('photoreal: no viewer renderer registered'));
  if (resumeParked(current)) {
    notify();
    return Promise.resolve();
  }
  const ticket = generation;
  lastStats = null;
  const attempt: Promise<void> = (async () => {
    const [{ PhotorealSession }] = await Promise.all([
      import('./photoreal-session.js'),
      // A persisted HDRI is restored before the first image, not after it.
      getPhotorealSettings().environment === 'hdri' ? loadPhotorealHdri() : null,
    ]);
    if (registration !== current || generation !== ticket) return;
    const next = new PhotorealSession({
      renderer: current.renderer,
      renderOptions: current.renderOptions,
      worldContext: current.worldContext,
      settings: getPhotorealSettings,
      hdri: getPhotorealHdri,
      onStats: (stats) => { lastStats = stats; notify(); },
      onInvalidated: (blocker) => {
        if (session === next) stopWithNotice({ kind: 'blocked', blocker });
      },
      onError: (error) => {
        if (session !== next) return;
        console.error('[photoreal] tracing failed', error);
        stopWithNotice({ kind: 'failed', message: error.message });
      },
    });
    session = next;
    followSettings(next);
    try {
      await next.start();
    } catch (error) {
      next.dispose();
      if (session === next) {
        session = null;
        unsubscribeSettings?.();
        unsubscribeSettings = null;
      }
      throw error;
    }
  })().catch((error: unknown) => {
    if (generation === ticket || (
      error instanceof PhotorealBlockedError && generation === ticket + 1 &&
      registration === current && !session && !starting
    )) throw error;
  }).finally(() => {
    if (starting === attempt) starting = null;
    notify();
  });
  starting = attempt;
  notify();
  return attempt;
}

export function stopPhotoreal(): void {
  endSession(true);
}

/** Stop; a healthy, fully started session is parked for the next start instead of disposed. */
function endSession(park: boolean): void {
  cancelPhotorealStartRequest();
  generation++;
  starting = null;
  unsubscribeSettings?.();
  unsubscribeSettings = null;
  const ended = session;
  session = null;
  if (ended) {
    if (park && registration && ended.parkable) {
      ended.park();
      parking.park(ended, registration);
    } else {
      ended.dispose();
    }
  }
  if (lastStats?.presented) lastStats = { ...lastStats, presented: false };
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

/**
 * Latest session stats. The same object until the session reports again, so
 * it doubles as the `useSyncExternalStore` snapshot for the panel's status.
 */
export function photorealStats(): PhotorealStats | null {
  return lastStats;
}

/** Called each viewer frame so the session follows sun/time-of-day edits. */
export function notifyPhotorealFrame(): void {
  session?.refreshEnvironment();
}

/** Capture the currently presented Render image as a PNG Blob, or null when Render is not showing an image. */
export function capturePhotorealPng(): Promise<Blob | null> {
  return session ? session.capturePng() : Promise.resolve(null);
}

/** A stopped Render can fall through to the raster Screenshot path. */
export async function capturePhotorealScreenshot(): Promise<Blob | null> {
  try {
    return await capturePhotorealPng();
  } catch (error) {
    if (isAbortError(error) && (!photorealActive() || !photorealStats()?.presented)) return null;
    throw error;
  }
}

/** The viewport in the device pixels Render mode traces it at. */
export function photorealViewportSize(): PhotorealExportSize | null {
  const canvas = registration?.renderer.getCanvas();
  return canvas ? photorealTraceSize(canvas) : null;
}

/** The Render worker's limits for a still, once Render mode has started. */
export function photorealExportLimits(): PhotorealExportLimits | null {
  return session?.exportLimits() ?? null;
}

/**
 * Render a fixed-size still of the current view (#12437), starting Render
 * mode first if it is off. The viewport keeps its own Render image unless the
 * still commits changes it lacks, which restarts the viewport's trace.
 */
export function exportPhotorealStill(
  size: PhotorealExportSize,
  alpha: boolean,
  onProgress: (progress: PhotorealExportProgress) => void = () => {},
  signal?: AbortSignal,
): Promise<Blob> {
  return exportPhotoreal(size, signal, (current) => current.exportStill(size, alpha, onProgress, signal));
}

/**
 * Render a video (#12438), one sampled camera per frame, as `exportPhotorealStill`
 * renders a still.
 */
export function exportPhotorealVideo(
  size: PhotorealExportSize,
  frames: readonly CameraViewpoint[],
  video: Omit<PhotorealAnimation, 'cameras'>,
  onProgress: (progress: PhotorealExportProgress) => void = () => {},
  signal?: AbortSignal,
): Promise<Blob> {
  return exportPhotoreal(size, signal, (current) => {
    const cameras = photorealVideoCameras(frames, registration?.renderer.getCamera().getLensShift() ?? { x: 0, y: 0 });
    return current.exportStill(size, false, onProgress, signal, { ...video, cameras });
  }, () => {
    if (!frames.length) throw new Error('Render video export needs a camera per frame.');
  });
}

async function exportPhotoreal(
  size: PhotorealExportSize,
  signal: AbortSignal | undefined,
  run: (session: PhotorealSession) => Promise<Blob>,
  validate?: () => void,
): Promise<Blob> {
  signal?.throwIfAborted();
  // A size no device takes (a fraction, below the minimum) is refused before Render mode starts.
  const shape = photorealExportSizeProblem(size, PHOTOREAL_UNKNOWN_LIMITS);
  if (shape) throw new PhotorealExportSizeError(shape, PHOTOREAL_UNKNOWN_LIMITS);
  validate?.();
  const ticket = generation; // a stop, then another start, must not revive this export
  // Stop works while Render mode starts; the start itself carries on.
  let detach = () => {};
  const aborted = signal && new Promise<never>((_, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    detach = () => signal.removeEventListener('abort', onAbort);
  });
  try {
    await (aborted ? Promise.race([startPhotorealAttempt(), aborted]) : startPhotorealAttempt());
  } finally {
    detach();
  }
  if (!session || generation !== ticket) throw new DOMException('Render mode stopped before the export started.', 'AbortError');
  const limits = session.exportLimits();
  const problem = limits && photorealExportSizeProblem(size, limits);
  if (problem) throw new PhotorealExportSizeError(problem, limits);
  return run(session);
}

type AutomationHandle = {
  start: typeof startPhotoreal; stop: typeof stopPhotoreal; stats: typeof photorealStats; exportStill: typeof exportPhotorealStill;
};

/** Register the viewport's renderer; returns the unregister function. */
export function registerPhotorealHost(
  renderer: Renderer,
  renderOptions: () => RenderOptions,
  worldContext?: () => boolean,
): () => void {
  const entry: Registration = { renderer, renderOptions, worldContext };
  if (registration) endSession(false);
  parking.clear();
  registration = entry;
  const handle: AutomationHandle = { start: startPhotoreal, stop: stopPhotoreal, stats: photorealStats, exportStill: exportPhotorealStill };
  const global = globalThis as { __ifcLitePhotoreal?: AutomationHandle };
  global.__ifcLitePhotoreal = handle;
  notify();
  return () => {
    if (registration !== entry) return;
    endSession(false);
    parking.clear();
    registration = null;
    if (global.__ifcLitePhotoreal === handle) delete global.__ifcLitePhotoreal;
    notify();
  };
}
