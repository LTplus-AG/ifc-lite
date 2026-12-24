/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shapes that the scene moves after they were stored (#14895). Exploded, the gizmo and a shared session move an
 * element in place, and the stored copy does not see it. The two kinds of shapes need different answers:
 *
 * - A flat mesh is moved by writing into its arrays, so its model is stored again before it can be released
 *   (`Tracked.rewritten`). A release empties the arrays, and from then on the scene cannot move the mesh either.
 *   Each stored mesh keeps the storey lift it holds as a number, and is read at the lift that counts then.
 * - A GPU instance is moved in the scene alone, before and after a release. Its shard is stored as it came, and the
 *   moves are kept beside it (`StoredPlacement.instanceMoves`) and applied when it is read. An element that was deleted
 *   or meshed again has no instances any more; its shard still holds them, so they are left out when it is read.
 */

import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import type { InstanceFrame, SceneContents } from '@ifc-lite/renderer/core';
import { liftInShard, liftNewInstancedOccurrences } from '@/lib/level-arrival';

export type Move = readonly [number, number, number];
/**
 * Per global id, how far its instances stand from where they were stored. In the axes of the stored shard, turned to
 * Y up: a heading or an alignment is applied after it, so the moves stay right when one of them changes (#14862).
 */
export type InstanceMoves = ReadonlyMap<number, Move>;

export interface ShapeMoveListener {
  /** The position arrays of these flat meshes were written in place: each array with the element it was written for. */
  rewritten(positions: ReadonlyMap<Float32Array, number>): void;
  /** The scene moved the instances of these elements by these amounts. */
  instancesMoved(moves: InstanceMoves): void;
  /** Instances of a model were uploaded at a storey lift that is not in their shard. */
  instancesLifted(modelId: string, lifts: InstanceMoves): void;
  /** The scene dropped the instances of these elements: deleted, or drawn as ordinary meshes from now on. */
  instancesRemoved(ids: ReadonlySet<number>): void;
  /** How far the scene has moved the instances of this model. */
  movesOf(modelId: string): InstanceMoves | undefined;
}

const listeners = new Set<ShapeMoveListener>();
export function subscribeShapeMoves(listener: ShapeMoveListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Let `apply` write flat meshes in place and tell the stored copy which arrays. `beforeWrite` is asked for each mesh first. */
export function writeShapes<T>(beforeWrite: (mesh: MeshData) => void, apply: (beforeWrite: (mesh: MeshData) => void) => T): T {
  const written = new Map<Float32Array, number>();
  try {
    return apply((mesh) => {
      beforeWrite(mesh);
      written.set(mesh.positions, mesh.expressId);
    });
  } finally {
    if (written.size > 0) for (const listener of listeners) listener.rewritten(written);
  }
}

interface MovingScene {
  isInstancedEntity?(id: number): boolean;
  /** A move as drawn, in the axes of the stored shard. */
  instancedSourceMove?(id: number, move: Move): Move | null;
}

/**
 * Let the scene `apply` moves and tell the stored copy what moved. `translations` are those moves as drawn, null for turns, which leave
 * instances alone. `beforeWrite` is asked for each flat mesh about to be written.
 */
export function moveShapes(
  scene: MovingScene, translations: InstanceMoves | null,
  beforeWrite: (mesh: MeshData) => void, apply: (beforeWrite: (mesh: MeshData) => void) => number,
): number {
  // Asked first: only what the scene holds now is moved, and in the pose it has now.
  const instances = new Map<number, Move>();
  if (listeners.size > 0 && translations) for (const [id, move] of translations) if (scene.isInstancedEntity?.(id)) instances.set(id, scene.instancedSourceMove?.(id, move) ?? move);
  try {
    return writeShapes(beforeWrite, apply);
  } finally {
    if (instances.size > 0) for (const listener of listeners) listener.instancesMoved(instances);
  }
}

/** Take elements out of the scene and tell the stored copy which of them had instances there. */
export function removeShapes(scene: Pick<SceneContents, 'isInstancedEntity' | 'removeMeshesForEntities'>, ids: ReadonlySet<number>): void {
  const instanced = new Set([...ids].filter((id) => scene.isInstancedEntity(id)));
  scene.removeMeshesForEntities(ids);
  if (instanced.size > 0) for (const listener of listeners) listener.instancesRemoved(instanced);
}

/** Add to `lifts` how far `shard`'s instances are lifted when they are drawn in `frame`. */
export function collectInstanceLifts(
  shard: DecodedInstancedShard, currentLevelY: ReadonlyMap<number, number> | undefined, frame: InstanceFrame | null, lifts = new Map<number, Move>(),
): Map<number, Move> {
  if (listeners.size > 0 && currentLevelY?.size) for (const instance of shard.instances) {
    const y = currentLevelY.get(instance.entityId);
    if (y && !lifts.has(instance.entityId)) lifts.set(instance.entityId, liftInShard(instance, y, frame));
  }
  return lifts;
}

/** Tell the stored copy how far instances were lifted when they were uploaded ({@link collectInstanceLifts}). */
export function noteInstancesLifted(modelId: string, lifts: InstanceMoves): void {
  if (lifts.size > 0) for (const listener of listeners) listener.instancesLifted(modelId, lifts);
}

/**
 * Put a newly decoded `shard` where its elements are: at their storey lift, and a later part of an element that was
 * moved before at the place of the other parts. The stored copy has one move per element, so both must agree.
 * `frame` is the alignment it is about to be drawn in (`liftNewInstancedOccurrences`).
 */
export function placeArrivingShard(modelId: string, shard: DecodedInstancedShard, currentLevelY: ReadonlyMap<number, number>, frame?: InstanceFrame | null): DecodedInstancedShard {
  const moves = [...listeners].map((listener) => listener.movesOf(modelId)).find(Boolean) ?? new Map<number, Move>();
  liftNewInstancedOccurrences(shard, currentLevelY, frame, moves);
  return movedShard(shard, moves);
}

/**
 * `shard` with its instances where the scene has them. The shard is left alone. The move is kept apart from the f32
 * transform (Z up), as the scene keeps it in f64: at national-grid coordinates f32 has no room for a centimetre.
 */
export function movedShard(shard: DecodedInstancedShard, moves: InstanceMoves): DecodedInstancedShard {
  if (moves.size === 0 || !shard.instances.some(({ entityId }) => moves.has(entityId))) return shard;
  return { ...shard, instances: shard.instances.map((instance) => {
    const move = moves.get(instance.entityId);
    if (!move) return instance;
    return { ...instance, offset: [move[0], -move[2], move[1]] };
  }) };
}

/** `shard` without the instances the scene dropped. The shard is left alone. */
export function remainingShard(shard: DecodedInstancedShard, removed: ReadonlySet<number>): DecodedInstancedShard {
  if (removed.size === 0 || !shard.instances.some(({ entityId }) => removed.has(entityId))) return shard;
  return { ...shard, instances: shard.instances.filter(({ entityId }) => !removed.has(entityId)) };
}
