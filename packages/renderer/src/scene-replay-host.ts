/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Package-internal host registry for `replayReleasedGeometry` (#10264).
 *
 * Keeps `SceneContents` (the public return type of `renderer.getScene()`) free
 * of internal fragment arrays and bounds maps while giving the lazy and eager
 * replay modules typed access to real `Scene` instances without `as unknown as`
 * casts.
 */

import type { destroyGpuResources } from './scene-geometry.js';
import type { BoundingBox } from './scene-raycaster.js';

export type BatchedFragment = Parameters<typeof destroyGpuResources>[0];

/** Internal fragment lists and released-entity bounds owned by `Scene`. */
export interface SceneReplayHost {
  streamingFragments: BatchedFragment[];
  batchedMeshes: BatchedFragment[];
  readonly replayEpoch: number;
  boundingBoxes: Map<number, BoundingBox>;
  modelTranslations: { releasedEntities: Map<number, Map<number, BoundingBox>> };
}

const replayHosts = new WeakMap<object, SceneReplayHost>();

/** Register a `Scene`'s internal replay host handle at construction time. */
export function registerSceneReplayHost(scene: object, host: SceneReplayHost): void {
  replayHosts.set(scene, host);
}

/** Resolve the internal replay host handle registered for a real `Scene`. */
export function getSceneReplayHost(scene: object): SceneReplayHost {
  const host = replayHosts.get(scene);
  if (!host) {
    throw new TypeError('replayReleasedGeometry requires a Scene instance created by @ifc-lite/renderer');
  }
  return host;
}

/**
 * Read a registered `Scene`'s current `replayEpoch`; `undefined` for any other `SceneContents`
 * (a custom adapter), so the public entry still reaches its no-device / no-pipeline checks.
 */
export function readSceneReplayEpoch(scene: object): number | undefined {
  return replayHosts.get(scene)?.replayEpoch;
}
