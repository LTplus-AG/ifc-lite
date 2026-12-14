/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Typed view of the scene state `replayReleasedGeometry` (#10264) works on, without `as unknown as`.
 *
 * `SceneContents` (what `renderer.getScene()` publishes) stays free of the internal fragment arrays
 * and bounds maps. Replay reads them structurally from the scene object itself, exactly as the
 * former cast did: there is no registry, so a real `Scene` from another loaded copy of this package,
 * or a transparent `Proxy` or forwarding facade over one, still qualifies. A custom adapter that
 * lacks them fails only where the cast would have failed: on its first recorded batch.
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

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/**
 * Whether `scene` carries `Scene`'s replay state. Checked through plain reads of the object itself
 * (one `get` per field, never `in`), the same access the former cast made, so a transparent
 * `Proxy`, a forwarding facade or a scene from another package copy all qualify.
 */
export function isSceneReplayHost<T extends object>(scene: T): scene is T & SceneReplayHost {
  if (!Array.isArray(Reflect.get(scene, 'streamingFragments'))) return false;
  if (!Array.isArray(Reflect.get(scene, 'batchedMeshes'))) return false;
  if (!isObject(Reflect.get(scene, 'boundingBoxes'))) return false;
  const translations: unknown = Reflect.get(scene, 'modelTranslations');
  return isObject(translations) && isObject(Reflect.get(translations, 'releasedEntities'));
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

/** The scene's replay state, or a `TypeError` for a scene without it (a custom `SceneContents` adapter). */
export function requireSceneReplayHost<T extends object>(scene: T): T & SceneReplayHost {
  if (isSceneReplayHost(scene)) return scene;
  throw new TypeError('replayReleasedGeometry: the scene has no released-geometry replay state');
}
