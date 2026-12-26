/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ancestor carrier-yaw frame helpers for shared-room placement order (#14913).
 *
 * A room stores each element's net translation in model axes (`usd::xformop`)
 * alongside an optional room-only `meta.placementMoveFrame` recording the total
 * ancestor carrier yaw in effect when that translation was written. Any client
 * derives the current model-axis move by rotating the stored move by
 * `carrierYawNow - frame.carrierYaw`, so parent turns remain one CRDT write and
 * move-then-turn / turn-then-move / undo-redo all agree across owner STEP,
 * guest 2D plans, and joiner STEP exports.
 */

import type { CollabSession, LocalPlacement, PlacementMoveFrame } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor } from '@ifc-lite/parser';
import { walkPlacementChain } from '@ifc-lite/data';
import { asRef, attributesOf, entityOf, type PlacementMutationOverlay } from '@/lib/compare/worldPlacementAxis';
import { pathForEntity } from './entity-paths';
import { yawOf } from './placement-sweep';
import { roomSymbolicSource } from './room-symbolic-source';
import type { PlacementApi } from './session-attempt';

export type Vec3 = [number, number, number];
const EPS = 1e-9;

const hasOwnStepFile = (store: IfcDataStore): boolean =>
  store.sourceKind !== 'tabular' && (store.source?.length ?? 0) > 0;

/** Rotate an IFC Z-up vector CCW about `+Z` by `yaw` radians. */
export function rotateIfcXY(v: readonly [number, number, number], yaw: number): Vec3 {
  if (Math.abs(yaw) <= EPS) return [v[0], v[1], v[2]];
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
}

/** Rotate a WebGL Y-up vector by an IFC `+Z` CCW yaw `(x_y, y_y, z_y) = (x_i, z_i, -y_i)`. */
export function rotateYupXZ(v: readonly [number, number, number], yaw: number): Vec3 {
  if (Math.abs(yaw) <= EPS) return [v[0], v[1], v[2]];
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}

const sourcePlacementOwners = new WeakMap<IfcDataStore, Map<number, number[]>>();

/** Immutable STEP index mapping `IfcLocalPlacement` expressId -> product expressId(s). */
function placementOwnersOf(store: IfcDataStore): Map<number, number[]> {
  let index = sourcePlacementOwners.get(store);
  if (index) return index;
  index = new Map();
  if (!store.entityIndex?.byId || !store.entities?.expressId) return index;
  const extractor = new EntityExtractor(store.source);
  // @raw-entity-enumeration-ok immutable baseline placement index; live overlay relinks are overlaid in `ownersAtPlacement`.
  for (const id of store.entities.expressId) {
    // @raw-entity-enumeration-ok same baseline index lookup
    const ref = store.entityIndex.byId.get(id);
    if (!ref || ref.byteLength <= 0 || ref.byteOffset < 0) continue;
    const pid = asRef(extractor.extractEntity(ref)?.attributes?.[5]);
    if (pid === undefined) continue;
    let list = index.get(pid);
    if (!list) { list = []; index.set(pid, list); }
    list.push(id);
  }
  sourcePlacementOwners.set(store, index);
  return index;
}

function ownersAtPlacement(
  store: IfcDataStore,
  pid: number,
  view?: MutablePropertyView | null,
): number[] {
  const base = placementOwnersOf(store).get(pid) ?? [];
  if (!view || !view.hasPendingChanges()) return base;
  const out = new Set<number>();
  for (const id of base) {
    if (view.isDeleted(id)) continue;
    const livePid = asRef(attributesOf(store, id, view)?.[5]);
    if (livePid === pid) out.add(id);
  }
  for (const m of view.getMutations()) {
    if (m.undone) continue;
    if (m.attributeName !== '@5' && m.attributeName !== 'ObjectPlacement' && m.type !== 'CREATE_ENTITY') continue;
    if (view.isDeleted(m.entityId)) continue;
    if (asRef(attributesOf(store, m.entityId, view)?.[5]) === pid) out.add(m.entityId);
  }
  return [...out];
}

function isPlacementAxisTilted(
  store: IfcDataStore,
  pid: number,
  view?: PlacementMutationOverlay | null,
): boolean {
  const lp = entityOf(store, pid, view);
  const axisPlacementId = lp && lp.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(lp.attributes[1]) : undefined;
  if (axisPlacementId === undefined) return false;
  const ap = entityOf(store, axisPlacementId, view);
  const axisId = ap ? asRef(ap.attributes[1]) : undefined;
  if (axisId === undefined) return false;
  const dir = entityOf(store, axisId, view);
  const ratios = Array.isArray(dir?.attributes[0]) ? dir.attributes[0] : null;
  if (!ratios || ratios.length < 2) return false;
  const ax = Number(ratios[0] ?? 0), ay = Number(ratios[1] ?? 0);
  return Math.hypot(ax, ay) > EPS;
}

/**
 * Total ancestor carrier yaw delta (radians, model `+Z` CCW) currently in the
 * room document for `entityId` (in `store`'s id space), or `null` when the
 * placement chain is unavailable (IFCX / missing portable STEP source) or an
 * ancestor placement has a tilted axis.
 */
export function ancestorCarrierYawInDoc(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  doc: CollabSession['doc'],
  placementApi: Pick<PlacementApi, 'getEntityPlacement' | 'getPlacementBaseline'>,
  entityId: number,
): number | null {
  const own = hasOwnStepFile(store);
  const roomSource = own ? undefined : roomSymbolicSource(store);
  const stepStore = own ? store : roomSource?.dataStore;
  const activeView = own ? view : null;
  if (!stepStore || !stepStore.entityIndex?.byId) return null;

  let sourceId = entityId;
  if (roomSource) {
    let found: number | undefined;
    for (const [src, room] of roomSource.ownerIds) {
      if (room === entityId) { found = src; break; }
    }
    if (found === undefined) return null;
    sourceId = found;
  }

  const ownPid = asRef(attributesOf(stepStore, sourceId, activeView)?.[5]);
  if (ownPid === undefined) return 0;

  const walked = walkPlacementChain(ownPid, (id) => {
    const entity = entityOf(stepStore, id, activeView);
    return entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(entity.attributes[0]) : undefined;
  });
  if (walked.end === 'cycle') return null;

  let totalYaw = 0;
  for (let i = 1; i < walked.ids.length; i++) {
    const pid = walked.ids[i]!;
    const owners = ownersAtPlacement(stepStore, pid, activeView);
    for (const ancestorSrcId of owners) {
      const roomId = roomSource ? roomSource.ownerIds.get(ancestorSrcId) : ancestorSrcId;
      if (roomId === undefined) continue;
      const path = pathForEntity(store, roomId);
      if (!path) continue;
      const curr = placementApi.getEntityPlacement(doc, path);
      if (!curr) continue;
      const base = placementApi.getPlacementBaseline(doc, path);
      const dyaw = yawOf(curr) - yawOf(base);
      if (Math.abs(dyaw) > EPS) {
        if (isPlacementAxisTilted(stepStore, pid, activeView)) return null;
        totalYaw += dyaw;
        break;
      }
    }
  }
  return totalYaw;
}

/**
 * Total turned-ancestor yaw (radians, model `+Z` CCW) for `sourceId` in a
 * portable STEP source, or `null` if any turned ancestor is tilted or a cycle
 * is encountered.
 */
export function ancestorCarrierYawInSource(
  store: IfcDataStore,
  sourceId: number,
  turnedYawsByPlacement: ReadonlyMap<number, number>,
  omittedTurnedPlacements?: ReadonlySet<number>,
): number | null {
  const ownPid = asRef(attributesOf(store, sourceId)?.[5]);
  if (ownPid === undefined) return 0;
  const walked = walkPlacementChain(ownPid, (id) => {
    const entity = entityOf(store, id);
    return entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(entity.attributes[0]) : undefined;
  });
  if (walked.end === 'cycle') return null;
  let totalYaw = 0;
  for (let i = 1; i < walked.ids.length; i++) {
    const pid = walked.ids[i]!;
    if (omittedTurnedPlacements?.has(pid)) return null;
    const dyaw = turnedYawsByPlacement.get(pid);
    if (dyaw !== undefined && Math.abs(dyaw) > EPS) {
      if (isPlacementAxisTilted(store, pid)) return null;
      totalYaw += dyaw;
    }
  }
  return totalYaw;
}

export interface ComposedMovePlan {
  readonly nextLocation: Vec3;
  readonly frameAction: 'set' | 'clear';
  readonly carrierYaw?: number;
}

/**
 * Compose a new model-axis move `deltaIfc` onto `prev` (relative to `baseline`)
 * under `currentCarrierYaw`. When a prior move has a valid `prevFrame` at a
 * different carrier yaw, rotates that prior net move into `currentCarrierYaw`
 * before adding `deltaIfc`.
 */
export function composeMoveAtCarrierYaw(
  prev: LocalPlacement,
  baseline: LocalPlacement | null,
  prevFrame: PlacementMoveFrame | null,
  currentCarrierYaw: number | null,
  deltaIfc: readonly [number, number, number],
): ComposedMovePlan {
  const bx = baseline?.location[0] ?? 0;
  const by = baseline?.location[1] ?? 0;
  const bz = baseline?.location[2] ?? 0;
  const rawPrevNet: Vec3 = [prev.location[0] - bx, prev.location[1] - by, prev.location[2] - bz];
  const hasPrevNet = rawPrevNet.some((v) => Math.abs(v) > EPS);

  if (currentCarrierYaw === null) {
    return {
      nextLocation: [prev.location[0] + deltaIfc[0], prev.location[1] + deltaIfc[1], prev.location[2] + deltaIfc[2]],
      frameAction: 'clear',
    };
  }
  if (hasPrevNet && !prevFrame && Math.abs(currentCarrierYaw) > EPS) {
    return {
      nextLocation: [prev.location[0] + deltaIfc[0], prev.location[1] + deltaIfc[1], prev.location[2] + deltaIfc[2]],
      frameAction: 'clear',
    };
  }
  const baseNet = hasPrevNet && prevFrame
    ? rotateIfcXY(rawPrevNet, currentCarrierYaw - prevFrame.carrierYaw)
    : rawPrevNet;
  const nextNet: Vec3 = [baseNet[0] + deltaIfc[0], baseNet[1] + deltaIfc[1], baseNet[2] + deltaIfc[2]];
  if (nextNet.every((v) => Math.abs(v) <= EPS)) {
    return { nextLocation: [bx, by, bz], frameAction: 'clear' };
  }
  return {
    nextLocation: [bx + nextNet[0], by + nextNet[1], bz + nextNet[2]],
    frameAction: 'set',
    carrierYaw: currentCarrierYaw,
  };
}

/**
 * Order `sourceIds` strictly parents-before-children along `IfcLocalPlacement.PlacementRelTo`
 * so `room-step-export` and `takeEarlierPlacements` write ancestor turns before projecting
 * child moves into parent axes.
 */
export function topologicalPlacementOrder(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  sourceIds: Iterable<number>,
): number[] {
  const ids = [...sourceIds];
  if (!store.entityIndex?.byId) return ids;
  const ownerByPlacement = new Map<number, number[]>();
  const placementOf = new Map<number, number>();
  for (const id of ids) {
    const pid = asRef(attributesOf(store, id, view)?.[5]);
    if (pid === undefined) continue;
    placementOf.set(id, pid);
    let list = ownerByPlacement.get(pid);
    if (!list) { list = []; ownerByPlacement.set(pid, list); }
    list.push(id);
  }
  const visited = new Set<number>(), visiting = new Set<number>(), ordered: number[] = [];
  const visit = (id: number): void => {
    if (visited.has(id) || visiting.has(id)) return;
    visiting.add(id);
    const pid = placementOf.get(id);
    if (pid !== undefined) {
      const seen = new Set<number>([pid]);
      let parent = asRef(attributesOf(store, pid, view)?.[0]);
      while (parent !== undefined && !seen.has(parent)) {
        seen.add(parent);
        const parents = ownerByPlacement.get(parent);
        if (parents) for (const p of parents) visit(p);
        parent = asRef(attributesOf(store, parent, view)?.[0]);
      }
    }
    visiting.delete(id);
    visited.add(id);
    ordered.push(id);
  };
  for (const id of ids) visit(id);
  return ordered;
}
