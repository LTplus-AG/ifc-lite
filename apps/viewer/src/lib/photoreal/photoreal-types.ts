/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Public shapes of the Render mode session (#12386), importable without loading MuTracer. */

import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import type { PhotorealBlocker } from './photoreal-watch.js';
import type { PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';

export interface PhotorealStats {
  status: string;
  samples: number;
  triangles: number;
  groups: number;
  pieces: number;
  backend: 'worker';
  /** Render uses a worker-owned device. Retained for existing diagnostic consumers. */
  sharedDevice: false;
  /** Accepted initial and rebuild scans, including unchanged scans. */
  completedScans: number;
  /** Geometry sent to the worker. Starts at one for the initial scene. */
  sceneRevision: number;
  /** Last completed scene actually revealed in the viewer. Zero until first image. */
  presentedSceneRevision: number;
  /** True while the Render overlay currently presents an image on screen. */
  presented: boolean;
  collectMs: number;
  firstSampleMs: number | null;
  /** Last change of the traced view (a camera stop, light, quality, the first trace) → finished image, ms. */
  settleToSmoothMs: number | null;
  /** True while the tracer is paused for navigation. */
  paused: boolean;
  sunClamped: boolean;
  /** The chosen HDRI could not be decoded; the sky is lighting the scene. */
  hdriFailed: boolean;
}

export interface PhotorealSessionOptions {
  renderer: Renderer;
  /** The viewer's frame options (visibility, environment), read on each sync. */
  renderOptions: () => RenderOptions;
  /** The active project settings and its restored environment asset. */
  settings: () => PhotorealSettings;
  hdri: () => PhotorealHdri | null;
  onStats?: (stats: PhotorealStats) => void;
  /**
   * The viewer now shows something Render mode cannot reproduce (a section
   * or world context) or nothing at all. The host stops the session. The
   * session re-collects geometry and visibility edits itself.
   */
  onInvalidated?: (reason: PhotorealBlocker) => void;
  /** The view is composited into a world context (the Cesium globe) Render cannot trace. */
  worldContext?: () => boolean;
  /** Tracing failed after start (device loss, out of memory, pipeline error). */
  onError?: (error: Error) => void;
}

export function initialPhotorealStats(): PhotorealStats {
  return {
    status: 'preparing', samples: 0, triangles: 0, groups: 0, pieces: 0,
    backend: 'worker', sharedDevice: false, completedScans: 0, sceneRevision: 0, presentedSceneRevision: 0, presented: false,
    collectMs: 0, firstSampleMs: null, settleToSmoothMs: null, paused: false, sunClamped: false, hdriFailed: false,
  };
}
