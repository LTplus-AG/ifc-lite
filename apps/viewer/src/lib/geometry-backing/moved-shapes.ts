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
 *   moves are kept beside it (`StoredPlacement.instanceMoves`) and applied when it is read.
 */

import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import type { InstanceFrame } from '@ifc-lite/renderer/core';
import { liftNewInstancedOccurrences } from '@/lib/level-arrival';

export type Move = readonly [number, number, number];
/** Per global id, how far its instances stand from where they were stored, in the render frame (Y up). */
export type InstanceMoves = ReadonlyMap<number, Move>;

export interface ShapeMoveListener {
  /** The position arrays of these flat meshes were written in place: each array with the element it was written for. */
  rewritten(positions: ReadonlyMap<Float32Array, number>): void;
  /** The scene moved the instances of these elements by these amounts. */
  instancesMoved(moves: InstanceMoves): void;
  /** Instances of a model were uploaded at a storey lift that is not in their shard. */
  instancesLifted(modelId: string, lifts: ReadonlyMap<number, number>): void;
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

interface MovingScene { isInstancedEntity?(id: number): boolean }

/**
 * Let the scene `apply` moves and tell the stored copy what moved. `translations` are those moves, null for turns, which leave
 * instances alone. `beforeWrite` is asked for each flat mesh about to be written.
 */
export function moveShapes(
  scene: MovingScene, translations: InstanceMoves | null,
  beforeWrite: (mesh: MeshData) => void, apply: (beforeWrite: (mesh: MeshData) => void) => number,
): number {
  // Asked first: only what the scene holds now is moved.
  const instances = new Map<number, Move>();
  if (listeners.size > 0 && translations) for (const [id, move] of translations) if (scene.isInstancedEntity?.(id)) instances.set(id, move);
  try {
    return writeShapes(beforeWrite, apply);
  } finally {
    if (instances.size > 0) for (const listener of listeners) listener.instancesMoved(instances);
  }
}

/** Tell the stored copy at which lift instances of `ids` were uploaded. */
export function noteInstancesLifted(modelId: string, ids: Iterable<number>, currentLevelY: ReadonlyMap<number, number> | undefined): void {
  if (listeners.size === 0 || !currentLevelY?.size) return;
  const lifts = new Map<number, number>();
  for (const id of ids) {
    const y = currentLevelY.get(id);
    if (y) lifts.set(id, y);
  }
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
