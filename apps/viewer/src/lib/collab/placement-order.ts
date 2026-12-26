/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Iterative, memoized placement-chain ordering and source ancestor-yaw lookup
 * for shared-room placement reconciliation and STEP export (#14913).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { asRef, attributesOf, entityOf, type PlacementMutationOverlay } from '@/lib/compare/worldPlacementAxis';

/** Shared yaw tolerance (radians) for frame conversions, independent of file write thresholds. */
export const FRAME_YAW_EPS = 1e-9;

const hasOwnStepFile = (store: IfcDataStore): boolean =>
  store.sourceKind !== 'tabular' && (store.source?.length ?? 0) > 0;

/** True when `placementId`'s `IfcAxis2Placement3D.Axis` is tilted away from vertical `±Z`. */
export function isPlacementAxisTilted(store: IfcDataStore, placementId: number, view?: PlacementMutationOverlay | null): boolean {
  const rel = entityOf(store, placementId, view);
  const axis3Id = rel?.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(rel.attributes[1]) : undefined;
  const axis3 = axis3Id !== undefined ? entityOf(store, axis3Id, view) : undefined;
  const dirId = axis3?.type.toUpperCase() === 'IFCAXIS2PLACEMENT3D' ? asRef(axis3.attributes[1]) : undefined;
  const ratios = dirId !== undefined ? entityOf(store, dirId, view)?.attributes[0] : undefined;
  return Array.isArray(ratios) && ratios.length >= 2 && Math.hypot(Number(ratios[0]) || 0, Number(ratios[1]) || 0) > FRAME_YAW_EPS;
}

/** Per-export memo for `ancestorCarrierStateInSource`. Immutable graph facts persist; `resolved` invalidates if `omittedTurned` grows. */
export interface SourceAncestorYawMemo {
  readonly parent: Map<number, number | undefined>;
  readonly tilted: Map<number, boolean>;
  readonly cyclic: Map<number, boolean>;
  /** Memoized presence of ANY turned placement at or above `pid` (independent of net yaw cancellation). */
  readonly hasTurned: Map<number, boolean>;
  /** Number of turned placements on `pid`'s cycle (set only for nodes directly on a cycle, so cycle members answer in O(1)). */
  readonly cycleTurnedCount: Map<number, number>;
  readonly resolved: Map<number, number | null>;
  omittedSize: number;
}

export interface SourceAncestorState {
  readonly yaw: number | null;
  readonly hasTurnedAncestor: boolean;
}

export function createSourceAncestorYawMemo(): SourceAncestorYawMemo {
  return {
    parent: new Map(),
    tilted: new Map(),
    cyclic: new Map(),
    hasTurned: new Map(),
    cycleTurnedCount: new Map(),
    resolved: new Map(),
    omittedSize: 0,
  };
}

function parentPlacementMemo(store: IfcDataStore, pid: number, memo: SourceAncestorYawMemo): number | undefined {
  if (memo.parent.has(pid)) return memo.parent.get(pid);
  const entity = entityOf(store, pid);
  const parent = entity && entity.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(entity.attributes[0]) : undefined;
  memo.parent.set(pid, parent);
  return parent;
}

/** Iteratively classify `startPid` and every placement above it as cyclic or acyclic (marking every node on or below a cycle). */
function isPlacementCyclic(store: IfcDataStore, startPid: number, memo: SourceAncestorYawMemo): boolean {
  const known = memo.cyclic.get(startPid);
  if (known !== undefined) return known;
  const path: number[] = [];
  const onPath = new Set<number>();
  let cur: number | undefined = startPid;
  let hitCycle = false;
  while (cur !== undefined) {
    const cached = memo.cyclic.get(cur);
    if (cached !== undefined) { hitCycle = cached; break; }
    if (onPath.has(cur)) { hitCycle = true; break; }
    onPath.add(cur);
    path.push(cur);
    cur = parentPlacementMemo(store, cur, memo);
  }
  for (const pid of path) memo.cyclic.set(pid, hitCycle);
  return hitCycle;
}

/**
 * O(N) memoized turned-ancestor presence for placements on or feeding into a
 * placement cycle. Caches per-cycle turned counts (`cycleTurnedCount`) and tail
 * reachability (`hasTurned`) so repeated queries never re-walk the cycle.
 */
function cyclicHasTurnedAncestor(
  store: IfcDataStore,
  ownPid: number,
  turnedYawsByPlacement: ReadonlyMap<number, number>,
  memo: SourceAncestorYawMemo,
): boolean {
  const isTurned = (pid: number): boolean => {
    const dyaw = turnedYawsByPlacement.get(pid);
    return dyaw !== undefined && Math.abs(dyaw) > FRAME_YAW_EPS;
  };
  const cachedCycle = memo.cycleTurnedCount.get(ownPid);
  if (cachedCycle !== undefined) return cachedCycle > (isTurned(ownPid) ? 1 : 0);
  const firstParent = parentPlacementMemo(store, ownPid, memo);
  if (firstParent === undefined) return false;
  const cachedTail = memo.hasTurned.get(firstParent);
  if (cachedTail !== undefined) return cachedTail;

  const walk: number[] = [ownPid];
  const indexInWalk = new Map<number, number>([[ownPid, 0]]);
  let cur: number | undefined = firstParent;
  let acc = false;
  let tailEnd = walk.length;
  while (cur !== undefined) {
    const known = memo.hasTurned.get(cur);
    if (known !== undefined) {
      acc = known;
      tailEnd = walk.length;
      break;
    }
    const cycleIdx = indexInWalk.get(cur);
    if (cycleIdx !== undefined) {
      let count = 0;
      for (let i = cycleIdx; i < walk.length; i++) if (isTurned(walk[i]!)) count++;
      const cycleAny = count > 0;
      for (let i = cycleIdx; i < walk.length; i++) {
        memo.cycleTurnedCount.set(walk[i]!, count);
        memo.hasTurned.set(walk[i]!, cycleAny);
      }
      acc = cycleAny;
      tailEnd = cycleIdx;
      break;
    }
    indexInWalk.set(cur, walk.length);
    walk.push(cur);
    cur = parentPlacementMemo(store, cur, memo);
  }
  for (let i = tailEnd - 1; i >= 0; i--) {
    const pid = walk[i]!;
    acc = acc || isTurned(pid);
    memo.hasTurned.set(pid, acc);
  }
  const ownCycle = memo.cycleTurnedCount.get(ownPid);
  if (ownCycle !== undefined) return ownCycle > (isTurned(ownPid) ? 1 : 0);
  return memo.hasTurned.get(firstParent) ?? false;
}

/**
 * Total turned-ancestor yaw (radians, model `+Z` CCW) AND separate memoized
 * presence of any turned ancestor for `sourceId` in a portable STEP source.
 * Iterative and O(N) memoized across an export pass via `memo` even when
 * ancestor turns cancel to 0° or only one root is turned.
 */
export function ancestorCarrierStateInSource(
  store: IfcDataStore,
  sourceId: number,
  turnedYawsByPlacement: ReadonlyMap<number, number>,
  omittedTurnedPlacements?: ReadonlySet<number>,
  memo: SourceAncestorYawMemo = createSourceAncestorYawMemo(),
): SourceAncestorState {
  const ownPid = asRef(attributesOf(store, sourceId)?.[5]);
  if (ownPid === undefined) return { yaw: 0, hasTurnedAncestor: false };
  if (isPlacementCyclic(store, ownPid, memo)) {
    return { yaw: null, hasTurnedAncestor: cyclicHasTurnedAncestor(store, ownPid, turnedYawsByPlacement, memo) };
  }

  const omittedSize = omittedTurnedPlacements?.size ?? 0;
  if (omittedSize !== memo.omittedSize) {
    memo.resolved.clear();
    memo.omittedSize = omittedSize;
  }

  const firstParent = parentPlacementMemo(store, ownPid, memo);
  if (firstParent === undefined) return { yaw: 0, hasTurnedAncestor: false };
  if (memo.resolved.has(firstParent) && memo.hasTurned.has(firstParent)) {
    return { yaw: memo.resolved.get(firstParent)!, hasTurnedAncestor: memo.hasTurned.get(firstParent)! };
  }

  // Walk upward iteratively until hitting root or an already-resolved placement.
  const chain: number[] = [];
  let cur: number | undefined = firstParent;
  let acc: number | null = 0;
  let hasTurned = false;
  while (cur !== undefined) {
    if (memo.resolved.has(cur) && memo.hasTurned.has(cur)) {
      acc = memo.resolved.get(cur)!;
      hasTurned = memo.hasTurned.get(cur)!;
      break;
    }
    chain.push(cur);
    cur = parentPlacementMemo(store, cur, memo);
  }
  // Fold top-down so every ancestor along `chain` is memoized once.
  for (let i = chain.length - 1; i >= 0; i--) {
    const pid = chain[i]!;
    const dyaw = turnedYawsByPlacement.get(pid);
    const turnedHere = dyaw !== undefined && Math.abs(dyaw) > FRAME_YAW_EPS;
    hasTurned = hasTurned || turnedHere;
    memo.hasTurned.set(pid, hasTurned);
    if (acc === null || omittedTurnedPlacements?.has(pid)) {
      acc = null;
    } else if (turnedHere) {
      let tilted = memo.tilted.get(pid);
      if (tilted === undefined) {
        tilted = isPlacementAxisTilted(store, pid);
        memo.tilted.set(pid, tilted);
      }
      acc = tilted ? null : acc + dyaw;
    }
    memo.resolved.set(pid, acc);
  }
  return { yaw: acc, hasTurnedAncestor: hasTurned };
}

/**
 * Total turned-ancestor yaw (radians, model `+Z` CCW) for `sourceId` in a
 * portable STEP source, or `null` if any turned ancestor is tilted, cyclic, or
 * omitted during export. Iterative and memoized across a pass via `memo`.
 */
export function ancestorCarrierYawInSource(
  store: IfcDataStore,
  sourceId: number,
  turnedYawsByPlacement: ReadonlyMap<number, number>,
  omittedTurnedPlacements?: ReadonlySet<number>,
  memo: SourceAncestorYawMemo = createSourceAncestorYawMemo(),
): number | null {
  return ancestorCarrierStateInSource(store, sourceId, turnedYawsByPlacement, omittedTurnedPlacements, memo).yaw;
}

/**
 * Order `sourceIds` strictly parents-before-children along `IfcLocalPlacement.PlacementRelTo`.
 * Iterative and memoized: zero recursion and every placement node is read at most once.
 */
export function topologicalPlacementOrder(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  sourceIds: Iterable<number>,
): number[] {
  const ids = [...sourceIds];
  if (ids.length <= 1 || !store.entityIndex?.byId) return ids;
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
  const resolved = new Set<number>();
  const inStack = new Set<number>();
  const emitted = new Set<number>();
  const ordered: number[] = [];
  for (const id of ids) {
    if (emitted.has(id)) continue;
    const pid = placementOf.get(id);
    if (pid === undefined) {
      emitted.add(id);
      ordered.push(id);
      continue;
    }
    const chain: number[] = [];
    let cur: number | undefined = pid;
    while (cur !== undefined && !resolved.has(cur) && !inStack.has(cur)) {
      inStack.add(cur);
      chain.push(cur);
      const ent = entityOf(store, cur, view);
      cur = ent && ent.type.toUpperCase() === 'IFCLOCALPLACEMENT' ? asRef(ent.attributes[0]) : undefined;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const p = chain[i]!;
      inStack.delete(p);
      resolved.add(p);
      const owners = ownerByPlacement.get(p);
      if (owners) {
        for (const o of owners) {
          if (!emitted.has(o)) { emitted.add(o); ordered.push(o); }
        }
      }
    }
  }
  return ordered;
}

/** Order live placement events from one CRDT transaction parents-before-children per STEP model. */
export function orderPlacementEvents<T extends { modelId: string; store: IfcDataStore; entityId: number }>(
  events: readonly T[],
): T[] {
  if (events.length <= 1) return [...events];
  const byModel = new Map<string, { store: IfcDataStore; byId: Map<number, T> }>();
  for (const ev of events) {
    let group = byModel.get(ev.modelId);
    if (!group) { group = { store: ev.store, byId: new Map() }; byModel.set(ev.modelId, group); }
    group.byId.set(ev.entityId, ev);
  }
  const out: T[] = [];
  for (const { store, byId } of byModel.values()) {
    const ordered = hasOwnStepFile(store) ? topologicalPlacementOrder(store, null, byId.keys()) : [...byId.keys()];
    for (const id of ordered) out.push(byId.get(id)!);
  }
  return out;
}
