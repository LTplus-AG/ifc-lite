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
import type { LocalPlacement, PlacementMoveFrame } from '@ifc-lite/collab';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store/index.js';
import { getOrCreateStoreEditor, writeView } from '@/store/slices/mutationSlice.editor.js';
import { opfsPlacementRefusal } from '@/lib/model-placement/opfs-edit-admission.js';
import { moveInModelAxes } from '@/lib/model-placement/parent-axes.js';
import { pointToNative } from '@/lib/length-unit-scale.js';
import { asDirectionRatios, asExpressIdRef, readPlacementAttributes, resolvePlacementChain } from '@/lib/placement-core.js';
import { resolveRotationState, rotateProductYaw } from '@/lib/placement-rotate.js';
import '@/lib/placement-edit.boot';
import { convertMoveFrameYup } from './placement-move-frame.js';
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
  return store.sourceKind !== 'tabular' && (store.source?.length ?? 0) > 0;
}

/** How the element's own axes lie in its model (Y-up), as columns. They are its parent placement's. */
function ownAxes(store: IfcDataStore, view: MutablePropertyView, entityId: number): Vec3[] {
  const state = { models: new Map([['', { ifcDataStore: store }]]) as never, mutationViews: new Map([['', view]]) };
  return ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => moveInModelAxes(state, '', entityId, axis));
}

/** As `placementIntoFile`, for any store and the edits on it. */
function writePlacement(
  store: IfcDataStore, view: MutablePropertyView, editor: StoreEditor, entityId: number, move: Readonly<Vec3>, yaw: number,
): number[] | null {
  const chain = resolvePlacementChain(store, view, editor, entityId);
  if (!chain || editor.getEntityType(chain.axisPlacementId)?.toUpperCase() !== 'IFCAXIS2PLACEMENT3D') return null;
  if (!view.getNewEntity(chain.localPlacementId) && elementsAt(store, chain.localPlacementId) > 1) return null;
  const axes = ownAxes(store, view, entityId), up = axes[2][1];
  // The file turns an element about its parent's vertical axis, the room about the model's.
  if (yaw !== 0 && Math.abs(Math.abs(up) - 1) > 1e-9) return null;
  // The axes are orthonormal: projecting on them turns the move back.
  const along = axes.map(([x, y, z]) => x * move[0] + y * move[1] + z * move[2]) as Vec3;
  const native = pointToNative(store, along), next = chain.coordinates.map((value, i) => value + native[i]) as Vec3;
  if (!next.every(Number.isFinite)) return null;
  try {
    return editor.runAtomic((draft) => {
      const edits = draft.getMutationView(), written: number[] = [];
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
      if (move.some((value) => value !== 0)) draft.setPositionalAttribute(own(chain.cartesianPointId, 'IfcCartesianPoint', at, 0), 0, next);
      if (yaw !== 0) turn(store, draft, entityId, yaw * Math.sign(up), (id) => own(id, 'IfcDirection', at, 2));
      return written;
    });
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

/** Own `IfcLocalPlacement` expressId -> room yaw delta for every entity in `portable.ownerIds` that the room turned. */
export function turnedAncestorYaws(
  portable: Pick<RoomSymbolicSource, 'dataStore' | 'ownerIds' | 'placements' | 'baselines'>,
  view: MutablePropertyView,
  editor: StoreEditor,
): Map<number, number> {
  const out = new Map<number, number>();
  for (const [sourceId] of portable.ownerIds) {
    const placement = portable.placements.get(sourceId);
    if (!placement) continue;
    const change = placementChange(portable.baselines.get(sourceId) ?? null, placement);
    if (!change || change.yaw === 0) continue;
    const localId = asExpressIdRef(readPlacementAttributes(portable.dataStore, view, editor, sourceId)?.[5]);
    if (localId !== null && editor.getEntityType(localId)?.toUpperCase() === 'IFCLOCALPLACEMENT') out.set(localId, change.yaw);
  }
  return out;
}

/** Own `IfcLocalPlacement` expressId of every entity in `portable.ownerIds` that the room turned. */
export function turnedAncestorPlacements(
  portable: Pick<RoomSymbolicSource, 'dataStore' | 'ownerIds' | 'placements' | 'baselines'>,
  view: MutablePropertyView,
  editor: StoreEditor,
): Set<number> {
  return new Set(turnedAncestorYaws(portable, view, editor).keys());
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
 * Bring an element of the source file a room carries to where the room has it.
 * False when that is not certain, and nothing was written: the element then
 * stands where it was when the model was shared.
 */
export function placementIntoSource(
  { dataStore: store, movesAlongModel }: Pick<RoomSymbolicSource, 'dataStore' | 'movesAlongModel'>, view: MutablePropertyView, editor: StoreEditor,
  entityId: number, placement: LocalPlacement, start: LocalPlacement | undefined,
  /** The room says which point its turns go about. */ hasPoint: boolean,
  /** Ancestor placements turned in this room (or precomputed boolean from memo), whose order relative to a child's edit is unknown without `moveFrame`. */ turnedAncestors?: ReadonlySet<number> | boolean,
  /** Validated carrier move frame for `placement`, when present (#14913). */ moveFrame?: PlacementMoveFrame | null,
  /** Total turned-ancestor yaw (model +Z CCW) for `entityId`, or null when tilted/cyclic (#14913). */ ancestorYaw?: number | null,
  /** Whether a prior `placementMoveFrame` was invalidated (`'unknown'`, `'turned'`, or `'plain'`) by a foreign write (#14913). */ invalidMoveFrame?: 'unknown' | 'turned' | 'plain' | false,
): boolean {
  const change = placementChange(start ?? null, placement);
  // A shared file starts at zero. An older version took the first move of a part without a mesh for the start.
  const clear = !start || (start.location.every((value) => value === 0) && yawOf(start) === 0);
  if (!clear) return false;
  // Sticky unknown sentinel or invalidated sticky-unknown / turned-carrier note: always fail closed with warning.
  if ((moveFrame && moveFrame.framedMove === null) || invalidMoveFrame === 'unknown' || invalidMoveFrame === 'turned') return false;
  const framedYup: Vec3 | null = moveFrame?.framedMove
    ? [moveFrame.framedMove[0], moveFrame.framedMove[2], -moveFrame.framedMove[1]]
    : null;
  let move: Vec3 = framedYup ?? change?.move ?? [0, 0, 0];
  const hasMove = move.some((value) => Math.abs(value) >= 1e-6);
  const yaw = change?.yaw ?? 0;
  const underTurned = typeof turnedAncestors === 'boolean'
    ? turnedAncestors
    : Boolean(turnedAncestors && hasAncestorPlacement(store, view, editor, entityId, turnedAncestors));
  // Even if an old viewer's move landed back on plain zero, an invalidated note under a turned parent is ambiguous.
  if (underTurned && invalidMoveFrame) return false;
  if (!hasMove && yaw === 0) return true;
  if (underTurned) {
    if (ancestorYaw === null) return false;
    if (hasMove) {
      if (!moveFrame || !moveFrame.framedMove || ancestorYaw === undefined) return false;
      move = convertMoveFrameYup(move, moveFrame.carrierYaw, ancestorYaw);
    }
  } else if (hasMove && moveFrame?.framedMove && ancestorYaw !== null && ancestorYaw !== undefined) {
    // Ancestor was turned when the move was recorded and later turned back (e.g. undo): convert into current ancestor yaw.
    move = convertMoveFrameYup(move, moveFrame.carrierYaw, ancestorYaw);
  }
  // Shown turned about its middle then, by everyone. Without a shape in the room nothing is shown.
  if (yaw !== 0 && start && !hasPoint) return false;
  // Shared by an older version, its owner's moves are along the element's own axes and those of the others along the model's.
  if (hasMove && !movesAlongModel && ownAxes(store, view, entityId).some((axis, i) => Math.hypot(...axis.map((value, j) => value - UPRIGHT[i][j])) > 1e-9)) return false;
  return writePlacement(store, view, editor, entityId, move, yaw) !== null;
}
/** The axes of an IFC file, Z-up, in the model's. */
const UPRIGHT = [[1, 0, 0], [0, 0, -1], [0, 1, 0]] as const;

/** A line for the export's result, or none. */
export function omittedPlacementsWarning(omitted: readonly string[] | undefined): string[] {
  if (!omitted?.length) return [];
  const named = omitted.slice(0, 5).join(', ') + (omitted.length > 5 ? ', …' : '');
  return [`${omitted.length} element(s) moved or turned in the shared room are at their old place in this file, where they were when the model was shared, because the new one is not certain: ${named}`];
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
