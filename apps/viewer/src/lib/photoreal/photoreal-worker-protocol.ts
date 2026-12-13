/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerCameraSnapshot } from './photoreal-camera.js';
import type { PhotorealExportLimits } from './photoreal-export-size.js';
import { isFreshGroup, type PhotorealSceneData } from './photoreal-scene.js';
import type { PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';

export interface PhotorealWorkerView {
  revision: number;
  /** Changes with everything but the camera: scene, trace settings, sun, HDRI and size. */
  epoch: string;
  camera: ViewerCameraSnapshot;
  sun: [number, number, number];
  settings: PhotorealSettings;
  width: number;
  height: number;
  /** The display's frame period measured on the main thread, once known. */
  framePeriodMs?: number;
}

/** A camera per frame, encoded as video (#12438). */
export interface PhotorealAnimation {
  /** Opaque MP4 background override. Never mutates the live Render settings. */
  background?: 'viewer' | 'sky';
  cameras: ViewerCameraSnapshot[];
  fps: number;
}

/** One fixed-size still (#12437), or with `animation` a video of its frames. */
export interface PhotorealExportRequest {
  id: number;
  view: Omit<PhotorealWorkerView, 'revision' | 'epoch'>;
  /** CSS colour composited behind the image; null keeps the traced alpha. */
  backdrop: string | null;
  animation?: PhotorealAnimation;
}

export interface PhotorealExportProgress {
  stage: 'pilot' | 'final' | 'denoising';
  samples: number;
  targetSamples: number;
  /** A video's frame being traced, from 0, and its frame count. */
  frame?: number;
  frames?: number;
}

export type PhotorealExportEvent =
  | { type: 'export-progress'; id: number; progress: PhotorealExportProgress }
  | { type: 'export-done'; id: number; blob: Blob }
  | { type: 'export-error'; id: number; message: string; aborted: boolean };

export type PhotorealWorkerCommand =
  | { type: 'init'; canvas: OffscreenCanvas }
  | { type: 'scene'; scene: PhotorealSceneData }
  | { type: 'hdri'; hdri: PhotorealHdri | null }
  | { type: 'display'; settings: PhotorealSettings }
  | { type: 'run'; view: PhotorealWorkerView }
  | { type: 'pause' }
  | { type: 'capture'; requestId: number }
  | { type: 'export'; request: PhotorealExportRequest }
  | { type: 'export-cancel'; id: number };

export type PhotorealWorkerUpdate =
  | { type: 'status'; revision: number; status: string }
  | { type: 'environment'; revision: number; hdriFailed: boolean; sunClamped: boolean }
  | { type: 'sample'; revision: number; samples: number };

export type PhotorealWorkerEvent =
  | PhotorealWorkerUpdate
  | PhotorealExportEvent
  | { type: 'ready'; limits: PhotorealExportLimits }
  | { type: 'error'; message: string }
  | { type: 'captured'; requestId: number; blob: Blob | null; error?: string };

/**
 * Queue a command while a still renders. Only the latest of each command
 * matters once it ends, so one of each is kept since the last queued still,
 * which must still see the commands that arrived before it. A scene sends only
 * changed groups and retains the rest from the scene before it (#12593), so an
 * earlier queued scene is merged into the later one, not dropped.
 */
export function queueBehindStill(queued: PhotorealWorkerCommand[], command: PhotorealWorkerCommand): void {
  if (command.type !== 'export' && command.type !== 'capture') {
    const since = queued.map((entry) => entry.type === 'export' || entry.type === 'capture').lastIndexOf(true) + 1;
    // Every earlier one: cancelling a queued still merges two segments.
    for (let i = queued.length - 1; i >= since; i--) {
      const earlier = queued[i];
      if (earlier.type !== command.type) continue;
      if (earlier.type === 'scene' && command.type === 'scene') command = mergeSceneDelta(earlier.scene, command);
      queued.splice(i, 1);
    }
  }
  queued.push(command);
}

/** `later` with the groups it retains from `earlier` filled in where `earlier` sent them fresh. */
function mergeSceneDelta(earlier: PhotorealSceneData, later: Extract<PhotorealWorkerCommand, { type: 'scene' }>): PhotorealWorkerCommand {
  const fresh = new Map(earlier.groups.filter(isFreshGroup).map((group) => [group.id, group]));
  const groups = later.scene.groups.map((group) => (isFreshGroup(group) ? group : fresh.get(group.id) ?? group));
  return { ...later, scene: { ...later.scene, groups } };
}
