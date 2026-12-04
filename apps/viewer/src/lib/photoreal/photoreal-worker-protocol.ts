/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerCameraSnapshot } from './photoreal-camera.js';
import type { PhotorealSceneData } from './photoreal-scene.js';
import type { SkySunMapping } from './photoreal-sun.js';

export interface PhotorealWorkerView {
  revision: number;
  camera: ViewerCameraSnapshot;
  sun: SkySunMapping;
  width: number;
  height: number;
}

export type PhotorealWorkerCommand =
  | { type: 'init'; canvas: OffscreenCanvas; maxSamples: number }
  | { type: 'scene'; scene: PhotorealSceneData }
  | { type: 'run'; view: PhotorealWorkerView }
  | { type: 'pause' };

export type PhotorealWorkerUpdate =
  | { type: 'status'; revision: number; status: string }
  | { type: 'sample'; revision: number; samples: number };

export type PhotorealWorkerEvent =
  | PhotorealWorkerUpdate
  | { type: 'ready' }
  | { type: 'error'; message: string };
