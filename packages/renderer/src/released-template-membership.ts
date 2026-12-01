/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The instanced template membership a released-scene recovery must restore
 * (#10264), kept on the scene across unsuccessful attempts: a failed attempt's
 * reset already removed the templates, so a retry cannot read them back. Every
 * reshape of the scene updates it exactly as it updates the templates
 * themselves (a rebuild keeps only the present models, a removal drops one),
 * and a `clear()` (new content) forgets it. A successful recovery forgets it.
 *
 * Every change to a scene's template membership (a direct removal, a rebuild's present set, a clear,
 * or a recovery keeping its set) moves the scene's membership revision: a recovery that captured
 * its set at one revision is stale once it moves, so it never restages over a membership that
 * changed while it awaited the backing.
 */

const kept = new WeakMap<object, Set<number>>();
const revisions = new WeakMap<object, number>();
const moved = (scene: object) => revisions.set(scene, (revisions.get(scene) ?? 0) + 1);

/** The scene's template membership revision. */
export function releasedMembershipRevision(scene: object): number { return revisions.get(scene) ?? 0; }
export function keepReleasedMembership(scene: object, indices: Iterable<number>): void { kept.set(scene, new Set(indices)); moved(scene); }
export function keptReleasedMembership(scene: object): ReadonlySet<number> | undefined { return kept.get(scene); }
export function forgetReleasedMembership(scene: object): void { kept.delete(scene); moved(scene); }

/** A reshape that keeps only `present` models' templates. */
export function keepPresentInReleasedMembership(scene: object, present: ReadonlySet<number>): void {
  moved(scene);
  const indices = kept.get(scene);
  if (indices) for (const index of [...indices]) if (!present.has(index)) indices.delete(index);
}

/** One model's templates were removed. */
export function dropFromReleasedMembership(scene: object, modelIndex: number): void { kept.get(scene)?.delete(modelIndex); moved(scene); }

/**
 * Whether the scene's content still awaits a released rebuild: kept from a recovery's first attempt
 * until it succeeds or a `clear()` brings new content. Its reset leaves no CPU piece to restore, so
 * until then the scene is released whatever its flags say.
 */
function awaitsReleasedRebuild(scene: object): boolean { return kept.has(scene); }

/**
 * The scene's reshape hooks, installed by the first released-scene recovery (this module loads with it):
 * before any recovery nothing is kept and no revision is read, so the scene calls nothing.
 */
export const releasedMembershipHooks = { drop: dropFromReleasedMembership, forget: forgetReleasedMembership, keepPresent: keepPresentInReleasedMembership, awaitsRebuild: awaitsReleasedRebuild };
export type ReleasedMembershipHooks = typeof releasedMembershipHooks;
