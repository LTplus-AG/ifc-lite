/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ancestor carrier-yaw frame helpers for shared-room placement order (#14913).
 *
 * `usd::xformop.location` always holds the plain unrotated sum so 3D shapes,
 * `setEntityPosition`, and old viewers never jump. Room-only
 * `meta.placementMoveFrame` carries `{ location, framedMove, carrierYaw, xformClock }`
 * (with `framedMove: null` as a sticky unknown sentinel once an unframed foreign
 * edit occurs under a turned carrier) so STEP export, 2D plans, and owner STEP
 * reconciliation agree across arbitrary move/turn/undo/event-arrival orders.
 */

import type { CollabSession, LocalPlacement, PlacementMoveFrame } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor } from '@ifc-lite/parser';
import { walkPlacementChain } from '@ifc-lite/data';
import { asRef, attributesOf, entityOf } from '@/lib/compare/worldPlacementAxis';
import { pathForEntity } from './entity-paths';
import { FRAME_YAW_EPS, isPlacementAxisTilted } from './placement-order';
import { yawOf } from './placement-sweep';
import { roomSymbolicSource } from './room-symbolic-source';
import type { FilePlacement, PlacementApi } from './session-attempt';

export {
  ancestorCarrierStateInSource,
  ancestorCarrierYawInSource,
  createSourceAncestorYawMemo,
  FRAME_YAW_EPS,
  isPlacementAxisTilted,
  orderPlacementEvents,
  topologicalPlacementOrder,
  type SourceAncestorState,
  type SourceAncestorYawMemo,
} from './placement-order';

export type Vec3 = [number, number, number];
/** Exact floating-point zero snap tolerance (never swallows sub-micrometre moves like 6e-7 m). */
const ZERO_SNAP_EPS = 1e-12;

const hasOwnStepFile = (store: IfcDataStore): boolean =>
  store.sourceKind !== 'tabular' && (store.source?.length ?? 0) > 0;

/** Rotate an IFC Z-up vector CCW about `+Z` by `yaw` radians. */
export function rotateIfcXY(v: readonly [number, number, number], yaw: number): Vec3 {
  if (Math.abs(yaw) <= FRAME_YAW_EPS) return [v[0], v[1], v[2]];
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
}

/** Rotate a renderer Y-up vector CCW about `+Y` by `yaw` radians (matches IFC `+Z` CCW). */
export function rotateYupXZ(v: readonly [number, number, number], yaw: number): Vec3 {
  if (Math.abs(yaw) <= FRAME_YAW_EPS) return [v[0], v[1], v[2]];
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}

/** Shared frame conversion (renderer Y-up) from `fromYaw` to `toYaw`, independent of file write thresholds. */
export function convertMoveFrameYup(moveYup: readonly [number, number, number], fromYaw: number, toYaw: number): Vec3 {
  return rotateYupXZ(moveYup, toYaw - fromYaw);
}

/** Shared frame conversion (IFC Z-up) from `fromYaw` to `toYaw`, independent of file write thresholds. */
export function convertMoveFrameIfc(moveIfc: readonly [number, number, number], fromYaw: number, toYaw: number): Vec3 {
  return rotateIfcXY(moveIfc, toYaw - fromYaw);
}

const sourcePlacementOwners = new WeakMap<IfcDataStore, Map<number, number[]>>();

/** Base `IfcLocalPlacement` expressId -> owning product expressIds from `store.source`. */
function placementOwnersOf(store: IfcDataStore): Map<number, number[]> {
  let index = sourcePlacementOwners.get(store);
  if (index) return index;
  index = new Map();
  if (!store.source?.length || !store.entities?.expressId) {
    sourcePlacementOwners.set(store, index);
    return index;
  }
  const extractor = new EntityExtractor(store.source);
  // @raw-entity-enumeration-ok source placement owners; live overlay creations/relinks/tombstones are merged by ownersAtPlacement
  for (const id of store.entities.expressId) {
    // @raw-entity-enumeration-ok matching raw entity lookup for the base source index
    const ref = store.entityIndex.byId.get(id);
    if (!ref) continue;
    const pid = asRef(extractor.extractEntity(ref)?.attributes?.[5]);
    if (pid === undefined) continue;
    let list = index.get(pid);
    if (!list) { list = []; index.set(pid, list); }
    list.push(id);
  }
  sourcePlacementOwners.set(store, index);
  return index;
}

interface ViewPlacementIndex { readonly revision: number; readonly added: Map<number, number[]>; readonly relinked: Map<number, number | undefined> }
const viewPlacementCache = new WeakMap<MutablePropertyView, ViewPlacementIndex>();

/** O(1) cached index of live `@5` relinks and newly created entities per mutation revision (invalidated by undo/redo). */
function overlayPlacementIndex(view: MutablePropertyView): ViewPlacementIndex {
  const revision = view.getMutationRevision(), cached = viewPlacementCache.get(view);
  if (cached && cached.revision === revision) return cached;
  const added = new Map<number, number[]>(), relinked = new Map<number, number | undefined>();
  const push = (pid: number, owner: number) => {
    const list = added.get(pid);
    if (list) { if (!list.includes(owner)) list.push(owner); } else added.set(pid, [owner]);
  };
  for (const mut of view.getMutations()) {
    if (mut.undone) continue;
    if ((mut.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && mut.attributeName === '@5')
      || (mut.type === 'UPDATE_ATTRIBUTE' && mut.attributeName === 'ObjectPlacement')) {
      relinked.set(mut.entityId, asRef(mut.newValue));
    }
  }
  for (const [owner, pid] of relinked) {
    if (!view.isDeleted(owner) && pid !== undefined) push(pid, owner);
  }
  for (const created of view.getNewEntities()) {
    if (view.isDeleted(created.expressId) || relinked.has(created.expressId)) continue;
    const pid = asRef(created.attributes[5]);
    if (pid !== undefined) push(pid, created.expressId);
  }
  const built: ViewPlacementIndex = { revision, added, relinked };
  viewPlacementCache.set(view, built);
  return built;
}

function ownersAtPlacement(store: IfcDataStore, pid: number, view?: MutablePropertyView | null): number[] {
  const base = placementOwnersOf(store).get(pid) ?? [];
  if (!view) return base;
  const overlay = overlayPlacementIndex(view), extra = overlay.added.get(pid);
  if (!extra && overlay.relinked.size === 0 && view.getMutationCount() === 0) return base;
  const out: number[] = [];
  for (const id of base) {
    if (view.isDeleted(id)) continue;
    if (overlay.relinked.has(id) && overlay.relinked.get(id) !== pid) continue;
    out.push(id);
  }
  if (extra) for (const id of extra) if (!out.includes(id)) out.push(id);
  return out;
}

export type CarrierYawResult = number | 'unavailable' | 'ambiguous';

/**
 * Total ancestor carrier yaw delta (radians, model `+Z` CCW) currently in the
 * room document for `entityId` (in `store`'s id space), `'unavailable'` when
 * the placement chain cannot be read (e.g. sourceless guest), or `'ambiguous'`
 * when a turned ancestor is tilted or the chain is cyclic.
 */
export function ancestorCarrierYawInDoc(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  doc: CollabSession['doc'],
  placementApi: Pick<PlacementApi, 'getEntityPlacement' | 'getPlacementBaseline'>,
  entityId: number,
): CarrierYawResult {
  const own = hasOwnStepFile(store);
  const roomSource = own ? undefined : roomSymbolicSource(store);
  const stepStore = own ? store : roomSource?.dataStore;
  const activeView = own ? view : null;
  if (!stepStore || !stepStore.entityIndex?.byId) return 'unavailable';

  let sourceId = entityId;
  if (roomSource) {
    let found: number | undefined;
    for (const [src, room] of roomSource.ownerIds) {
      if (room === entityId) { found = src; break; }
    }
    if (found === undefined) return 'unavailable';
    sourceId = found;
  }

  const ownPid = asRef(attributesOf(stepStore, sourceId, activeView)?.[5]);
  if (ownPid === undefined) return 0;

  const walked = walkPlacementChain(ownPid, (id) => {
    const entity = entityOf(stepStore, id, activeView);
    return entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(entity.attributes[0]) : undefined;
  });
  if (walked.end === 'cycle') return 'ambiguous';
  if (walked.ids.length <= 1) return 0;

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
      if (Math.abs(dyaw) > FRAME_YAW_EPS) {
        if (isPlacementAxisTilted(stepStore, pid, activeView)) return 'ambiguous';
        totalYaw += dyaw;
        break;
      }
    }
  }
  return totalYaw;
}

export interface FileCarrierState {
  /** Total yaw delta (radians, model `+Z` CCW) of ancestors currently written in the file. */
  readonly yaw: number;
  /** True when an ancestor has a room turn that the file refused (`placementLeftOut`). */
  readonly omittedAncestor: boolean;
  /** Monotonic sum of ancestor yaw writes currently in the owner's file. */
  readonly ancestorTurnCount: number;
}

/**
 * Total ancestor carrier yaw currently written into the owner's IFC file
 * (`filePlacements`), independent of whether sibling room events arrived out
 * of order, plus whether any turned ancestor was refused into `placementLeftOut`.
 */
export function ancestorCarrierYawInFile(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  filePlacements: ReadonlyMap<number, FilePlacement>,
  placementLeftOut: ReadonlyMap<number, string>,
  toGlobalId: (localId: number) => number,
  doc: CollabSession['doc'],
  placementApi: Pick<PlacementApi, 'getEntityPlacement' | 'getPlacementBaseline'>,
  entityId: number,
): FileCarrierState | null {
  if (!store.entityIndex?.byId) return null;
  const ownPid = asRef(attributesOf(store, entityId, view)?.[5]);
  if (ownPid === undefined) return { yaw: 0, omittedAncestor: false, ancestorTurnCount: 0 };
  const walked = walkPlacementChain(ownPid, (id) => {
    const entity = entityOf(store, id, view);
    return entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(entity.attributes[0]) : undefined;
  });
  if (walked.end === 'cycle') return null;
  if (walked.ids.length <= 1) return { yaw: 0, omittedAncestor: false, ancestorTurnCount: 0 };

  let totalYaw = 0;
  let omittedAncestor = false;
  let ancestorTurnCount = 0;
  for (let i = 1; i < walked.ids.length; i++) {
    const pid = walked.ids[i]!;
    const owners = ownersAtPlacement(store, pid, view);
    let appliedHere = false;
    for (const ancestorId of owners) {
      const entry = filePlacements.get(ancestorId);
      ancestorTurnCount += entry?.turnCount ?? 0;
      if (placementLeftOut.has(toGlobalId(ancestorId))) {
        const path = pathForEntity(store, ancestorId);
        const curr = path ? placementApi.getEntityPlacement(doc, path) : null;
        const base = path ? placementApi.getPlacementBaseline(doc, path) : null;
        if (curr && Math.abs(yawOf(curr) - yawOf(base)) > FRAME_YAW_EPS) omittedAncestor = true;
      }
      if (appliedHere) continue;
      const dyaw = entry?.yaw ?? 0;
      if (Math.abs(dyaw) > FRAME_YAW_EPS) {
        if (isPlacementAxisTilted(store, pid, view)) return null;
        totalYaw += dyaw;
        appliedHere = true;
      }
    }
  }
  return { yaw: totalYaw, omittedAncestor, ancestorTurnCount };
}

export interface ComposedMovePlan {
  /** Always the plain unrotated sum `prev.location + deltaIfc` (for 3D, `setEntityPosition`, and old viewers). */
  readonly nextLocation: Vec3;
  readonly frameAction: 'set' | 'leave';
  readonly carrierYaw?: number;
  /** Framed net move relative to baseline in `carrierYaw` frame, or `null` for sticky unknown sentinel. */
  readonly framedMove?: Vec3 | null;
}

/**
 * Plan a model-axis move `deltaIfc` onto `prev` (relative to `baseline`) under
 * `currentCarrierYaw`. Keeps `nextLocation` as the plain sum and always writes
 * an authoritative `meta.placementMoveFrame` (including `[0, 0, 0]` when both
 * plain and framed totals return to zero, so an offline owner receiving a
 * batched inverse undo removes any prior framed displacement; with nonzero
 * `carrierYaw`, a later old-viewer edit invalidates this note as `'turned'`,
 * which fails closed with a warning in STEP export). Leaves the note untouched
 * when the chain is `'unavailable'` (sourceless guest).
 */
export function composeMoveAtCarrierYaw(
  prev: LocalPlacement,
  baseline: LocalPlacement | null,
  prevFrame: PlacementMoveFrame | null,
  currentCarrierYaw: CarrierYawResult,
  deltaIfc: readonly [number, number, number],
  invalidFrame: 'unknown' | 'turned' | 'plain' | false = false,
): ComposedMovePlan {
  const bx = baseline?.location[0] ?? 0, by = baseline?.location[1] ?? 0, bz = baseline?.location[2] ?? 0;
  const baseLoc: Vec3 = [bx, by, bz];
  const rawPlainNet: Vec3 = [prev.location[0] - bx, prev.location[1] - by, prev.location[2] - bz];
  const hasPlainNet = rawPlainNet.some((v, i) => Math.abs(v) > Math.max(FRAME_YAW_EPS, 1e-12 * Math.max(Math.abs(prev.location[i]!), Math.abs(baseLoc[i]!))));
  const nextPlainNet: Vec3 = [rawPlainNet[0] + deltaIfc[0], rawPlainNet[1] + deltaIfc[1], rawPlainNet[2] + deltaIfc[2]];
  const plainZero = nextPlainNet.every((v) => Math.abs(v) <= ZERO_SNAP_EPS);
  const nextLocation: Vec3 = plainZero ? [bx, by, bz] : [bx + nextPlainNet[0], by + nextPlainNet[1], bz + nextPlainNet[2]];

  if (currentCarrierYaw === 'unavailable') return { nextLocation, frameAction: 'leave' };

  // Sticky unknown sentinel: once an unframed foreign edit happens under a turned parent (or invalidated a turned/unknown note),
  // keep `framedMove: null` across subsequent moves (even back to plain zero) so STEP warns instead of guessing.
  if (
    prevFrame?.framedMove === null
    || invalidFrame === 'unknown'
    || invalidFrame === 'turned'
    || currentCarrierYaw === 'ambiguous'
    || (!prevFrame && (hasPlainNet || invalidFrame === 'plain') && Math.abs(currentCarrierYaw) > FRAME_YAW_EPS)
  ) {
    return { nextLocation, frameAction: 'set', carrierYaw: currentCarrierYaw === 'ambiguous' ? 0 : currentCarrierYaw, framedMove: null };
  }

  const prevFramed: Vec3 = prevFrame
    ? convertMoveFrameIfc(prevFrame.framedMove, prevFrame.carrierYaw, currentCarrierYaw)
    : rawPlainNet;
  const nextFramed: Vec3 = [prevFramed[0] + deltaIfc[0], prevFramed[1] + deltaIfc[1], prevFramed[2] + deltaIfc[2]];
  const framedZero = nextFramed.every((v) => Math.abs(v) <= ZERO_SNAP_EPS);
  return {
    nextLocation,
    frameAction: 'set',
    carrierYaw: currentCarrierYaw,
    framedMove: framedZero ? [0, 0, 0] : nextFramed,
  };
}
