/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A move or turn by someone else in a shared room, written into the edits of
 * the model it was shared from, or into the source file the room carries, so
 * that the saved file has it (#14949).
 *
 * Only the difference to what the edits already hold is added: changes of the
 * person who shared the model that the room never saw stay as they are.
 */

import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import type { LocalPlacement } from '@ifc-lite/collab';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store/index.js';
import { getOrCreateStoreEditor, writeView } from '@/store/slices/mutationSlice.editor.js';
import { opfsPlacementRefusal } from '@/lib/model-placement/opfs-edit-admission.js';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes.js';
import { pointToNative } from '@/lib/length-unit-scale.js';
import { asDirectionRatios, asExpressIdRef, readPlacementAttributes, resolvePlacementChain } from '@/lib/placement-core.js';
import { resolveRotationState, rotateProductYaw } from '@/lib/placement-rotate.js';
import { createOwnedDescendantsLookup, ensureOwnedPlacement, isKnownNonProductType, isObjectPlacementType } from '../../../../../packages/create/src/in-store/edit/placement-ownership.js';
import '@/lib/placement-edit.boot';
import { placementChange, yawOf } from './placement-sweep.js';
import type { RoomSymbolicSource } from './room-symbolic-source.js';
import { noteOrigin } from './sent-edits.js';

type Vec3 = [number, number, number];

const placedAt = new WeakMap<IfcDataStore, Map<number, number>>();

/** How many elements of the file use this very placement as their own. */
function elementsAt(store: IfcDataStore, placementId: number): number {
  let counts = placedAt.get(store);
  if (!counts) {
    counts = new Map();
    const extractor = new EntityExtractor(store.source);
    // @raw-entity-enumeration-ok which records the file itself shares; an edit gives an element its own
    for (const id of store.entities.expressId) {
      // @raw-entity-enumeration-ok the same count, of the records in the file
      const ref = store.entityIndex.byId.get(id), at = ref ? asExpressIdRef(extractor.extractEntity(ref)?.attributes?.[5]) : null;
      if (at !== null) counts.set(at, (counts.get(at) ?? 0) + 1);
    }
    placedAt.set(store, counts);
  }
  return counts.get(placementId) ?? 0;
}

/** Whether edits of this model end up in an IFC file of its own. A model rebuilt from a room, or an IFCX file, has none. */
export function hasOwnFile(store: IfcDataStore): boolean {
  return store.sourceKind !== 'tabular' && store.source.length > 0;
}

/** How the element's own axes lie in its model (Y-up), as columns. They are its parent placement's. */
function ownAxes(store: IfcDataStore, view: MutablePropertyView, entityId: number): Vec3[] {
  const state = { models: new Map([['', { ifcDataStore: store }]]) as never, mutationViews: new Map([['', view]]) };
  return ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => moveInModelAxes(state, '', entityId, axis));
}

/** As `placementIntoFile`, for any store and the edits on it. */
function writePlacement(
  store: IfcDataStore, view: MutablePropertyView, editor: StoreEditor, entityId: number, move: Readonly<Vec3>, yaw: number,
  allowSharedLocalPlacement = false,
  stayedFollowers?: Set<number>,
): number[] | null {
  const chain = resolvePlacementChain(store, view, editor, entityId);
  if (!chain || editor.getEntityType(chain.axisPlacementId)?.toUpperCase() !== 'IFCAXIS2PLACEMENT3D') return null;
  if (!allowSharedLocalPlacement && !view.getNewEntity(chain.localPlacementId) && elementsAt(store, chain.localPlacementId) > 1) return null;
  const axes = ownAxes(store, view, entityId), up = axes[2][1];
  // The file turns an element about its parent's vertical axis, the room about the model's.
  if (yaw !== 0 && Math.abs(Math.abs(up) - 1) > 1e-9) return null;
  // The axes are orthonormal: projecting on them turns the move back.
  const along = axes.map(([x, y, z]) => x * move[0] + y * move[1] + z * move[2]) as Vec3;
  const native = pointToNative(store, along), next = chain.coordinates.map((value, i) => value + native[i]) as Vec3;
  if (!next.every(Number.isFinite)) return null;
  const hasMove = move.some((value) => value !== 0);
  try {
    const committed = editor.runAtomic((draft) => {
      const edits = draft.getMutationView(), written: number[] = [];
      if (allowSharedLocalPlacement) {
        const owned = ensureOwnedPlacement(store, edits, draft, entityId, chain, {
          point: hasMove,
          refDirection: yaw !== 0,
          targetCoordinates: hasMove ? next : undefined,
        });
        if (!owned.ok) throw new Error(owned.reason);
        if (hasMove) draft.setPositionalAttribute(owned.chain.cartesianPointId, 0, owned.targetCoordinates ?? next);
        if (yaw !== 0) turn(store, draft, entityId, owned.yawSign * yaw * Math.sign(up), (id) => id);
        written.push(owned.chain.localPlacementId, owned.chain.axisPlacementId, owned.chain.cartesianPointId);
        return { written, leftBehindIds: owned.leftBehindIds };
      }
      const own = (id: number, type: string, holder: number, slot: number): number => {
        written.push(id);
        if (edits.getNewEntity(id)) return id;
        const attributes = readPlacementAttributes(store, edits, draft, id)!;
        const fresh = draft.addEntity(type, attributes.map((value) => {
          const ref = asExpressIdRef(value);
          return ref === null ? value as never : `#${ref}`;
        })).expressId;
        draft.setPositionalAttribute(holder, slot, `#${fresh}`);
        return fresh;
      };
      const at = own(chain.axisPlacementId, 'IfcAxis2Placement3D', chain.localPlacementId, 1);
      if (hasMove) draft.setPositionalAttribute(own(chain.cartesianPointId, 'IfcCartesianPoint', at, 0), 0, next);
      if (yaw !== 0) turn(store, draft, entityId, yaw * Math.sign(up), (id) => own(id, 'IfcDirection', at, 2));
      return { written, leftBehindIds: [] as readonly number[] };
    });
    for (const id of committed.leftBehindIds) stayedFollowers?.add(id);
    return committed.written;
  } catch (error) {
    console.warn(`[collab] a move of #${entityId} is not in the file:`, error);
    return null;
  }
}

/**
 * Add `move` (metres, the model's axes, Y-up) and `yaw` to the element's own
 * placement. Answers the records it wrote or replaced, whose earlier edits
 * must not be undone any more, or null when nothing was written: no simple placement, or one it shares.
 *
 * The element gets its own point, axes and direction first. Files share those
 * records freely, and writing into one would move or turn the others too.
 */
export function placementIntoFile(
  get: () => ViewerState, modelId: string, entityId: number, move: Readonly<Vec3>, yaw: number,
): number[] | null {
  const store = get().models.get(modelId)?.ifcDataStore, view = writeView(get, modelId);
  const editor = view && getOrCreateStoreEditor(get, () => {}, modelId);
  if (!store || !view || !editor || opfsPlacementRefusal(get().models, modelId, entityId)) return null;
  const before = view.getMutationCount();
  try { return writePlacement(store, view, editor, entityId, move, yaw); }
  finally { noteOrigin(view, view.getMutations(before).map(({ id }) => id), 'theirs'); }
}

/**
 * Source entity IDs whose initial `PlacementRelTo` ancestor chain passes through
 * an `IfcLocalPlacement` turned in the room. Precomputed BEFORE any write mutates
 * the placement graph so re-hanging a child LP onto a cloned LP cannot bypass
 * the turned-ancestor omission check (#14949, #15403).
 */
export function turnedAncestorAffectedEntities(
  portable: Pick<RoomSymbolicSource, 'dataStore' | 'ownerIds' | 'placements' | 'baselines'>,
  view: MutablePropertyView,
  editor: StoreEditor,
): Set<number> {
  const turnedLps = new Set<number>();
  for (const [sourceId] of portable.ownerIds) {
    const placement = portable.placements.get(sourceId);
    if (!placement) continue;
    const change = placementChange(portable.baselines.get(sourceId) ?? null, placement);
    if (!change || change.yaw === 0) continue;
    const localId = asExpressIdRef(readPlacementAttributes(portable.dataStore, view, editor, sourceId)?.[5]);
    if (localId !== null && isObjectPlacementType(editor.getEntityType(localId) ?? '')) turnedLps.add(localId);
  }
  const affected = new Set<number>();
  if (turnedLps.size === 0) return affected;
  for (const [sourceId] of portable.ownerIds) {
    if (!portable.placements.has(sourceId)) continue;
    if (hasAncestorPlacement(portable.dataStore, view, editor, sourceId, turnedLps)) affected.add(sourceId);
  }
  return affected;
}

/** Whether any ancestor `IfcLocalPlacement` of `entityId` is in `targets`. */
function hasAncestorPlacement(
  store: IfcDataStore, view: MutablePropertyView, editor: StoreEditor, entityId: number, targets: ReadonlySet<number>,
): boolean {
  if (targets.size === 0) return false;
  let cur = asExpressIdRef(readPlacementAttributes(store, view, editor, entityId)?.[5]);
  const seen = new Set<number>();
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const parent = asExpressIdRef(readPlacementAttributes(store, view, editor, cur)?.[0]);
    if (parent !== null && targets.has(parent)) return true;
    cur = parent;
  }
  return false;
}

/**
 * Related entities sharing one `IfcObjectPlacement` whose combined room edits
 * are order-dependent or ambiguous: ownership cycles, an ancestor turn combined
 * with a descendant edit, or competing unrelated ancestors. Pure translations
 * of an acyclic owner/part pair commute in any order because the part's split
 * placement hangs below its owner's placement (#15403).
 */
export function conflictingSharedCoOwners(
  portable: Pick<RoomSymbolicSource, 'dataStore' | 'ownerIds' | 'placements' | 'baselines'>,
  view: MutablePropertyView,
  editor: StoreEditor,
): Set<number> {
  const changedByLp = new Map<number, number[]>();
  const yawById = new Map<number, number>();
  for (const [sourceId] of portable.ownerIds) {
    const placement = portable.placements.get(sourceId);
    if (!placement) continue;
    const change = placementChange(portable.baselines.get(sourceId) ?? null, placement);
    if (!change) continue;
    const localId = asExpressIdRef(readPlacementAttributes(portable.dataStore, view, editor, sourceId)?.[5]);
    if (localId === null || !isObjectPlacementType(editor.getEntityType(localId) ?? '')) continue;
    yawById.set(sourceId, change.yaw);
    const list = changedByLp.get(localId);
    if (list) list.push(sourceId);
    else changedByLp.set(localId, [sourceId]);
  }
  const out = new Set<number>();
  let lookup: ReturnType<typeof createOwnedDescendantsLookup> | null = null;
  for (const [localId, changedGroup] of changedByLp) {
    if (changedGroup.length < 2) continue;
    if (!lookup) lookup = createOwnedDescendantsLookup(portable.dataStore, view, editor);
    const { liveRefs, ownedDescendants, typeOf } = lookup;
    const changedSet = new Set(changedGroup);
    // Include stationary direct users of `localId` too so a stationary competing parent makes the split order-independent.
    const allDirect = new Set<number>(changedGroup);
    for (const refId of liveRefs(localId)) {
      if (allDirect.has(refId) || view.isDeleted?.(refId)) continue;
      const t = typeOf(refId);
      if (isObjectPlacementType(t) || isKnownNonProductType(t)) continue;
      if (asExpressIdRef(readPlacementAttributes(portable.dataStore, view, editor, refId)?.[5]) === localId) {
        allDirect.add(refId);
      }
    }
    // Invert ownership once per LP: for N unrelated sharers with no owned descendants, `parentsOf` stays empty (O(N)).
    const parentsOf = new Map<number, number[]>();
    for (const anc of allDirect) {
      const desc = ownedDescendants(anc);
      if (desc.size === 0) continue;
      for (const d of desc) {
        if (d === anc || !allDirect.has(d)) continue;
        let list = parentsOf.get(d);
        if (!list) { list = []; parentsOf.set(d, list); }
        list.push(anc);
      }
    }
    for (const [d, ancs] of parentsOf) {
      const dChanged = changedSet.has(d);
      if (dChanged) {
        const descD = ownedDescendants(d);
        for (const anc of ancs) {
          if (!changedSet.has(anc)) continue;
          if (descD.has(anc) || (yawById.get(anc) ?? 0) !== 0) {
            out.add(d);
            out.add(anc);
          }
        }
      }
      if (ancs.length >= 2) {
        let competing = false;
        for (let i = 0; i < ancs.length && !competing; i++) {
          const a = ancs[i]!;
          const descA = ownedDescendants(a);
          for (let j = i + 1; j < ancs.length; j++) {
            const b = ancs[j]!;
            if (!descA.has(b) && !ownedDescendants(b).has(a)) { competing = true; break; }
          }
        }
        if (competing) {
          if (dChanged) out.add(d);
          for (const anc of ancs) if (changedSet.has(anc)) out.add(anc);
        }
      }
    }
  }
  return out;
}

/**
 * Bring an element of the source file a room carries to where the room has it.
 * False when that is not certain, and nothing was written: the element then
 * stands where it was when the model was shared.
 */
export function placementIntoSource(
  { dataStore: store, movesAlongModel }: Pick<RoomSymbolicSource, 'dataStore' | 'movesAlongModel'>, view: MutablePropertyView, editor: StoreEditor,
  entityId: number, placement: LocalPlacement, start: LocalPlacement | undefined,
  /** The room says which point its turns go about. */ hasPoint: boolean,
  /** Entities whose initial ancestor placement was turned in this room (precomputed before writes). */ turnedAncestorAffected?: ReadonlySet<number>,
  /** Related sharers of the same `IfcObjectPlacement` both changed in this room. */ sharedCoOwnerConflicts?: ReadonlySet<number>,
  /** Collector for unowned relative followers left behind on a split shared placement. */ stayedFollowers?: Set<number>,
): boolean {
  const change = placementChange(start ?? null, placement);
  // A shared file starts at zero. An older version took the first move of a part without a mesh for the start.
  const clear = !start || (start.location.every((value) => value === 0) && yawOf(start) === 0);
  if (!change || !clear) return clear;
  if (sharedCoOwnerConflicts?.has(entityId) || turnedAncestorAffected?.has(entityId)) return false;
  // Shown turned about its middle then, by everyone. Without a shape in the room nothing is shown.
  if (change.yaw !== 0 && start && !hasPoint) return false;
  // Shared by an older version, its owner's moves are along the element's own axes and those of the others along the model's.
  if (change.move.some((value) => value !== 0) && !movesAlongModel && ownAxes(store, view, entityId).some((axis, i) => Math.hypot(...axis.map((value, j) => value - UPRIGHT[i][j])) > 1e-9)) return false;
  return writePlacement(store, view, editor, entityId, change.move, change.yaw, true, stayedFollowers) !== null;
}
/** The axes of an IFC file, Z-up, in the model's. */
const UPRIGHT = [[1, 0, 0], [0, 0, -1], [0, 1, 0]] as const;

/** A line for the export's result, or none. */
export function omittedPlacementsWarning(omitted: readonly string[] | undefined): string[] {
  if (!omitted?.length) return [];
  const named = omitted.slice(0, 5).join(', ') + (omitted.length > 5 ? ', …' : '');
  return [`${omitted.length} element(s) moved or turned in the shared room are at their old place in this file, where they were when the model was shared, because the new one is not certain: ${named}`];
}

/** A line for unowned relative followers that did not follow a moved sharer on a split shared placement, or none (#15403). */
export function stayedFollowersWarning(stayed: readonly string[] | undefined): string[] {
  if (!stayed?.length) return [];
  const named = stayed.slice(0, 5).join(', ') + (stayed.length > 5 ? ', …' : '');
  return [`${stayed.length} element(s) placed relative to a shared placement did not follow the moved element because they do not belong to it: ${named}`];
}

/** Throws when the turn cannot be written, which takes the move back too. */
function turn(store: IfcDataStore, draft: StoreEditor, entityId: number, yaw: number, own: (directionId: number) => number): void {
  const view = draft.getMutationView(), state = resolveRotationState(store, view, draft, entityId);
  const [x, y] = asDirectionRatios(state?.axisDirectionId ? readPlacementAttributes(store, view, draft, state.axisDirectionId)?.[0] : null) ?? [0, 0];
  // Only the reference direction is turned, so an element that leans would lean the same way afterwards.
  if (Math.hypot(x, y) > 1e-9) throw new Error('the element\'s axis is tilted');
  if (state?.refDirectionId) own(state.refDirectionId);
  const result = rotateProductYaw(store, view, draft, entityId, yaw);
  if (!result.ok) throw new Error(result.reason);
}
