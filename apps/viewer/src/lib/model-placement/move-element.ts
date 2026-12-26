/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityWorldAabb } from '@ifc-lite/geometry';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import type { ViewerState } from '@/store/index.js';
import type { FederatedModel } from '@/store/types';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { alignedMove, displayedMove, type Move } from './displayed-move.js';
import { modelRotationBaker } from './rotation-bake.js';

type MoveState = Pick<ViewerState, 'models' | 'modelPlacement' | 'setPendingMeshTranslations'> & Partial<Pick<ViewerState, 'pendingElementMoves'>>;

/** A stored copy of a mesh, moved. The arrays belong to the copy, so they are written in place. */
export function moveStoredCopy(positions: Float32Array, box: EntityWorldAabb | undefined, [x, y, z]: Move): EntityWorldAabb | undefined {
  for (let i = 0; i < positions.length; i += 3) { positions[i] += x; positions[i + 1] += y; positions[i + 2] += z; }
  return box && { min: [box.min[0] + x, box.min[1] + y, box.min[2] + z], max: [box.max[0] + x, box.max[1] + y, box.max[2] + z] };
}

let holding = false;
/** Moves made since `holdElementMoves`, in the order they were made. */
interface HeldMove { modelId: string; globalId: number; move: Move; /** The mark of the queue it was released to. */ wait?: object }
let held: HeldMove[] = [];

/**
 * Show no move from here until `releaseElementMoves` (#14907).
 *
 * A re-alignment takes headings off, restores copies and aligns them again, and
 * may wait for a download in between. A move shown meanwhile would be turned
 * for a state the geometry is not in. The edit itself is saved at once.
 */
export function holdElementMoves(): void { holding = true; }

/** Forget the waiting moves of closed models. A file opened again keeps its model's id, but not the edits. */
export function dropMovesOfClosedModels(models: ReadonlyMap<string, unknown>): void {
  if (held.length > 0) held = held.filter(({ modelId }) => models.has(modelId));
}

/**
 * Ask when the file is read to mesh elements again. The answer forgets their moves and turns that were waiting then: the
 * new meshes have them, and they would count twice. One made since is not in the meshes, so it stays, also when a move
 * joined one of those.
 */
export function movesInFile(state: () => MoveState & Pick<ViewerState, 'dropPendingElementMoves' | 'pendingMeshRotations' | 'setPendingMeshRotations' | 'dropPendingMeshRotations'>, modelId: string): (meshed: ReadonlySet<number>) => void {
  const heldThen = new Set(held), queuedThen = state().pendingElementMoves, turnedThen = state().pendingMeshRotations;
  return (meshed) => {
    held = held.filter((entry) => !heldThen.has(entry) || entry.modelId !== modelId || !meshed.has(entry.globalId));
    const now = state(), drawn: number[] = [], rest: { id: number; move: Move; at: Move | null }[] = [];
    for (const id of meshed) {
      const queued = now.pendingElementMoves?.get(id), before = queuedThen?.get(id);
      if (queued?.modelId !== modelId) continue;
      const inFile = before?.wait === queued.wait ? [before.inModel] : [];
      for (const { globalId, wait, move } of heldThen) if (globalId === id && wait === queued.wait) inFile.push([...move]); // released since
      if (inFile.length === 0) continue;
      const [x, y, z] = inFile.reduce(([a, b, c], [dx, dy, dz]) => [a - dx, b - dy, c - dz], queued.inModel);
      drawn.push(id);
      if (Math.hypot(x, y, z) > 1e-9) rest.push({ id, move: [x, y, z], at: standsAt(now, modelId, id) });
    }
    if (drawn.length > 0) now.dropPendingElementMoves(drawn);
    for (const { id, move, at } of rest) now.setPendingMeshTranslations(new Map([[id, displayedMove(now, modelId, move, at)]]), { modelId, move });
    // Matched by `wait` (same as moves): a fresh turn queued after an earlier drain gets a new mark and stays even at the same angle (#14913).
    const turned: number[] = [], restTurns = new Map<number, { angle: number; pivot: [number, number, number] }>();
    for (const id of meshed) {
      const before = turnedThen?.get(id), queued = now.pendingMeshRotations?.get(id);
      if (!before?.wait || !queued || before.wait !== queued.wait) continue;
      turned.push(id);
      const remaining = queued.angle - before.angle;
      if (Math.abs(remaining) > 1e-9) restTurns.set(id, { angle: remaining, pivot: queued.pivot });
    }
    if (turned.length > 0) now.dropPendingMeshRotations(turned);
    if (restTurns.size > 0) now.setPendingMeshRotations(restTurns);
  };
}

/** Show the moves that waited, now that the geometry stands as `state` says. */
export function releaseElementMoves(state: () => MoveState): void {
  dropMovesOfClosedModels(state().models);
  const moves = held;
  held = [];
  holding = false;
  for (const entry of moves) {
    moveElementMesh(state(), entry.modelId, entry.globalId, entry.move);
    entry.wait = state().pendingElementMoves?.get(entry.globalId)?.wait;
  }
}

/** A point of the element before its next move, in the model's own render frame; null where the alignment does not need it. */
export function standsAt(state: MoveState, modelId: string, globalId: number): Move | null {
  const model = state.models?.get(modelId);
  if (!model?.instanceAlignment) return null;
  const i = model.geometryResult?.meshes.findIndex((mesh) => mesh.expressId === globalId && !hostsOtherEntities(mesh)) ?? -1;
  return storedOrigin(model, i) ?? instancedOrigin(state, globalId);
}

function storedOrigin({ preAlignment: stored }: FederatedModel, i: number): Move | null {
  const p = stored?.positions[i], origin = stored?.origins[i] ?? [0, 0, 0];
  return p?.length ? [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]] : null;
}

function instancedOrigin(state: MoveState, globalId: number): Move | null {
  const part = getGlobalRenderer()?.getScene().getInstancedEntitySource?.(globalId);
  const waiting = state.pendingElementMoves?.get(globalId)?.inModel ?? [0, 0, 0]; // not in the scene yet
  return part ? [part[0] + waiting[0], part[1] + waiting[1], part[2] + waiting[2]] : null;
}

function moveOrigins(state: MoveState, model: FederatedModel | undefined, ids: readonly number[]): Map<number, Move | null> {
  const origins = new Map<number, Move | null>(ids.map((id) => [id, null]));
  if (!model?.instanceAlignment) return origins;
  const first = new Set<number>();
  for (const [i, mesh] of (model.geometryResult?.meshes ?? []).entries()) {
    const id = mesh.expressId;
    if (!origins.has(id) || first.has(id) || hostsOtherEntities(mesh)) continue;
    first.add(id);
    origins.set(id, storedOrigin(model, i));
    if (first.size === origins.size) break;
  }
  for (const [id, at] of origins) if (!at) origins.set(id, instancedOrigin(state, id));
  return origins;
}

/**
 * Show an element where an edit put it. `move` is in the model's own axes,
 * metres, Y-up (#14907); `moveInModelAxes` makes it from what the file stores.
 *
 * The renderer moves the drawn mesh. A re-alignment and a new heading start
 * over from stored copies of it, so the copies move too, each in its own axes;
 * otherwise the element would jump back while the saved file keeps the move.
 * If one of them starts over before the move is drawn, `settleQueuedMoves`
 * draws it first. While a re-alignment runs, the move waits for its end.
 */
export function moveElementMesh(state: MoveState, modelId: string, globalId: number, move: Move): void {
  moveElementMeshes(state, modelId, [globalId], move);
}

/** One model-space translation for every product carried by a changed placement. */
export function moveElementMeshes(state: MoveState, modelId: string, ids: readonly number[], move: Move): void {
  if (holding) {
    for (const globalId of ids) held.push({ modelId, globalId, move });
    return;
  }
  const model = state.models?.get(modelId), stored = model?.preAlignment;
  const origins = moveOrigins(state, model, ids);
  // Most models have no copies, and a shared session can move thousands of elements at once.
  if (stored || modelRotationBaker.holdsCopies(modelId)) model?.geometryResult?.meshes.forEach((mesh, i) => {
    // The renderer leaves a mesh alone that also holds other elements.
    const at = origins.get(mesh.expressId);
    if (at === undefined || hostsOtherEntities(mesh)) return;
    if (stored?.positions[i]) stored.geometryAabbs[i] = moveStoredCopy(stored.positions[i], stored.geometryAabbs[i], move);
    const unturned = modelRotationBaker.storedCopy(mesh);
    if (unturned) unturned.geometryAabb = moveStoredCopy(unturned.positions, unturned.geometryAabb, alignedMove(state, modelId, move, at));
  });
  const updates = new Map<number, [number, number, number]>();
  for (const [id, at] of origins) updates.set(id, displayedMove(state, modelId, move, at));
  state.setPendingMeshTranslations(updates, { modelId, move });
}
