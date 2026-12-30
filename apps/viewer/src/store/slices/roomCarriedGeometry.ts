/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Moves and turns of what carries an element in a shared room (#14903).
 *
 * The room holds the shape of a wall, and of the doors in it, from before the
 * wall was moved or turned there; everyone applies the move and the turn to all
 * of them. So a shape that is made from records which have the move already
 * must reach the room without it, or it would be moved twice.
 */

import type { HostedFillRead } from '@ifc-lite/create';
import type { MeshData } from '@ifc-lite/geometry';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { boundsOf, sameBounds } from '@/lib/authoring/mesh-shape.js';
import type { RecordBodies } from '@/lib/authoring/record-bodies.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { roomPlacementCarriers } from '@/lib/collab/placement-dependents.js';
import { liveCollabAttempt } from '@/lib/collab/session-attempt.js';
import { withoutPlacement } from '@/lib/collab/unplaced-shape.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { toGlobalIdFromModels } from '../globalId.js';
import type { ViewerState } from '../index.js';
import type { FederatedModel } from '../types.js';

type Vec3 = [number, number, number];
export interface RoomModel { model: FederatedModel; store: IfcDataStore; view: MutablePropertyView; meshes: readonly MeshData[]; bodies: RecordBodies }

const STILL: Vec3 = [0, 0, 0];
const isMove = (move: readonly number[] | undefined): boolean => move?.some((value) => Math.abs(value) > 1e-9) ?? false;
const near = (a: Vec3, b: Vec3): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-3;
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const moved = (meshes: readonly MeshData[], by: Vec3) => withoutPlacement(meshes, minus(STILL, by), 0, null);
const turned = (meshes: readonly MeshData[], by: number, about: Vec3) => withoutPlacement(meshes, STILL, -by, about);

/** Translation from the IFC records to the local mesh and to the unplaced mesh shared with the room.
 * Null when another placement or display transform makes the record frame ambiguous. */
export function recordOffsets(
  state: ViewerState, modelId: string, { store, view, bodies }: RoomModel, entityId: number,
  fill: HostedFillRead | null, storeyId: number | undefined,
): { local: Vec3; baked: Vec3; translated: boolean } | null {
  const ids = new Set([entityId]), attempt = liveCollabAttempt();
  const key = (id: number) => toGlobalIdFromModels(state.models, modelId, id);
  if (fill) ids.add(fill.hostId);
  for (const id of [...ids]) {
    const whole = bodies.wholeOf(id);
    if (whole !== null) ids.add(whole);
    for (const carrier of roomPlacementCarriers(store, view, id)) ids.add(carrier);
  }
  if (storeyId !== undefined) ids.add(storeyId);
  const globalId = key(entityId), wall = fill?.hostId ?? entityId;
  if (state.appliedEntityLevelOffsets.get(modelId)?.offsets.get(globalId)) return null;
  const move = attempt?.placementAppliedLoc.get(key(wall)) ?? STILL;
  for (const id of ids) {
    const k = key(id);
    if (attempt?.placementAppliedYaw.get(k) || state.pendingMeshRotations?.get(k)?.angle) return null;
    if (id !== wall && isMove(attempt?.placementAppliedLoc.get(k))) return null;
    const queued = state.pendingMeshTranslations?.get(k);
    if (!queued || !isMove(queued)) continue;
    if (!isMove(move)) return null;
    // The opening and its fill move with the wall. Reject unrelated pending moves.
    if (id !== wall && id !== entityId && id !== fill?.openingId) return null;
    if (!near(queued, state.pendingMeshTranslations?.get(key(wall)) ?? STILL)) return null;
  }
  if (!isMove(move)) return { local: STILL, baked: STILL, translated: false };

  // Only an exact translated wall and its fills. The IFC placement can already include the move before
  // reconstruction. A fresh join reads the original placement and applies the room translation separately.
  const session = state.collabSession, path = pathForEntity(store, wall);
  if (!session || !path || storeyId === undefined || modelRotationBaker.turnOf(modelId)?.heading
    || !/^IFCWALL(STANDARDCASE|ELEMENTEDCASE)?$/i.test(bodies.typeOf(wall) ?? '') || !bodies.isExact(wall)) return null;
  const start = attempt?.apis?.placement.getPlacementPoint(session.doc, path), origin = bodies.originOf(wall, storeyId);
  if (!start || !origin) return null;
  const baked = near(origin, start) ? STILL : near(origin, plus(start, move)) ? move : null;
  if (!baked) return null;
  // The renderer will still apply the pending part. The room always needs a mesh without the translation.
  const pending = state.pendingElementMoves?.get(globalId)?.inModel ?? STILL;
  return { local: minus(minus(move, pending), baked), baked, translated: true };
}

/** What is on screen of an element once the moves and turns that wait are drawn. */
function shown(state: ViewerState, meshes: readonly MeshData[], globalId: number): MeshData[] {
  const move = state.pendingElementMoves?.get(globalId)?.inModel, turn = state.pendingMeshRotations?.get(globalId);
  return meshes.filter(({ expressId }) => expressId === globalId).flatMap((mesh) => {
    const there = move ? moved([mesh], move) : [mesh];
    return turn ? turned(there, turn.angle, turn.pivot) : there;
  });
}

/**
 * A new door or window, `made` from its records, in a wall that was moved or turned in the room: as it belongs on this
 * screen, and as the room must hold it. The records can have the move (this person made it) or not (someone else did, or
 * the model was built again since), and so can the wall on screen. Null when that cannot be told.
 */
export function inMovedWall(
  state: ViewerState, modelId: string, { store, view, meshes, bodies }: RoomModel, wallId: number, storeyId: number, made: MeshData,
  bodyOf: (id: number) => MeshData | null,
): { local: MeshData[]; room: MeshData[] } | null {
  const attempt = liveCollabAttempt(), globalId = toGlobalIdFromModels(state.models, modelId, wallId);
  const move: Vec3 = attempt?.placementAppliedLoc.get(globalId) ?? STILL, yaw = attempt?.placementAppliedYaw.get(globalId) ?? 0;
  if (!isMove(move) && yaw === 0) return { local: [made], room: [made] };
  const path = pathForEntity(store, wallId), origin = bodies.originOf(wallId, storeyId), body = bodyOf(wallId);
  const wall = shown(state, meshes, globalId), session = state.collabSession;
  if (!path || !origin || !body || !session || wall.length === 0 || modelRotationBaker.turnOf(modelId)?.heading) return null;
  const start = attempt?.apis?.placement.getPlacementPoint(session.doc, path) ?? null, onScreen = boundsOf(wall);
  // An edit of this person is in the records until the model is built again, which also makes the wall no longer new.
  const likely = view.getNewEntity(wallId) !== null;
  const withMove = !isMove(move) ? [false] : [likely, !likely].filter((has) => !start || near(origin, has ? plus(start, move) : start));
  const withTurn = yaw === 0 ? [false] : [likely, !likely];
  for (const hasMove of withMove) for (const hasTurn of withTurn) {
    const inRoom = (shape: MeshData) => withoutPlacement([shape], hasMove ? move : STILL, hasTurn ? yaw : 0, origin);
    const from = hasMove ? minus(origin, move) : origin;
    for (const by of [move, STILL]) for (const angle of [yaw, 0]) {
      const here = (shape: MeshData) => turned(moved(inRoom(shape), by), angle, plus(from, by));
      if (sameBounds(boundsOf(here(body)), onScreen)) return { local: here(made), room: inRoom(made) };
    }
  }
  return null;
}
