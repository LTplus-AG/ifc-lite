/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Placements of a shared room, taken into the picture and into the edits of the model it was shared from. */

import type { CollabSession, LocalPlacement } from '@ifc-lite/collab';
import { isStoreyLikeSpatialTypeName, RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { hostedRoomProducts } from '@/lib/collab/room-hosted';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { hasOwnFile, placementIntoFile } from '@/lib/collab/placement-into-file';
import { placementPoints, turnedWithModel, type Vec3 } from '@/lib/collab/placement-point';
import { guestCarries, savedCarry, rememberCarry } from '@/lib/collab/placement-carry';
import { movesStoredShapes, takeOnceRead } from '@/lib/collab/placement-when-read';
import { effectiveSpatialMembers, originalType } from '@/lib/effective-spatial-members';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';
import { ownedAggregationRelationships } from '@/utils/entity-ownership';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { guestChildren, roomPlacementCarriers } from '@/lib/collab/placement-dependents';
import { placementChange, rendererDeltaForPlacement, yawOf } from '@/lib/collab/placement-sweep';
import { roomEntityTargetForPath, roomMeshesFor, roomMutationViewFor } from '@/lib/collab/room-model-target';
import type { CollabAttempt, CollabAttemptApis, FilePlacement } from '@/lib/collab/session-attempt';
import { displayedMove } from '@/lib/model-placement/displayed-move';
import { moveElementMeshes, standsAt } from '@/lib/model-placement/move-element';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes';
import { expandAffectedSet } from '@/lib/remesh/affected-set';
import { requestRemesh, type EditCause } from '@/lib/remesh/remesh-service';
import { resolve as translate } from '@/i18n/registry';
import { getEntityCenter } from '@/utils/viewportUtils';
import type { ViewerState } from '../index.js';
import { toGlobalIdFromModels } from '../globalId.js';

/** The threshold is measured from the last accepted target. Once crossed,
 * write from the actual position so a yaw-only edit leaves no residual. */
function translationStep(change: { move: Vec3; target: Vec3 }, actual: Vec3): Vec3 {
  if (!change.move.some(value => value !== 0)) return [0, 0, 0];
  const [x, y, z] = change.target;
  return [x - actual[0], y - actual[1], z - actual[2]];
}

/** A move along the axes the element is stored in, along those of its model (both IFC, Z-up), as the room holds it. */
export function moveAlongModel(state: ViewerState, modelId: string, entityId: number, move: Vec3): Vec3 {
  if (move.every((value) => value === 0)) return move; // a turn alone
  const [x, y, z] = moveInModelAxes(state, modelId, entityId, move);
  return [x, 0 - z, y];
}

/** A turn about the element's own vertical axis, about the model's vertical axis, as the room holds it. */
export function yawAlongModel(state: ViewerState, modelId: string, entityId: number, yaw: number): number {
  if (yaw === 0) return 0;
  return moveInModelAxes(state, modelId, entityId, [0, 0, 1])[1] < 0 ? -yaw : yaw;
}

/**
 * Make the picture, and the edits where the model has a file of its own, hold
 * `placement`. Only what was added since the last time is applied to both.
 * `entityId` is in `modelId`'s id space and `modelId` is a room model.
 * `mayRead` false: do it with the shapes that are in memory.
 */
export function reconcilePlacement(
  attempt: CollabAttempt,
  get: () => ViewerState,
  set: (partial: Partial<ViewerState>) => void,
  modelId: string,
  store: IfcDataStore,
  doc: CollabSession['doc'],
  entityId: number,
  placement: LocalPlacement,
  mayRead = true,
): void {
  const placementApi = attempt.apis?.placement;
  if (!placementApi) return;
  const path = pathForEntity(store, entityId);
  if (!path || !placement.location.every(Number.isFinite)) return;
  const own = hasOwnFile(store);
  let baseline = placementApi.getPlacementBaseline(doc, path);
  if (!baseline) {
    // Parts without a mesh of their own get none at the share. The file has them in place, so all of it is a move.
    baseline = own ? { location: [0, 0, 0] } : placement;
    placementApi.setPlacementBaseline(doc, path, baseline);
  }
  // Never bake an infinite target into either peer's mesh or applied totals.
  const target = rendererDeltaForPlacement(baseline, placement);
  if (!target.every(Number.isFinite)) return;
  const globalId = toGlobalIdFromModels(get().models, modelId, entityId);
  const placed = own ? attempt.placementsFor(store) : null;
  const appliedKey = own ? entityId : globalId;
  const appliedLoc = placed ? placed.loc : attempt.placementAppliedLoc;
  const appliedYaw = placed ? placed.yaw : attempt.placementAppliedYaw;
  const { move: before } = placed?.file.get(entityId) ?? { move: [0, 0, 0] };
  if (own && !placementApi.getPlacementPoint(doc, path)) { // shared by an older version
    const state = get(), at = placementPoints(state, modelId)(entityId);
    const here = standsAt(state, modelId, globalId);
    const shownBefore = displayedMove(state, modelId, before, here ? [here[0] - before[0], here[1] - before[1], here[2] - before[2]] : null);
    if (at) placementApi.setPlacementPoint(doc, path, [at[0] - shownBefore[0], at[1] - shownBefore[1], at[2] - shownBefore[2]]);
  }

  const previous = appliedLoc.get(appliedKey);
  const change = placementChange(baseline, placement, previous, appliedYaw.get(appliedKey));
  // Finite targets can still differ by more than a finite renderer delta.
  if (change && (!change.move.every(Number.isFinite) || !Number.isFinite(change.targetYaw))) return;
  if (placed && mayRead && (change || missingInFile(placed.file.get(entityId), baseline, placement)) && movesStoredShapes(get(), modelId, store, entityId)) {
    takeOnceRead(attempt, modelId, entityId, (read) => {
      const now = attempt.apis?.placement.getEntityPlacement(doc, path);
      if (!now) return; // deleted meanwhile
      reconcilePlacement(attempt, get, set, modelId, store, doc, entityId, now, read);
      set({ mutationVersion: get().mutationVersion + 1 });
    });
    return;
  }
  const move: Vec3 = change?.move ?? [0, 0, 0];
  const moving = move.some((value) => value !== 0);

  // A meshless carrier never records a displayed yaw. Clearing its refused
  // turn can still release a translation even when the display delta is zero.
  const fileResult = own ? reconcileFile(attempt, get, set, modelId, store, entityId, globalId, baseline, placement, doc, path) : null;
  const fileMove = fileResult?.move ?? null;
  const last = previous && guestCarries.get(previous);
  const translated: Vec3 = last?.translated ?? previous ?? [0, 0, 0];
  // Compare against the last accepted file yaw, including subthreshold edits.
  const pending = own ? null : placementChange(baseline, placement, last?.target ?? previous, last?.yaw);
  const saved = own ? null : savedCarry(doc, path, target, yawOf(placement) - yawOf(baseline));
  // A cut's fill has a mesh of its own in the room. It stays in the wall on
  // screen, so it takes the wall's displayed move, and that only once.
  const hosted = hostedRoomProducts(store, path);
  const shown = [entityId, ...hosted].map((id) => toGlobalIdFromModels(get().models, modelId, id));
  if (moving || pending || saved || fileMove?.some((value) => value !== 0)) {
    // If the native write was refused, retain its existing display-only move and notice.
    const state = get();
    const view = roomMutationViewFor(state, modelId) ?? null;
    let carried: ReadonlySet<number> | null = null;
    let offset = fileMove;
    if (own) {
      if (fileMove) carried = placementGraph(store, view).dependents([entityId]);
    } else {
      // A first yaw-only edit needs a key that rehydration can discard.
      // Keep the baseline at zero until the root has actually translated.
      const displayed: Vec3 = moving ? target : previous ?? [0, 0, 0];
      let accepted = last;
      // A single Yjs update may cover several accepted and refused edits.
      // The saved position is absolute, but existing children need only the gap.
      if (saved) {
        const [x, y, z] = saved.move;
        const step: Vec3 = [x - translated[0], y - translated[1], z - translated[2]];
        if (step.every(Number.isFinite)) {
          carried = guestChildren(store, view, entityId, [0, 0, 0], saved.move, 0);
          if (carried) {
            offset = step;
            accepted = { target: saved.reference ?? saved.move, yaw: saved.yaw, translated: saved.move, children: carried };
          }
        }
      } else if (pending) {
        const step = translationStep(pending, translated);
        carried = guestChildren(store, view, entityId, translated, step, pending.yaw);
        if (carried) {
          offset = step;
          accepted = {
            target: pending.target, yaw: pending.targetYaw,
            translated: step.some(value => value !== 0) ? pending.target : translated,
            children: carried,
          };
        }
      }
      if (accepted || moving) {
        guestCarries.set(displayed, accepted ?? { target: translated, yaw: 0, translated, children: new Set() });
        if (!moving && !previous) appliedLoc.set(appliedKey, displayed);
      }
    }
    const ids = [...carried ?? []].filter((id) => !hosted.includes(id)).map((id) => toGlobalIdFromModels(state.models, modelId, id));
    if (moving && offset && offset.every((value, i) => value === move[i])) {
      moveElementMeshes(state, modelId, [...shown, ...ids], move);
    } else {
      if (moving) moveElementMeshes(state, modelId, shown, move);
      if (ids.length && offset?.some((value) => value !== 0)) moveElementMeshes(get(), modelId, ids, offset);
    }
    if (moving) appliedLoc.set(appliedKey, target);
  }
  if (change && change.yaw !== 0) {
    const { yaw, targetYaw } = change;
    const c = getEntityCenter(roomMeshesFor(get(), modelId), globalId);
    if (c) {
      const [x, y, z] = get().pendingMeshTranslations?.get(globalId) ?? [0, 0, 0]; // drawn before the turn
      const pivot = turnPoint(attempt, get(), modelId, store, entityId, globalId, placementApi.getPlacementPoint(doc, path), target) ?? [c.x + x, c.y + y, c.z + z];
      get().setPendingMeshRotations(new Map(shown.map(id => [id, { angle: yaw, pivot }])));
      appliedYaw.set(appliedKey, targetYaw);
    }
  }

  // Re-mesh hosted fillings, assembly parts, and storey elements after queuing
  // the immediate move/turn above so `movesInFile` drops it when fresh meshes
  // land and peers receive updated 3D geometry and `meta.placementPoint` (#14913).
  // Always pass `entityId` as explicit `primaryId` so `requestRemesh` refuses
  // whole when a colour-merged host has unmerged fillings, even when extra
  // storey/assembly dependents (aggregate parts or current storey members) are included.
  if (fileResult) {
    const view = roomMutationViewFor(get(), modelId) ?? null;
    const hosted = expandAffectedSet(store, view, [entityId], 'hostsChanged');
    const extra = structuralDependents(store, view, entityId, hosted);
    if (extra.length > 0) {
      void requestRemesh(get, modelId, [entityId, ...extra], fileResult.remeshCause, undefined, entityId);
    } else if (hosted.size > 1) {
      void requestRemesh(get, modelId, [entityId], fileResult.remeshCause, undefined, entityId);
    }
  }
}

function structuralDependents(
  store: IfcDataStore,
  view: ViewerState['mutationViews'] extends Map<string, infer V> ? V | null : never,
  entityId: number,
  hosted: ReadonlySet<number>,
): number[] {
  const tombstones = view?.getTombstones();
  const seen = new Set<number>(hosted);
  const extra: number[] = [];
  const add = (id: number) => {
    if (id === entityId || seen.has(id) || tombstones?.has(id)) return;
    seen.add(id);
    extra.push(id);
  };
  if (store.spatialHierarchy && (isStoreyLikeSpatialTypeName(originalType(store, view, entityId))
    || isStoreyLikeSpatialTypeName(effectiveContextType(store, view, entityId)))) {
    for (const id of effectiveSpatialMembers(store, view, entityId)) add(id);
  }
  const relationships = ownedAggregationRelationships(store, view);
  for (const id of relationships?.getRelated(entityId, RelationshipType.Aggregates, 'forward') ?? []) add(id);
  return extra;
}

/** What an element is turned about here once the room's move `target` is drawn: where its own placement stands then, as in the file. */
function turnPoint(
  attempt: CollabAttempt, state: ViewerState, modelId: string, store: IfcDataStore, entityId: number, globalId: number,
  start: Vec3 | null, target: Vec3,
): Vec3 | null {
  if (!hasOwnFile(store)) {
    if (!start) return null;
    const point: Vec3 = [start[0] + target[0], start[1] + target[1], start[2] + target[2]];
    // Count carrier moves already reconciled. A later move shifts a queued
    // pivot with its mesh, including when the join sweep visits the child first.
    for (const carrier of roomPlacementCarriers(store, roomMutationViewFor(state, modelId) ?? null, entityId)) {
      const displayed = attempt.placementAppliedLoc.get(toGlobalIdFromModels(state.models, modelId, carrier));
      const carry = displayed && guestCarries.get(displayed);
      if (carry && !carry.children.has(entityId)) continue;
      const move = carry?.translated ?? displayed;
      if (move) {
        point[0] += move[0];
        point[1] += move[1];
        point[2] += move[2];
      }
    }
    return turnedWithModel(modelId, point);
  }
  const at = placementPoints(state, modelId)(entityId), { move } = attempt.placementsFor(store).file.get(entityId) ?? { move: [0, 0, 0] };
  if (!at) return null;
  const [x, y, z] = displayedMove(state, modelId, [target[0] - move[0], target[1] - move[1], target[2] - move[2]], standsAt(state, modelId, globalId)); // not in the file
  return [at[0] + x, at[1] + y, at[2] + z];
}

/** What `placement` adds to what the file has of it. */
const missingInFile = (has: FilePlacement | undefined, baseline: LocalPlacement, placement: LocalPlacement) =>
  placementChange(baseline, placement, has?.reference ?? has?.move, has?.yaw);

type ReconcileFileResult = { move: Vec3; remeshCause: EditCause };

/** The file's half of `reconcilePlacement`: all that is missing in it, or nothing and a message. */
function reconcileFile(
  attempt: CollabAttempt, get: () => ViewerState, set: (partial: Partial<ViewerState>) => void,
  modelId: string, store: IfcDataStore, entityId: number, globalId: number, baseline: LocalPlacement, placement: LocalPlacement,
  doc: CollabSession['doc'], path: string,
): ReconcileFileResult | null {
  const { file } = attempt.placementsFor(store), { placementLeftOut } = attempt;
  const has = file.get(entityId);
  const change = missingInFile(has, baseline, placement);
  const actual: Vec3 = has?.move ?? [0, 0, 0];
  const step = change && translationStep(change, actual);
  const written = change && step && step.every(Number.isFinite) && placementIntoFile(get, modelId, entityId, step, change.yaw);
  if (!change || written) placementLeftOut.delete(globalId);
  if (written && change && step) {
    // Undoing an older edit of these records would take this move out of the file, or move only the picture.
    for (const id of written) get().invalidateHistoryForEntity(modelId, id);
    file.set(entityId, step.some(value => value !== 0)
      ? { move: change.target, yaw: change.targetYaw }
      : { move: actual, reference: change.target, yaw: change.targetYaw });
  } else if (change && !placementLeftOut.has(globalId)) {
    const name = get().getMutationView(modelId)?.getAttributeMutationsForEntity(entityId).find((edit) => edit.name === 'Name')?.value || store.entities.getName(entityId);
    placementLeftOut.set(globalId, name || `${store.entities.getTypeName(entityId)} #${entityId}`);
    // One message can replace another before it is read, so each names them all.
    const names = [...placementLeftOut.values()];
    set({ collabGeometryNotice: translate('notices.collab.placementNotInFile', { name: names.slice(-5).join(', ') + (names.length > 5 ? ', …' : '') }) });
  }
  rememberCarry(doc, path, rendererDeltaForPlacement(baseline, placement), yawOf(placement) - yawOf(baseline), file.get(entityId));
  return written && change && step ? { move: step, remeshCause: change.yaw !== 0 ? 'turned' : 'hostsChanged' } : null;
}

/** The person who shares follows the room only once it is filled. Take what others moved until then. */
export function takeEarlierPlacements(
  get: () => ViewerState, apis: CollabAttemptApis, doc: CollabSession['doc'],
  take: (modelId: string, entityId: number, placement: LocalPlacement) => void,
): void {
  for (const [path] of apis.geom.iterEntities(doc)) {
    const placement = apis.placement.getEntityPlacement(doc, path);
    if (!placement) continue; // nobody moved it
    const target = roomEntityTargetForPath(get(), path), entityId = target && entityForPath(target.store, path);
    if (!target || entityId === null || get().getMutationView(target.modelId)?.isDeleted(entityId)) continue;
    const start = apis.placement.getPlacementBaseline(doc, path);
    // An IFCX file gives every element a placement. Only one that differs from the start is a move.
    if (start ? placementChange(start, placement) : hasOwnFile(target.store)) take(target.modelId, entityId, placement);
  }
}
