/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Typed view of the scene state `replayReleasedGeometry` (#10264) works on, without `as unknown as`.
 *
 * `SceneContents` (what `renderer.getScene()` publishes) stays free of the internal fragment arrays
 * and bounds maps. Replay reaches them through `sceneReplayHost(scene)`: every access is exactly
 * one plain property read (or write) on the scene object itself, so replay makes the accesses the
 * former cast made, in the same order and number. The fragment lists are checked as they are read;
 * the bounds maps are held opaque, as the cast held them while staging, and checked only where a map
 * operation needs them (`boundsMap`, `entityBoundsMap`). There is no registry and no `in` check, so
 * a real `Scene` from another loaded copy of this package, or a transparent `Proxy` or forwarding
 * facade over one (object or function target), still qualifies. A custom adapter with none of this
 * state fails with a `TypeError` on its first recorded batch, before appending, as the cast did. An
 * adapter whose fragment lists are absent or not arrays fails on that read, where the cast could
 * have passed the value through.
 */

import type { Scene } from './scene.js';
import type { BoundingBox } from './scene-raycaster.js';

export type BatchedFragment = Scene['batchedMeshes'][number];
type EntityBounds = Map<number, Map<number, BoundingBox>>;

/** `Scene`'s fragment lists and released-entity bounds (its replay epoch is read on its own: `sceneReplayEpoch`). */
export interface SceneReplayHost extends Pick<Scene, 'streamingFragments' | 'batchedMeshes'> {
  /**
   * Opaque, as the cast held it while staging: saved, swapped and restored around an append as is,
   * and checked (`boundsMap`) only where a map operation needs it.
   */
  boundingBoxes: unknown;
  /** One read of `modelTranslations`; `releasedEntities` is opaque likewise (`entityBoundsMap`). */
  readonly modelTranslations: { releasedEntities: unknown };
  /**
   * `new Set(streamingFragments)` as the cast built it: one read, and an empty set when the field is
   * absent (`null`/`undefined`), as the `Set` constructor gives, so the reads after it still happen.
   */
  streamingFragmentSet(): Set<BatchedFragment>;
}

/** An object or a function: what a property read or write needs (a Proxy over a function is callable). */
const isObject = (value: unknown): value is object => (typeof value === 'object' && value !== null) || typeof value === 'function';
const isFragments = (value: unknown): value is BatchedFragment[] => Array.isArray(value);
const isFragmentsOrAbsent = (value: unknown): value is BatchedFragment[] | null | undefined => value == null || Array.isArray(value);
const isBounds = (value: unknown): value is Map<number, BoundingBox> => isObject(value);
const isEntityBounds = (value: unknown): value is EntityBounds => isObject(value);
const isAny = (_value: unknown): _value is unknown => true;

/** One plain read of `key` off `target`, checked; a `TypeError` where the cast's access would have failed or mistyped. */
function read<T>(target: unknown, key: string, valid: (value: unknown) => value is T): T {
  if (!isObject(target)) throw new TypeError(`replayReleasedGeometry: cannot read '${key}' of the scene's replay state`);
  const value: unknown = Reflect.get(target, key);
  if (valid(value)) return value;
  throw new TypeError(`replayReleasedGeometry: the scene has no released-geometry replay state ('${key}')`);
}

/** One plain write of `key` on `target`, throwing as a strict-mode assignment does when it is refused. */
function write(target: unknown, key: string, value: unknown): void {
  if (!isObject(target) || !Reflect.set(target, key, value)) throw new TypeError(`replayReleasedGeometry: cannot assign '${key}' of the scene's replay state`);
}

class TranslationsView {
  constructor(private readonly target: unknown) {}
  get releasedEntities(): unknown { return read(this.target, 'releasedEntities', isAny); }
  set releasedEntities(value: unknown) { write(this.target, 'releasedEntities', value); }
}

class SceneReplayView implements SceneReplayHost {
  constructor(private readonly scene: object) {}
  get streamingFragments(): BatchedFragment[] { return read(this.scene, 'streamingFragments', isFragments); }
  set streamingFragments(value: BatchedFragment[]) { write(this.scene, 'streamingFragments', value); }
  streamingFragmentSet(): Set<BatchedFragment> { return new Set(read(this.scene, 'streamingFragments', isFragmentsOrAbsent)); }
  get batchedMeshes(): BatchedFragment[] { return read(this.scene, 'batchedMeshes', isFragments); }
  set batchedMeshes(value: BatchedFragment[]) { write(this.scene, 'batchedMeshes', value); }
  get boundingBoxes(): unknown { return read(this.scene, 'boundingBoxes', isAny); }
  set boundingBoxes(value: unknown) { write(this.scene, 'boundingBoxes', value); }
  /** One read of `modelTranslations`; its `releasedEntities` is read only when accessed, as the cast did. */
  get modelTranslations(): TranslationsView { return new TranslationsView(Reflect.get(this.scene, 'modelTranslations')); }
}

/** A held `boundingBoxes` value used as a map: a `TypeError` where the cast's map call would have thrown. */
export function boundsMap(value: unknown): Map<number, BoundingBox> {
  if (isBounds(value)) return value;
  throw new TypeError("replayReleasedGeometry: the scene's 'boundingBoxes' is not a map");
}

/** A held `releasedEntities` value used as a map, likewise. */
export function entityBoundsMap(value: unknown): EntityBounds {
  if (isEntityBounds(value)) return value;
  throw new TypeError("replayReleasedGeometry: the scene's 'releasedEntities' is not a map");
}

/** The scene's replay state as a view: building it reads nothing, each access reads the scene once. */
export function sceneReplayHost(scene: object): SceneReplayHost {
  return new SceneReplayView(scene);
}

/**
 * The scene's replay epoch: one plain property read off the object, exactly as the former cast read
 * it (`undefined` when absent, e.g. a custom adapter), kept opaque (`unknown`): replay only compares
 * it for identity, whether or not the scene carries the rest of the replay state.
 */
export function sceneReplayEpoch(scene: object): unknown {
  return Reflect.get(scene, 'replayEpoch');
}
