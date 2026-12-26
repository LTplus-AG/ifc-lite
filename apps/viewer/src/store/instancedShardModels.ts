/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which models have ever handed GPU-instanced (IFNS) shards to the renderer.
 *
 * The shards are drained into renderer-owned buffers and are not kept on the
 * model, and the geometry-side signals (`instancedGeometryAabbs`, class-2
 * templates) can be absent while instances exist, e.g. an instanced entity
 * whose AABB was not finite is left out of the box map. Code that must not move
 * a model's flat meshes without its instances (the federation RTC convergence,
 * #4897) asks here. The revision also lets spatial indexing detect shard
 * delivery that occurred while its React effect was remounting (#5275).
 * Model ids are never reused, so entries are never removed, except when a
 * stored scene is withdrawn: what it drew is off the scene again.
 */

const models = new Set<string>();
const revisions = new Map<string, number>();
const withdrawn = new Map<string, number>();
let sinceReset = false;

export function noteInstancedShardModel(modelId: string): void {
  models.add(modelId);
  sinceReset = true;
  revisions.set(modelId, (revisions.get(modelId) ?? 0) + 1);
}

/**
 * Everything noted for the model up to `revision` is off the scene again: the stored scene that drew it was withdrawn.
 * Shards noted since belong to a load that took over the model id, and stay.
 */
export function noteInstancedShardsWithdrawn(modelId: string, revision = instancedShardRevision(modelId)): void {
  if (revision === instancedShardRevision(modelId)) models.delete(modelId); // flat meshes from the file can be moved onto a second model's frame
  withdrawn.set(modelId, Math.max(withdrawn.get(modelId) ?? 0, revision));
  for (const listener of withdrawalListeners) {
    try { listener(modelId, revision); } catch (error) { console.error('[instancedShardModels] withdrawal listener failed:', error); }
  }
}

type WithdrawalListener = (modelId: string, revision: number) => void;
const withdrawalListeners = new Set<WithdrawalListener>();
/** Hear of every {@link noteInstancedShardsWithdrawn}, with the revision up to which the model's shards are gone. */
export function subscribeInstancedShardWithdrawals(listener: WithdrawalListener): () => void {
  withdrawalListeners.add(listener);
  return () => { withdrawalListeners.delete(listener); };
}

/** Whether the model handed over shards after `revision`, other than those of a stored scene that was withdrawn. */
export function instancedShardsSince(modelId: string, revision: number): boolean {
  return instancedShardRevision(modelId) > Math.max(revision, withdrawn.get(modelId) ?? 0);
}

/** Every model that has handed shards to the renderer so far, a withdrawn scene's included. */
export function instancedShardModelIds(): string[] { return [...revisions.keys()]; }

export function hasInstancedShards(modelId: string): boolean {
  return models.has(modelId);
}

/** Whether any shards were handed over since the last full reset (legacy single-model wiring registers no model to ask by id). */
export function anyInstancedShards(): boolean {
  return sinceReset;
}

/** A full queue reset (session reset, clear all): shards of an earlier load must not block a later one. */
export function forgetInstancedShardsBeforeReset(): void {
  sinceReset = false;
  withdrawn.clear();
}

/** Monotonic across placement-hook remounts; a drained queue keeps no bytes. */
export function instancedShardRevision(modelId: string): number {
  return revisions.get(modelId) ?? 0;
}
