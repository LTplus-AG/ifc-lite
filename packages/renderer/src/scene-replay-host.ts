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
 * as the cast held them, and used only by the operation the cast's code applied to them: `fragmentSet`
 * (`new Set`), `fragments` (`for…of`), `fragmentsInclude` / `fragmentsWithout` (`includes` /
 * `filter`, one method read and call each), `boundsMap` / `entityBoundsMap` (`get` / `set`), each
 * throwing a `TypeError` where that operation on the cast's value would have thrown. There is no registry and no `in` check, so a real
 * `Scene` from another loaded copy of this package, a transparent `Proxy` or forwarding facade over
 * one (object or function target), and a custom adapter carrying none or only some of this state
 * all take the path they took under the cast.
 */

import type { Scene } from './scene.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { ReleasedPieceMapRegistry } from './released-entity-bounds.js';
import { readProperty as read } from './scene-replay-epoch.js';

export { sceneReplayEpoch } from './scene-replay-epoch.js';

export type BatchedFragment = Scene['batchedMeshes'][number];
type EntityBounds = Map<number, Map<number, BoundingBox>>;

/** `Scene`'s fragment lists and bounds, every field opaque (its replay epoch is read on its own: `sceneReplayEpoch`). */
export interface SceneReplayHost {
  streamingFragments: unknown;
  batchedMeshes: unknown;
  boundingBoxes: unknown;
  readonly modelTranslations: {
    releasedEntities: unknown;
    readonly releasedPieceBoxes: unknown;
    offset(modelIndex: number): readonly [number, number, number] | undefined;
  };
}

/** An object or a function: what a method call needs (a Proxy over a function is callable). */
const isObject = (value: unknown): value is object => (typeof value === 'object' && value !== null) || typeof value === 'function';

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
  get releasedPieceBoxes(): unknown { return read(this.target, 'releasedPieceBoxes'); }
  offset(modelIndex: number): readonly [number, number, number] | undefined {
    const fn = read(this.target, 'get');
    if (typeof fn !== 'function') return undefined;
    const value: unknown = Reflect.apply(fn, this.target, [modelIndex]);
    return Array.isArray(value) && value.length >= 3 ? [Number(value[0]), Number(value[1]), Number(value[2])] : undefined;
  }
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

/** `value[method](...args)` as plain JS calls it: one read of the method, a `TypeError` when it is not callable. */
function invoke(value: unknown, method: PropertyKey, args: readonly unknown[]): unknown {
  const fn = read(value, method);
  if (typeof fn !== 'function') throw new TypeError(`replayReleasedGeometry: the scene's fragment list has no callable '${String(method)}'`);
  return Reflect.apply(fn, value, args);
}

/** A held fragment list as `for…of` takes it: its `[Symbol.iterator]` read once, here, and called with it as receiver. */
export function fragments(value: unknown): Iterable<BatchedFragment> {
  const iterator = read(value, Symbol.iterator);
  if (typeof iterator !== 'function') throw new TypeError("replayReleasedGeometry: the scene's fragment list is not iterable");
  return { [Symbol.iterator]: () => Reflect.apply(iterator, value, []) };
}

/** `new Set(value)` as the cast built it: absent (`null`/`undefined`) is an empty set. */
export function fragmentSet(value: unknown): Set<BatchedFragment> {
  return new Set(value === null || value === undefined ? undefined : fragments(value));
}

/** `value.includes(fragment)`. */
export function fragmentsInclude(value: unknown, fragment: BatchedFragment): unknown {
  return invoke(value, 'includes', [fragment]);
}

/** `value.filter((fragment) => !gone.has(fragment))`. */
export function fragmentsWithout(value: unknown, gone: ReadonlySet<BatchedFragment>): unknown {
  return invoke(value, 'filter', [(fragment: BatchedFragment) => !gone.has(fragment)]);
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

function isPieceMapRegistry(value: unknown): value is ReleasedPieceMapRegistry {
  return isObject(value)
    && typeof read(value, 'get') === 'function'
    && typeof read(value, 'set') === 'function'
    && typeof read(value, 'delete') === 'function';
}

/** A held `releasedPieceBoxes` WeakMap when the host provides one (absent on custom/partial adapters). */
export function releasedPieceRegistry(value: unknown): ReleasedPieceMapRegistry | undefined {
  return isPieceMapRegistry(value) ? value : undefined;
}

const EPHEMERAL_CONSOLIDATE_SCOPE = Symbol.for('ifc-lite.renderer.ephemeralConsolidateScope');

/** Replay-scoped ownership hooks so GPU consolidation merges only this replay's fragments and tracks exact replacements (#15080). */
export interface EphemeralConsolidateScope {
  readonly allowed: ReadonlySet<BatchedFragment>;
  onReplaced(sources: readonly BatchedFragment[], replacement: BatchedFragment): void;
  shouldCommit(): boolean;
}

/** Attach or clear the active replay's consolidation scope on `scene` (works across proxies and separate package copies). */
export function setEphemeralConsolidateScope(scene: object, scope: EphemeralConsolidateScope | undefined): void {
  Reflect.set(scene, EPHEMERAL_CONSOLIDATE_SCOPE, scope);
}

/** Read the active replay's consolidation scope from `scene`, if one is installed. */
export function readEphemeralConsolidateScope(scene: object): EphemeralConsolidateScope | undefined {
  const value: unknown = Reflect.get(scene, EPHEMERAL_CONSOLIDATE_SCOPE);
  if (typeof value !== 'object' || value === null) return undefined;
  const allowed: unknown = Reflect.get(value, 'allowed');
  const onReplaced: unknown = Reflect.get(value, 'onReplaced');
  const shouldCommit: unknown = Reflect.get(value, 'shouldCommit');
  if (!(allowed instanceof Set) || typeof onReplaced !== 'function' || typeof shouldCommit !== 'function') return undefined;
  return {
    allowed,
    onReplaced: (sources, replacement) => { Reflect.apply(onReplaced, value, [sources, replacement]); },
    shouldCommit: () => Boolean(Reflect.apply(shouldCommit, value, [])),
  };
}
