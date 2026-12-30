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
import type { RecordBodies } from '@/lib/authoring/record-bodies.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { roomPlacementCarriers } from '@/lib/collab/placement-dependents.js';
import { placementChange } from '@/lib/collab/placement-sweep.js';
import { isFileRecordPath } from '@/lib/collab/room-hosted.js';
import { liveCollabAttempt } from '@/lib/collab/session-attempt.js';
import { withoutPlacement } from '@/lib/collab/unplaced-shape.js';
import { rotateWorkspacePoint } from '@/lib/model-placement/rotation.js';
import { toRenderTranslation } from '@/lib/model-placement/translation.js';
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

interface RecordFrames {
  placed: boolean;
  toRecords(meshes: MeshData[]): MeshData[];
  toLocal(meshes: MeshData[]): MeshData[];
  toRoom(meshes: MeshData[]): MeshData[];
}
const unchanged = (meshes: MeshData[]) => meshes;
const identity: RecordFrames = { placed: false, toRecords: unchanged, toLocal: unchanged, toRoom: unchanged };

/** Transform the wall, its cuts and its fills through the same unplaced room frame.
 * The rendered mesh still owes its queued edits, while the records may already include local ones. */
export function recordFrames(
  state: ViewerState, modelId: string, { store, view, bodies }: RoomModel, entityId: number,
  fill: HostedFillRead | null, storeyId: number | undefined,
): RecordFrames | null {
  const roots = fill ? [entityId, fill.hostId] : [entityId];
  const ids = new Set(roots), attempt = liveCollabAttempt();
  const key = (id: number) => toGlobalIdFromModels(state.models, modelId, id);
  for (const id of roots) {
    const whole = bodies.wholeOf(id);
    if (whole !== null) ids.add(whole);
    for (const carrier of roomPlacementCarriers(store, view, id)) ids.add(carrier);
  }
  if (storeyId !== undefined) ids.add(storeyId);
  const globalId = key(entityId), wall = fill?.hostId ?? entityId;
  if (state.appliedEntityLevelOffsets.get(modelId)?.offsets.get(globalId)) return null;
  const move = attempt?.placementAppliedLoc.get(key(wall)) ?? STILL;
  const yaw = attempt?.placementAppliedYaw.get(key(wall)) ?? 0;
  const turn = state.pendingMeshRotations?.get(globalId);
  for (const id of ids) {
    const k = key(id);
    if (id !== wall && (attempt?.placementAppliedYaw.get(k) || isMove(attempt?.placementAppliedLoc.get(k)))) return null;
    const carried = id === wall || id === entityId || id === fill?.openingId;
    if (!carried && state.pendingMeshRotations?.get(k)?.angle) return null;
    const queued = state.pendingMeshTranslations?.get(k);
    if (!queued || !isMove(queued)) continue;
    if (!carried || !isMove(move) || !near(queued, state.pendingMeshTranslations?.get(key(wall)) ?? STILL)) return null;
  }
  const session = state.collabSession, path = pathForEntity(store, wall);
  const api = attempt?.apis?.placement;
  // A meshless wall has no centre to turn about. The renderer may have
  // applied only the translation, or nothing at all for a turn in place.
  if (api && session && path) {
    const current = api.getEntityPlacement(session.doc, path);
    const baseline = api.getPlacementBaseline(session.doc, path);
    if (current && baseline && placementChange(baseline, current, move, yaw)?.yaw) return null;
  }
  if (!isMove(move) && !yaw && !turn?.angle) return identity;

  if (!session || !path || storeyId === undefined
    || !/^IFCWALL(STANDARDCASE|ELEMENTEDCASE)?$/i.test(bodies.typeOf(wall) ?? '') || !bodies.isExact(wall)) return null;
  const origin = bodies.originOf(wall, storeyId), placement = bodies.recordedPlacement(wall, storeyId);
  if (!origin || !placement) return null;
  const recorded = placement.yaw;
  let start = api?.getPlacementPoint(session.doc, path);
  // A meshless file wall can have a translation but no published pivot. Its
  // unchanged IFC placement still gives the baseline. A room-drawn placement
  // may already include the move, and a turn always needs the shared pivot.
  if (!start && !yaw && !turn?.angle && placement.unchangedId !== null) {
    const source = pathForEntity(store, placement.unchangedId);
    if (source && isFileRecordPath(source)) start = origin;
  }
  if (!start) return null;
  const pivot = plus(start, move);
  const baked = near(origin, start) ? STILL : near(origin, pivot) ? move : null;
  if (!baked) return null;

  // All viewers apply the full placement to a shared mesh. Locally a newly added door may
  // have no queued turn even when its host is waiting for the next renderer frame.
  const pending = state.pendingElementMoves?.get(globalId)?.inModel ?? STILL;
  // Meshes and pending moves are already in model space. The renderer queues
  // a turn about a displayed point, including the local model heading.
  let queuedPivot = turn?.pivot ?? pivot;
  const heading = modelRotationBaker.appliedRotation(modelId);
  if (turn && heading.angle) {
    const [x, y, z] = turn.pivot;
    queuedPivot = toRenderTranslation(rotateWorkspacePoint([x, -z, y], { angle: -heading.angle, pivot: heading.pivot }));
  }
  const toRoom = (meshes: MeshData[]) => withoutPlacement(meshes, baked, recorded, origin);
  return {
    placed: true,
    toRoom,
    toRecords(meshes) {
      const shown = turned(moved(meshes, pending), turn?.angle ?? 0, queuedPivot);
      const baseline = withoutPlacement(shown, move, yaw, pivot);
      return turned(moved(baseline, baked), recorded, origin);
    },
    toLocal(meshes) {
      const shown = turned(moved(toRoom(meshes), move), yaw, pivot);
      return withoutPlacement(shown, pending, turn?.angle ?? 0, queuedPivot);
    },
  };
}
