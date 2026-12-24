/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shapes that the scene moves after they were stored (#14895). Exploded, the gizmo and a shared session move an
 * element in place, and the stored copy does not see it. The two kinds of shapes need different answers:
 *
 * - A flat mesh is moved by writing into its arrays, so its model is stored again before it can be released
 *   (`Tracked.rewritten`). A release empties the arrays, and from then on the scene cannot move the mesh either.
 * - A GPU instance is moved in the scene alone, before and after a release. Its shard is stored as it came, and the
 *   moves are kept beside it (`Tracked.instanceMoves`) and applied when it is read.
 *
 * A released mesh that is drawn again or read back gets the current storey lift, so the lift that is already in its
 * stored arrays is remembered here and taken off first. A switch of Exploded draws it again (`released-redraw.ts`).
 */

import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { heldLift } from '@/lib/held-lift';
import { translatedMesh } from '@/lib/model-placement/placed-geometry';
import { releasedAncestry } from '@/lib/released-mesh-provenance';

export type Move = readonly [number, number, number];
/** Per global id, how far its instances stand from where they were stored, in the render frame (Y up). */
export type InstanceMoves = ReadonlyMap<number, Move>;

export interface ShapeMoveListener {
  /** These position arrays of flat meshes were written in place. */
  rewritten(positions: ReadonlySet<Float32Array>): void;
  /** The scene moved the instances of these elements by these amounts. */
  instancesMoved(moves: InstanceMoves): void;
  /** Instances of a model were uploaded at a storey lift that is not in their shard. */
  instancesLifted(modelId: string, lifts: ReadonlyMap<number, number>): void;
}

const listeners = new Set<ShapeMoveListener>();
export function subscribeShapeMoves(listener: ShapeMoveListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Released mesh → the storey lift its stored arrays hold. */
const liftWhenReleased = new WeakMap<MeshData, number>();

/** Let `apply` write flat meshes in place and tell the stored copy which arrays. `beforeWrite` is asked for each mesh first. */
export function writeShapes<T>(beforeWrite: (mesh: MeshData) => void, apply: (beforeWrite: (mesh: MeshData) => void) => T): T {
  const written = new Set<Float32Array>();
  try {
    return apply((mesh) => {
      beforeWrite(mesh);
      written.add(mesh.positions);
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

/** `shard` with its instances where the scene has them. IFNS transforms are row-major and Z up. The shard is left alone. */
export function movedShard(shard: DecodedInstancedShard, moves: InstanceMoves): DecodedInstancedShard {
  if (moves.size === 0 || !shard.instances.some(({ entityId }) => moves.has(entityId))) return shard;
  return { ...shard, instances: shard.instances.map((instance) => {
    const move = moves.get(instance.entityId);
    if (!move) return instance;
    const transform = instance.transform.slice();
    transform[3] += move[0];
    transform[7] -= move[2];
    transform[11] += move[1];
    return { ...instance, transform };
  }) };
}

/** Remember which lift the arrays of `meshes` hold, right before they are released: the record is per array. */
export function rememberReleasedLift(meshes: readonly MeshData[]): void {
  for (const mesh of meshes) {
    const y = heldLift(mesh);
    if (y) liftWhenReleased.set(mesh, y);
  }
}

/** The storey lift the stored copy of the released `mesh` holds. */
export function releasedLiftOf(mesh: MeshData): number {
  const own = liftWhenReleased.get(mesh);
  if (own !== undefined) return own;
  for (const source of releasedAncestry(mesh)) {
    const y = liftWhenReleased.get(source);
    if (y !== undefined) return y;
  }
  return 0;
}

/** The part of the store that says which storey lift each element has now. */
export interface AppliedLifts {
  models: ReadonlyMap<string, { ifcDataStore?: unknown }>;
  appliedEntityLevelOffsets?: ReadonlyMap<string, { store: unknown; offsets: ReadonlyMap<number, number> }>;
}

/**
 * How far the released `mesh` stands above its stored copy: the storey lift applied now, less the one stored with it
 * (#14942). Like a mesh in memory, one that carries other elements too is never lifted.
 */
export function liftSinceStored(mesh: MeshData, { models, appliedEntityLevelOffsets }: AppliedLifts): number {
  if (hostsOtherEntities(mesh)) return 0;
  let lift = 0;
  for (const [modelId, { store, offsets }] of appliedEntityLevelOffsets ?? []) {
    if (models.get(modelId)?.ifcDataStore === store) lift = offsets.get(mesh.expressId) ?? lift;
  }
  const dy = lift - releasedLiftOf(mesh);
  return Math.abs(dy) < 1e-6 ? 0 : dy; // rounding between two sums, not a lift
}

/** `readBack`, the stored shape of the released `mesh`, without the storey lift that was stored with it. */
export const withoutReleasedLift = (mesh: MeshData, readBack: MeshData): MeshData => translatedMesh(readBack, [0, -releasedLiftOf(mesh), 0]);
