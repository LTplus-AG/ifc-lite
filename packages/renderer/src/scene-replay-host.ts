/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Typed view of the scene state `replayReleasedGeometry` (#10264) works on, without `as unknown as`.
 *
 * `SceneContents` (what `renderer.getScene()` publishes) stays free of the internal fragment arrays
 * and bounds maps. Replay reads them structurally from the scene object itself, exactly as the
 * former cast did: there is no registry, so a real `Scene` from another loaded copy of this package,
 * or a transparent `Proxy` over one, still qualifies. A custom adapter that lacks them gets
 * `undefined`, and replay then takes the same path it always took for such a scene.
 */

import type { destroyGpuResources } from './scene-geometry.js';
import type { BoundingBox } from './scene-raycaster.js';

export type BatchedFragment = Parameters<typeof destroyGpuResources>[0];

/** Internal fragment lists and released-entity bounds owned by `Scene` (its replay epoch is read on its own: `sceneReplayEpoch`). */
export interface SceneReplayHost {
  streamingFragments: BatchedFragment[];
  batchedMeshes: BatchedFragment[];
  boundingBoxes: Map<number, BoundingBox>;
  modelTranslations: { releasedEntities: Map<number, Map<number, BoundingBox>> };
}

/** Whether `scene` carries `Scene`'s replay state (checked on the object itself, so wrappers and package copies pass). */
export function isSceneReplayHost<T extends object>(scene: T): scene is T & SceneReplayHost {
  if (!('streamingFragments' in scene) || !Array.isArray(scene.streamingFragments)) return false;
  if (!('batchedMeshes' in scene) || !Array.isArray(scene.batchedMeshes)) return false;
  if (!('boundingBoxes' in scene) || typeof scene.boundingBoxes !== 'object' || scene.boundingBoxes === null) return false;
  if (!('modelTranslations' in scene)) return false;
  const translations = scene.modelTranslations;
  return typeof translations === 'object' && translations !== null && 'releasedEntities' in translations;
}

/**
 * The scene's replay epoch: one plain property read off the object, exactly as the former cast read
 * it (`undefined` when absent, e.g. a custom adapter), kept opaque (`unknown`): replay only compares
 * it for identity, whether or not the scene carries the rest of the replay state.
 */
export function sceneReplayEpoch(scene: object): unknown {
  const epoch: unknown = Reflect.get(scene, 'replayEpoch');
  return epoch;
}

/** The scene's own replay state, or `undefined` for a custom `SceneContents` adapter. */
export function sceneReplayHost<T extends object>(scene: T): (T & SceneReplayHost) | undefined {
  return isSceneReplayHost(scene) ? scene : undefined;
}
