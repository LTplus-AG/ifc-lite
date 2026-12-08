/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerCameraSnapshot } from './photoreal-camera.js';
import type { PhotorealSceneData } from './photoreal-scene.js';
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

export type PhotorealWorkerCommand =
  | { type: 'init'; canvas: OffscreenCanvas }
  | { type: 'scene'; scene: PhotorealSceneData }
  | { type: 'hdri'; hdri: PhotorealHdri | null }
  | { type: 'display'; settings: PhotorealSettings }
  | { type: 'run'; view: PhotorealWorkerView }
  | { type: 'pause' }
  | { type: 'capture'; requestId: number };

export type PhotorealWorkerUpdate =
  | { type: 'status'; revision: number; status: string }
  | { type: 'environment'; revision: number; hdriFailed: boolean; sunClamped: boolean }
  | { type: 'sample'; revision: number; samples: number };

export type PhotorealWorkerEvent =
  | PhotorealWorkerUpdate
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'captured'; requestId: number; blob: Blob | null; error?: string };
