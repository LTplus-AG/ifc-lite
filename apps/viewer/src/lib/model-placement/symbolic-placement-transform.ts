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
import { asRef, attributesOf, axisPlacementMatrix, entityOf, multiply, type PlacementMutationOverlay } from '@/lib/compare/worldPlacementAxis';
import { applyPlanTransforms, collectOwnersAndBounds, composePlanTransform2D, IDENTITY_PLAN, invertRigid4x4, isFinitePlan, isIdentityPlan, mergeBounds, planTransformToIfcDelta, rotationTransform2D, shiftTranslation, type PlanTransform2D } from './plan-transform-2d';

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
  const unitScale = store.lengthUnitScale ?? 1;
  const rx = rtcFrame?.needsShift ? rtcFrame.x : 0;
  const ry = rtcFrame?.needsShift ? rtcFrame.y : 0;
  const rz = rtcFrame?.needsShift ? rtcFrame.z : 0;
  const transforms = new Map<number, PlanTransform2D>();
  for (const owner of owners.keys()) {
    const base = composeWorldPlacementWithView(store, owner, null, baseCache);
    const curr = composeWorldPlacementWithView(store, owner, view, currCache);
    if (!base || !curr) continue;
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
  unitScale: number;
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

function buildRoomChainContext(source: RoomSymbolicSource): RoomChainContext | null {
  const activeByOwner = new Map<number, CarrierDelta>();
  for (const [owner, current] of source.placements) {
    const baseline = source.baselines.get(owner);
    if (!baseline || !source.ownerIds.has(owner)) continue;
    const mf = source.moveFrames?.get(owner);
    const fm = mf?.framedMove;
    const x = fm ? fm[0] : current.location[0] - baseline.location[0];
    const y = fm ? -fm[1] : -(current.location[1] - baseline.location[1]);
    const worldY = fm ? fm[2] : current.location[2] - baseline.location[2];
    const angle = yawOf(current) - yawOf(baseline);
    if (Math.abs(x) <= EPS && Math.abs(y) <= EPS && Math.abs(worldY) <= EPS && Math.abs(angle) <= EPS) continue;
    activeByOwner.set(owner, { x, y, worldY, angle });
  }
  if (activeByOwner.size === 0) return null;

  const store = source.dataStore;
  const hasStep = Boolean(store?.entityIndex?.byId);
  const unitScale = store?.lengthUnitScale ?? 1;
  const baseCache: WorldPlacementCache = new Map();
  const activeByPlacement = new Map<number, { owner: number; delta: CarrierDelta }>();
  if (hasStep) {
    for (const [owner, delta] of activeByOwner) {
      const pid = asRef(attributesOf(store, owner)?.[5]);
      if (pid !== undefined && !activeByPlacement.has(pid)) activeByPlacement.set(pid, { owner, delta });
    }
  }

  let rtcX = source.rtcFrame?.needsShift ? source.rtcFrame.x : 0;
  let rtcY = source.rtcFrame?.needsShift ? source.rtcFrame.y : 0;
  let knownRtc = Boolean(source.rtcFrame);
  if (!source.rtcFrame?.needsShift && hasStep && source.points?.size) {
    for (const [id, pt] of source.points) {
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
        rtcX = world[3]! * unitScale - pt[0];
        rtcY = world[7]! * unitScale + pt[2];
        knownRtc = true;
        break;
      }
    }
  }
  return { hasStep, unitScale, baseCache, activeByOwner, activeByPlacement, rtcX, rtcY, knownRtc };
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

function isAxisTilted(store: IfcDataStore, pid: number | undefined): boolean {
  const axId = pid !== undefined ? asRef(entityOf(store, pid)?.attributes[1]) : undefined;
  const dirId = axId !== undefined ? asRef(entityOf(store, axId)?.attributes[1]) : undefined;
  const r = dirId !== undefined ? entityOf(store, dirId)?.attributes[0] : undefined;
  return Array.isArray(r) && Math.hypot(Number(r[0]) || 0, Number(r[1]) || 0) > EPS;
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

  const pivotOf = (carrierOwner: number, placementId: number | undefined): [number, number] => {
    if (ctx.hasStep && placementId !== undefined) {
      const world = composeChainWithView(source.dataStore, placementId, null, ctx.baseCache);
      if (world) {
        const px = world[3]! * ctx.unitScale - ctx.rtcX;
        const py = -(world[7]! * ctx.unitScale - ctx.rtcY);
        if (!bounds || ctx.knownRtc || Math.hypot(px, py) <= 1000) return [px, py];
      }
    }
    const pt = source.points?.get(carrierOwner);
    if (pt) return [pt[0], pt[2]];
    const b = bounds?.get(carrierOwner) ?? carrierBounds?.get(carrierOwner);
    return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : [0, 0];
  };

  let transform = IDENTITY_PLAN;
  let moveX = 0, moveY = 0, moveWorldY = 0;
  for (let i = 0; i < chain.length; i++) {
    const carrier = chain[i]!;
    if (Math.abs(carrier.delta.angle) > EPS) {
      const [px, py] = pivotOf(carrier.owner, carrier.placementId);
      transform = composePlanTransform2D(rotationTransform2D(px, py, carrier.delta.angle), transform);
    }
    let mx = carrier.delta.x, my = carrier.delta.y;
    const mf = source.moveFrames?.get(carrier.owner);
    if (mf?.framedMove && (Math.abs(mx) > EPS || Math.abs(my) > EPS)) {
      let ancestorsYaw = 0, tilted = false;
      for (let j = i + 1; j < chain.length; j++) {
        const anc = chain[j]!;
        if (Math.abs(anc.delta.angle) <= EPS) continue;
        if (isAxisTilted(source.dataStore, anc.placementId)) { tilted = true; break; }
        ancestorsYaw += anc.delta.angle;
      }
      const dy = tilted ? 0 : ancestorsYaw - mf.carrierYaw;
      if (Math.abs(dy) > EPS) { const c = Math.cos(dy), s = Math.sin(dy); [mx, my] = [mx * c + my * s, -mx * s + my * c]; }
    }
    moveX += mx;
    moveY += my;
    moveWorldY += carrier.delta.worldY;
  }
  transform = { ...transform, tx: transform.tx + moveX, ty: transform.ty + moveY, worldY: transform.worldY + moveWorldY };
  return isFinitePlan(transform) && !isIdentityPlan(transform) ? transform : null;
}

/** Shared-room placement-chain composition for `placeRoomSymbolic`. */
export function placeRoomChainSymbolic(flat: FlatSymbolic, source: RoomSymbolicSource): FlatSymbolic {
  const ctx = buildRoomChainContext(source);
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

function sourceIdForRoom(source: RoomSymbolicSource, roomExpressId: number): number | undefined {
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
  return multiply(planTransformToIfcDelta(t, -ctx.rtcX, -ctx.rtcY, ctx.unitScale || 1), base);
}

/** Batch resolver for the row-major 4x4 IFC Z-up delta (`M_curr * M_base^-1`, metres in `rtcIfc`), or `null` when unchanged. */
export function createEffectivePlacementDeltaResolver(
  store: IfcDataStore, view: MutablePropertyView | null | undefined,
  roomSource: RoomSymbolicSource | undefined, rtcIfc: readonly [number, number, number],
): ((expressId: number) => readonly number[] | null) | null {
  if (roomSource) {
    const ctx = buildRoomChainContext(roomSource);
    if (!ctx) return null;
    const dx = rtcIfc[0] - ctx.rtcX, dy = rtcIfc[1] - ctx.rtcY;
    return (expressId: number) => {
      const sourceId = sourceIdForRoom(roomSource, expressId);
      const t = sourceId === undefined ? null : composeRoomOwnerTransform(sourceId, roomSource, ctx);
      return t ? planTransformToIfcDelta(t, dx, dy, 1) : null;
    };
  }
  if (!view || placementMutationKey(store, view) === '0') return null;
  const baseCache: WorldPlacementCache = new Map(), currCache: WorldPlacementCache = new Map();
  const unitScale = store.lengthUnitScale ?? 1, [rx, ry, rz] = rtcIfc;
  return (expressId: number) => {
    const base = composeWorldPlacementWithView(store, expressId, null, baseCache);
    const curr = composeWorldPlacementWithView(store, expressId, view, currCache);
    if (!base || !curr) return null;
    const d = multiply(shiftTranslation(curr, unitScale, rx, ry, rz), invertRigid4x4(shiftTranslation(base, unitScale, rx, ry, rz)));
    for (let i = 0; i < 16; i++) if (Math.abs(d[i]! - (i % 5 === 0 ? 1 : 0)) > 1e-9) return d;
    return null;
  };
}
