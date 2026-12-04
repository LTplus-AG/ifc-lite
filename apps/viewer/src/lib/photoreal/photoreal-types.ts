/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Public shapes of the Render mode session (#12386), importable without loading MuTracer. */

import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import type { PhotorealBlocker } from './photoreal-watch.js';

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
  collectMs: number;
  firstSampleMs: number | null;
  /** Last settle → denoised image on screen, ms. */
  settleToSmoothMs: number | null;
  /** True while the tracer is paused for navigation. */
  paused: boolean;
  sunClamped: boolean;
}

export interface PhotorealSessionOptions {
  renderer: Renderer;
  /** The viewer's frame options (visibility, environment), read on each sync. */
  renderOptions: () => RenderOptions;
  maxSamples?: number;
  onStats?: (stats: PhotorealStats) => void;
  /**
   * The viewer now shows something Render mode cannot reproduce (a section, a
   * shifted lens) or nothing at all. The host stops the session. Geometry and
   * visibility edits do not come here: the session re-collects them itself.
   */
  onInvalidated?: (reason: PhotorealBlocker) => void;
  /** The view is composited into a world context (the Cesium globe) Render cannot trace. */
  worldContext?: () => boolean;
  /** Tracing failed after start (device loss, out of memory, pipeline error). */
  onError?: (error: Error) => void;
}
