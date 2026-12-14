/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Typed view of the scene state `replayReleasedGeometry` (#10264) works on, without `as unknown as`.
 *
 * `SceneContents` (what `renderer.getScene()` publishes) stays free of the internal fragment arrays
 * and bounds maps. Replay reaches them through `sceneReplayHost(scene)`: every access is exactly
 * one plain property read (or write) on the scene object itself, so replay makes the accesses the
 * former cast made, in the same order and number. One rule for every field: values are held opaque,
 * as the cast held them, and narrowed (`fragmentSet`, `fragments`, `fragmentArray`, `boundsMap`,
 * `entityBoundsMap`) only where an operation needs their shape, throwing a `TypeError` where that
 * operation on the cast's value would have thrown. There is no registry and no `in` check, so a real
 * `Scene` from another loaded copy of this package, a transparent `Proxy` or forwarding facade over
 * one (object or function target), and a custom adapter carrying none or only some of this state
 * all take the path they took under the cast.
 */

import type { Scene } from './scene.js';
import type { BoundingBox } from './scene-raycaster.js';

export type BatchedFragment = Scene['batchedMeshes'][number];
type EntityBounds = Map<number, Map<number, BoundingBox>>;

/** `Scene`'s fragment lists and bounds, every field opaque (its replay epoch is read on its own: `sceneReplayEpoch`). */
export interface SceneReplayHost {
  streamingFragments: unknown;
  batchedMeshes: unknown;
  boundingBoxes: unknown;
  readonly modelTranslations: { releasedEntities: unknown };
}

/** An object or a function: what a method call needs (a Proxy over a function is callable). */
const isObject = (value: unknown): value is object => (typeof value === 'object' && value !== null) || typeof value === 'function';

/** `target[key]` as plain JS reads it: a `TypeError` on `null`/`undefined`, primitives read through their wrapper. */
function read(target: unknown, key: string): unknown {
  if (target === null || target === undefined) throw new TypeError(`replayReleasedGeometry: cannot read '${key}' of ${String(target)}`);
  return Reflect.get(Object(target), key, target);
}

/** `target[key] = value` as a strict-mode assignment makes it: a `TypeError` when it is refused. */
function write(target: unknown, key: string, value: unknown): void {
  if (target === null || target === undefined || !Reflect.set(Object(target), key, value, target)) {
    throw new TypeError(`replayReleasedGeometry: cannot assign '${key}' of the scene's replay state`);
  }
}

class TranslationsView {
  constructor(private readonly target: unknown) {}
  get releasedEntities(): unknown { return read(this.target, 'releasedEntities'); }
  set releasedEntities(value: unknown) { write(this.target, 'releasedEntities', value); }
}

class SceneReplayView implements SceneReplayHost {
  constructor(private readonly scene: object) {}
  get streamingFragments(): unknown { return read(this.scene, 'streamingFragments'); }
  set streamingFragments(value: unknown) { write(this.scene, 'streamingFragments', value); }
  get batchedMeshes(): unknown { return read(this.scene, 'batchedMeshes'); }
  set batchedMeshes(value: unknown) { write(this.scene, 'batchedMeshes', value); }
  get boundingBoxes(): unknown { return read(this.scene, 'boundingBoxes'); }
  set boundingBoxes(value: unknown) { write(this.scene, 'boundingBoxes', value); }
  get modelTranslations(): TranslationsView { return new TranslationsView(read(this.scene, 'modelTranslations')); }
}

/** The scene's replay state as a view: building it reads nothing, each access reads the scene once. */
export function sceneReplayHost(scene: object): SceneReplayHost {
  return new SceneReplayView(scene);
}

const isIterable = (value: unknown): value is Iterable<BatchedFragment> =>
  isObject(value) && typeof Reflect.get(value, Symbol.iterator) === 'function';

/** A held fragment list iterated (`for…of`); a `TypeError` where iterating the cast's value would have thrown. */
export function fragments(value: unknown): Iterable<BatchedFragment> {
  if (isIterable(value)) return value;
  throw new TypeError("replayReleasedGeometry: the scene's fragment list is not iterable");
}

/** `new Set(value)` as the cast built it: absent (`null`/`undefined`) is an empty set. */
export function fragmentSet(value: unknown): Set<BatchedFragment> {
  return new Set(value === null || value === undefined ? undefined : fragments(value));
}

/** A held fragment list used as an array (`includes`, `filter`). */
export function fragmentArray(value: unknown): BatchedFragment[] {
  if (Array.isArray(value)) return value;
  throw new TypeError("replayReleasedGeometry: the scene's fragment list is not an array");
}

const isBounds = (value: unknown): value is Map<number, BoundingBox> => isObject(value);
const isEntityBounds = (value: unknown): value is EntityBounds => isObject(value);

/** A held `boundingBoxes` value used as a map (`get`, `set`). */
export function boundsMap(value: unknown): Map<number, BoundingBox> {
  if (isBounds(value)) return value;
  throw new TypeError("replayReleasedGeometry: the scene's 'boundingBoxes' cannot be used as a map");
}

/** A held `releasedEntities` value used as a map (`get`, `set`). */
export function entityBoundsMap(value: unknown): EntityBounds {
  if (isEntityBounds(value)) return value;
  throw new TypeError("replayReleasedGeometry: the scene's 'releasedEntities' cannot be used as a map");
}

/**
 * The scene's replay epoch: one plain property read off the object, exactly as the former cast read
 * it (`undefined` when absent, e.g. a custom adapter), kept opaque (`unknown`): replay only compares
 * it for identity, whether or not the scene carries the rest of the replay state.
 */
export function sceneReplayEpoch(scene: object): unknown {
  return Reflect.get(scene, 'replayEpoch');
}
