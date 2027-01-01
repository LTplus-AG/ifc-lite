/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Composed baseline-to-current placement transforms for 2D symbolic lines and
 * synthetic opening frames (#14913).
 *
 * Both own-session edits (`MutablePropertyView`) and shared-room sessions
 * (`RoomSymbolicSource`) start from immutable STEP bytes whose `FlatSymbolic`
 * primitives sit at baseline poses. Walking the full `IfcLocalPlacement`
 * `PlacementRelTo` chain composes every carrier's rotation around its baseline
 * pivot and its translation into one planar transform applied once per
 * primitive.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { walkPlacementChain } from '@ifc-lite/data';
import type { RtcFrame } from '@ifc-lite/geometry';
import type { LocalPlacement } from '@ifc-lite/collab';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { FlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';
import type { RoomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import {
  asRef, attributesOf, axisPlacementMatrix, entityOf, multiply, type PlacementMutationOverlay,
} from '@/lib/compare/worldPlacementAxis';
import { entityLengthScale } from '@/lib/units/entity-owner-units';
import {
  applyPlanTransforms,
  collectOwnersAndBounds,
  composeCarrierPlanTransform,
  invertRigid4x4,
  isFinitePlan,
  isIdentityPlan,
  isNearOrigin3D,
  mergeBounds,
  planTransformToIfcDelta,
  roomPointInPlanFrame,
  shiftTranslation,
  type PlanTransform2D,
} from './plan-transform-2d';

export type WorldPlacementCache = Map<number, readonly number[] | null>;

const EPS = 1e-12;
const PLACEMENT_MUTATION_TYPES = new Set([
  'UPDATE_ATTRIBUTE', 'UPDATE_POSITIONAL_ATTRIBUTE', 'UPDATE_ENTITY_TYPE', 'CREATE_ENTITY', 'DELETE_ENTITY',
]);
const PLACEMENT_ENTITY_TYPES = new Set([
  'IFCLOCALPLACEMENT', 'IFCAXIS2PLACEMENT3D', 'IFCAXIS2PLACEMENT2D', 'IFCCARTESIANPOINT', 'IFCDIRECTION',
]);

/** Compose an `IfcLocalPlacement` chain in native IFC Z-up units, optionally overlaying `view`. */
export function composeChainWithView(
  store: IfcDataStore,
  placementId: number,
  view?: PlacementMutationOverlay | null,
  cache?: WorldPlacementCache,
): readonly number[] | null {
  const walked = walkPlacementChain(
    placementId,
    (id) => {
      const entity = entityOf(store, id, view);
      return entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(entity.attributes[0]) : undefined;
    },
    { stopAt: (id) => cache?.has(id) === true },
  );
  const stopped = walked.end === 'stopped';
  const links = stopped ? walked.ids.slice(0, -1) : walked.ids;
  let world: readonly number[] | null | undefined = stopped ? cache!.get(walked.ids[walked.ids.length - 1]!) : undefined;
  if (walked.end === 'cycle') world = null;
  for (let i = links.length - 1; i >= 0; i--) {
    const id = links[i]!;
    if (world !== null) {
      const entity = entityOf(store, id, view);
      const local = entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT'
        ? axisPlacementMatrix(store, asRef(entity.attributes[1]), view)
        : undefined;
      world = !local ? null : world === undefined ? local : multiply(world, local);
    }
    cache?.set(id, world ?? null);
  }
  return world ?? null;
}

/** Composed world placement (row-major 4x4, native IFC Z-up units) of a product through `view`. */
export function composeWorldPlacementWithView(
  store: IfcDataStore,
  localId: number,
  view?: PlacementMutationOverlay | null,
  cache?: WorldPlacementCache,
): readonly number[] | undefined {
  const placementId = asRef(attributesOf(store, localId, view)?.[5]);
  if (placementId === undefined) return undefined;
  return composeChainWithView(store, placementId, view, cache) ?? undefined;
}

/**
 * Deterministic key over active placement mutations in `view`. Returns `'0'`
 * when no active placement mutation exists, so non-placement edits (e.g. Name
 * or property edits) never invalidate 2D drawing caches.
 */
export function placementMutationKey(store: IfcDataStore, view: MutablePropertyView | null | undefined): string {
  if (!view || !view.hasPendingChanges()) return '0';
  const ids: string[] = [];
  for (const m of view.getMutations()) {
    if (m.undone || !PLACEMENT_MUTATION_TYPES.has(m.type)) continue;
    if (m.attributeName === 'ObjectPlacement' || m.attributeName === '@5') {
      ids.push(m.id);
      continue;
    }
    const type = (
      view.getNewEntity(m.entityId)?.type
      ?? entityOf(store, m.entityId)?.type
      ?? store.entities?.getTypeName(m.entityId)
      ?? ''
    ).toUpperCase();
    if (PLACEMENT_ENTITY_TYPES.has(type)) ids.push(m.id);
  }
  return ids.length === 0 ? '0' : ids.join(',');
}

/** Own-session baseline-to-current placement transforms from `MutablePropertyView`. */
export function placeMutatedSymbolic(
  flat: FlatSymbolic,
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  rtcFrame?: RtcFrame,
): FlatSymbolic {
  if (!view || placementMutationKey(store, view) === '0') return flat;
  const owners = collectOwnersAndBounds(flat);
  if (owners.size === 0) return flat;
  const baseCache: WorldPlacementCache = new Map();
  const currCache: WorldPlacementCache = new Map();
  const rx = rtcFrame?.needsShift ? rtcFrame.x : 0;
  const ry = rtcFrame?.needsShift ? rtcFrame.y : 0;
  const rz = rtcFrame?.needsShift ? rtcFrame.z : 0;
  const transforms = new Map<number, PlanTransform2D>();
  for (const owner of owners.keys()) {
    const base = composeWorldPlacementWithView(store, owner, null, baseCache);
    const curr = composeWorldPlacementWithView(store, owner, view, currCache);
    if (!base || !curr) continue;
    const unitScale = entityLengthScale(store, owner);
    const baseS = shiftTranslation(base, unitScale, rx, ry, rz);
    const currS = shiftTranslation(curr, unitScale, rx, ry, rz);
    const delta = multiply(currS, invertRigid4x4(baseS));
    const plan: PlanTransform2D = {
      m00: delta[0]!, m01: -delta[1]!, tx: delta[3]!,
      m10: -delta[4]!, m11: delta[5]!, ty: -delta[7]!,
      worldY: delta[11]!,
      angle: Math.atan2(delta[4]!, delta[0]!),
    };
    if (isFinitePlan(plan) && !isIdentityPlan(plan)) transforms.set(owner, plan);
  }
  return applyPlanTransforms(flat, transforms);
}

interface CarrierDelta { x: number; y: number; worldY: number; angle: number }

function yawOf(placement: LocalPlacement | undefined): number {
  const ref = placement?.refDirection ?? [1, 0, 0];
  return Math.atan2(ref[1], ref[0]);
}

interface RoomChainContext {
  hasStep: boolean;
  /** Metres per length unit of the project that owns the element (#14634). */
  scaleOf: (expressId: number) => number;
  baseCache: WorldPlacementCache;
  activeByOwner: Map<number, CarrierDelta>;
  activeByPlacement: Map<number, { owner: number; delta: CarrierDelta }>;
  rtcX: number;
  rtcY: number;
  knownRtc: boolean;
}

function parentPlacementOf(store: IfcDataStore, placementId: number): number | undefined {
  const entity = entityOf(store, placementId);
  return entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(entity.attributes[0]) : undefined;
}

function buildRoomChainContext(source: RoomSymbolicSource, explicitFrame?: RtcFrame): RoomChainContext | null {
  const activeByOwner = new Map<number, CarrierDelta>();
  for (const [owner, current] of source.placements) {
    const baseline = source.baselines.get(owner);
    if (!baseline || !source.ownerIds.has(owner)) continue;
    // Match rendererDeltaForPlacement even in legacy rooms. Rotating only the 2D move would detach symbols from meshes.
    const x = current.location[0] - baseline.location[0];
    const y = -(current.location[1] - baseline.location[1]);
    const worldY = current.location[2] - baseline.location[2];
    const angle = yawOf(current) - yawOf(baseline);
    if (Math.abs(x) <= EPS && Math.abs(y) <= EPS && Math.abs(worldY) <= EPS && Math.abs(angle) <= EPS) continue;
    activeByOwner.set(owner, { x, y, worldY, angle });
  }
  if (activeByOwner.size === 0 && !(source.pointCarrierYaws?.size && (source.nativePoints?.size || source.points?.size))) return null;

  const store = source.dataStore;
  // @raw-entity-enumeration-ok Check only whether the immutable portable STEP source has an index for baseline placements.
  const hasStep = Boolean(store?.entityIndex?.byId);
  const scaleOf = (id: number): number => (store ? entityLengthScale(store, id) : 1);
  const baseCache: WorldPlacementCache = new Map();
  const activeByPlacement = new Map<number, { owner: number; delta: CarrierDelta }>();
  if (hasStep) {
    for (const [owner, delta] of activeByOwner) {
      const pid = asRef(attributesOf(store, owner)?.[5]);
      if (pid !== undefined && !activeByPlacement.has(pid)) activeByPlacement.set(pid, { owner, delta });
    }
  }

  const frame = explicitFrame ?? source.rtcFrame;
  let rtcX = frame?.needsShift ? frame.x : 0, rtcY = frame?.needsShift ? frame.y : 0, knownRtc = Boolean(frame);
  const leg = !knownRtc ? source.legacyRtcOffset : undefined;
  if (leg && (leg.x !== 0 || leg.y !== 0 || leg.z !== 0)) { rtcX = leg.x; rtcY = leg.y; knownRtc = true; }
  const shift = source.originShift;
  if (!knownRtc && hasStep && source.points?.size) {
    for (const [id, rawPt] of source.points) {
      if (source.pointCarrierYaws?.has(id)) continue;
      const pt = shift ? [rawPt[0] + shift.x, rawPt[1] + shift.y, rawPt[2] + shift.z] as const : rawPt;
      const ownDelta = activeByOwner.get(id);
      if (ownDelta && (Math.abs(ownDelta.x) > EPS || Math.abs(ownDelta.y) > EPS)) continue;
      const ownPid = asRef(attributesOf(store, id)?.[5]);
      if (ownPid === undefined) continue;
      let ancestorActive = false;
      const visited = new Set<number>([ownPid]);
      let parent = parentPlacementOf(store, ownPid);
      while (parent !== undefined && !visited.has(parent)) {
        visited.add(parent);
        if (activeByPlacement.has(parent)) { ancestorActive = true; break; }
        parent = parentPlacementOf(store, parent);
      }
      if (ancestorActive) continue;
      const world = composeChainWithView(store, ownPid, null, baseCache);
      if (world) {
        const unitScale = scaleOf(id);
        // A live remesh can leave a child point at its previous turned
        // position even after undo. Skip near-origin entries (e.g. IfcSite at 0)
        // so a far-away building/storey later in the map still supplies RTC.
        if (isNearOrigin3D(world[3]! * unitScale, world[11]! * unitScale, world[7]! * unitScale)) continue;
        rtcX = world[3]! * unitScale - pt[0];
        rtcY = world[7]! * unitScale + pt[2];
        knownRtc = true;
        break;
      }
    }
  }
  const hasTurnedCarrier = Array.from(activeByOwner.values()).some((d) => Math.abs(d.angle) > EPS);
  if (source.pointCarrierYaws?.size && (source.nativePoints?.size || source.points?.size)) {
    for (const [owner, yaws] of source.pointCarrierYaws) {
      const pt = roomPointInPlanFrame(source.nativePoints?.get(owner), source.points?.get(owner), shift, rtcX, rtcY, knownRtc);
      if (!pt || activeByOwner.has(owner) || !source.ownerIds.has(owner)) continue;
      const pid = hasStep ? asRef(attributesOf(store, owner)?.[5]) : undefined;
      if (yaws.length > 0) {
        if (!hasTurnedCarrier) continue;
      } else {
        const world = pid !== undefined ? composeChainWithView(store, pid, null, baseCache) : null;
        if (!world) continue;
        const unitScale = scaleOf(owner);
        const sx = world[3]! * unitScale - rtcX, sy = -(world[7]! * unitScale - rtcY);
        if ((!knownRtc && !isNearOrigin3D(sx, world[11]! * unitScale, sy)) || Math.hypot(pt[0] - sx, pt[2] - sy) <= 1e-4) continue;
      }
      const zero: CarrierDelta = { x: 0, y: 0, worldY: 0, angle: 0 };
      activeByOwner.set(owner, zero);
      if (pid !== undefined && !activeByPlacement.has(pid)) activeByPlacement.set(pid, { owner, delta: zero });
    }
  }
  if (activeByOwner.size === 0) return null;
  return { hasStep, scaleOf, baseCache, activeByOwner, activeByPlacement, rtcX, rtcY, knownRtc };
}

function carrierChainOf(
  owner: number,
  source: RoomSymbolicSource,
  ctx: RoomChainContext,
): Array<{ owner: number; placementId: number | undefined; delta: CarrierDelta }> {
  const chain: Array<{ owner: number; placementId: number | undefined; delta: CarrierDelta }> = [];
  const ownPid = ctx.hasStep ? asRef(attributesOf(source.dataStore, owner)?.[5]) : undefined;
  const ownDelta = ctx.activeByOwner.get(owner);
  if (ownDelta) chain.push({ owner, placementId: ownPid, delta: ownDelta });
  if (ctx.hasStep && ownPid !== undefined) {
    const visited = new Set<number>([ownPid]);
    let parent = parentPlacementOf(source.dataStore, ownPid);
    while (parent !== undefined && !visited.has(parent)) {
      visited.add(parent);
      const carrier = ctx.activeByPlacement.get(parent);
      if (carrier) chain.push({ owner: carrier.owner, placementId: parent, delta: carrier.delta });
      parent = parentPlacementOf(source.dataStore, parent);
    }
  }
  return chain;
}

function composeRoomOwnerTransform(
  owner: number,
  source: RoomSymbolicSource,
  ctx: RoomChainContext,
  bounds?: ReadonlyMap<number, [number, number, number, number]>,
  carrierBounds?: ReadonlyMap<number, [number, number, number, number]>,
): PlanTransform2D | null {
  const chain = carrierChainOf(owner, source, ctx);
  if (chain.length === 0) return null;

  const stepOriginOf = (id: number, placementId: number | undefined): [number, number, number] | null => {
    if (!ctx.hasStep || placementId === undefined) return null;
    const world = composeChainWithView(source.dataStore, placementId, null, ctx.baseCache);
    if (!world) return null;
    const scale = ctx.scaleOf(id);
    return [world[3]! * scale - ctx.rtcX, world[11]! * scale, -(world[7]! * scale - ctx.rtcY)];
  };
  const inPlanFrame = (p: readonly [number, number, number]): boolean => ctx.knownRtc || isNearOrigin3D(p[0], p[1], p[2]);
  const pointOf = (id: number) => roomPointInPlanFrame(source.nativePoints?.get(id), source.points?.get(id), source.originShift, ctx.rtcX, ctx.rtcY, ctx.knownRtc);
  const pivotOf = (carrierOwner: number, step: [number, number, number] | null): [number, number] => {
    if (step && (!bounds || inPlanFrame(step))) return [step[0], step[2]];
    const pt = pointOf(carrierOwner);
    if (pt) return [pt[0], pt[2]];
    const b = bounds?.get(carrierOwner) ?? carrierBounds?.get(carrierOwner);
    return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : [0, 0];
  };
  const steps = chain.map((carrier) => {
    const step = stepOriginOf(carrier.owner, carrier.placementId);
    return {
      carrierId: carrier.owner,
      dx: carrier.delta.x, dy: carrier.delta.y, worldY: carrier.delta.worldY, angle: carrier.delta.angle,
      pivot: pivotOf(carrier.owner, step),
      planBase: step && inPlanFrame(step) ? [step[0], step[2]] as const : null,
      point: pointOf(carrier.owner),
      pointCarrierYaws: source.pointCarrierYaws?.get(carrier.owner),
      isOwner: carrier.owner === owner,
    };
  });
  const ownPid = ctx.hasStep ? asRef(attributesOf(source.dataStore, owner)?.[5]) : undefined;
  const ownStep = stepOriginOf(owner, ownPid);
  const ownDelta = ctx.activeByOwner.get(owner);
  return composeCarrierPlanTransform(steps, {
    planBase: ownStep && inPlanFrame(ownStep) ? [ownStep[0], ownStep[2]] as const : null,
    point: pointOf(owner),
    pointCarrierYaws: source.pointCarrierYaws?.get(owner),
    dx: ownDelta?.x ?? 0, dy: ownDelta?.y ?? 0,
  });
}

/** Shared-room placement-chain composition for `placeRoomSymbolic`. */
export function placeRoomChainSymbolic(flat: FlatSymbolic, source: RoomSymbolicSource, rtcFrame?: RtcFrame): FlatSymbolic {
  const ctx = buildRoomChainContext(source, rtcFrame);
  if (!ctx) return flat;
  const bounds = collectOwnersAndBounds(flat);
  if (bounds.size === 0) return flat;
  let carrierBounds: Map<number, [number, number, number, number]> | undefined;
  if (!ctx.knownRtc) {
    carrierBounds = new Map();
    for (const [owner, b] of bounds) {
      for (const c of carrierChainOf(owner, source, ctx)) mergeBounds(carrierBounds, c.owner, b);
    }
  }
  const transforms = new Map<number, PlanTransform2D>();
  for (const owner of bounds.keys()) {
    const t = composeRoomOwnerTransform(owner, source, ctx, bounds, carrierBounds);
    if (t) transforms.set(owner, t);
  }
  return applyPlanTransforms(flat, transforms);
}

const roomToSourceIds = new WeakMap<RoomSymbolicSource, Map<number, number>>();

export function sourceIdForRoom(source: RoomSymbolicSource, roomExpressId: number): number | undefined {
  let inverse = roomToSourceIds.get(source);
  if (!inverse) {
    inverse = new Map<number, number>();
    for (const [sourceId, roomId] of source.ownerIds) inverse.set(roomId, sourceId);
    roomToSourceIds.set(source, inverse);
  }
  return inverse.get(roomExpressId);
}

const roomCtxByPass = new WeakMap<WorldPlacementCache, Map<RoomSymbolicSource, RoomChainContext | null>>();

function roomChainContextFor(source: RoomSymbolicSource, cache?: WorldPlacementCache): RoomChainContext | null {
  if (!cache) return buildRoomChainContext(source);
  let bySource = roomCtxByPass.get(cache);
  if (!bySource) { bySource = new Map(); roomCtxByPass.set(cache, bySource); }
  if (bySource.has(source)) return bySource.get(source)!;
  const ctx = buildRoomChainContext(source);
  bySource.set(source, ctx);
  return ctx;
}

/** Effective world placement (row-major 4x4, native IFC Z-up units) for synthetic opening symbols. */
export function resolveEffectiveWorldPlacement(
  store: IfcDataStore, expressId: number, view: PlacementMutationOverlay | null | undefined,
  roomSource: RoomSymbolicSource | undefined, cache?: WorldPlacementCache,
): readonly number[] | undefined {
  if (!roomSource) return composeWorldPlacementWithView(store, expressId, view, cache);
  const sourceId = sourceIdForRoom(roomSource, expressId);
  if (sourceId === undefined) return undefined;
  const base = composeWorldPlacementWithView(roomSource.dataStore, sourceId, null, cache);
  if (!base) return undefined;
  const ctx = roomChainContextFor(roomSource, cache);
  const t = ctx ? composeRoomOwnerTransform(sourceId, roomSource, ctx) : null;
  if (!ctx || !t) return base;
  return multiply(planTransformToIfcDelta(t, -ctx.rtcX, -ctx.rtcY, ctx.scaleOf(sourceId) || 1), base);
}
