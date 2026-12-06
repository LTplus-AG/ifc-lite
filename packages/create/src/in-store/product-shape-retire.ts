/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** ShapeOfProduct is mandatory and a shape representation has exactly one owner (IfcShapeModel WR11),
 * so a product shape nothing points at any more is removed with the representation records only it reached. */
import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import { effectiveReferencers } from '@ifc-lite/export';
import { AnchorEntityReader } from './resolve-anchor.js';
import { refId } from './host-geometry-frame.js';

const OWNED_SLOTS: Readonly<Record<string, readonly number[]>> = {
  IFCPRODUCTDEFINITIONSHAPE: [2],
  IFCSHAPEREPRESENTATION: [3],
  IFCMAPPEDITEM: [0, 1],
  IFCREPRESENTATIONMAP: [0, 1],
};

/** A placement owns its relative axis placement and that axis placement's points and directions.
 * Slot 0 of IfcLocalPlacement (PlacementRelTo) is the parent, which other products share, so it is never walked. */
const PLACEMENT_OWNED_SLOTS: Readonly<Record<string, readonly number[]>> = {
  IFCLOCALPLACEMENT: [1],
  IFCAXIS2PLACEMENT3D: [0, 1, 2],
  IFCAXIS2PLACEMENT2D: [0, 1],
};

const RETIRE_WORK_LIMIT = 100_000;

function slotRefs(value: unknown): number[] {
  return (Array.isArray(value) ? value : [value]).map(refId).filter((id): id is number => id !== null);
}

/** Removes `shapeId` and what only it reached, inside the edit that re-pointed or removed the product; returns the removed ids. */
export function retireProductShape(store: IfcDataStore, editor: StoreEditor, shapeId: number): number[] {
  return retireOwnedRecords(store, editor, shapeId, OWNED_SLOTS);
}

/** Removes a product's IfcLocalPlacement and its own axis placement when no other record names the placement (a child
 * placement's PlacementRelTo does); the parent placement it was relative to stays. Returns the removed ids. */
export function retireProductPlacement(store: IfcDataStore, editor: StoreEditor, placementId: number): number[] {
  return retireOwnedRecords(store, editor, placementId, PLACEMENT_OWNED_SLOTS);
}

/** Removes `rootId` when nothing live names it, then each record only it owned (per `owned`) that nothing else names. */
function retireOwnedRecords(
  store: IfcDataStore, editor: StoreEditor, rootId: number, owned: Readonly<Record<string, readonly number[]>>,
): number[] {
  const view = editor.getMutationView();
  const reader = new AnchorEntityReader(store, view);
  const removed: number[] = [];
  const pending = [rootId];
  let work = 0;
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (++work > RETIRE_WORK_LIMIT) throw new Error(`Retiring #${rootId} exceeds its work budget`);
    const entity = reader.entity(id);
    if (!entity || entity.names.includes('GlobalId')) continue;
    if (effectiveReferencers(store, view)(id).length > 0) continue;
    if (!editor.removeEntity(id)) continue;
    removed.push(id);
    for (const slot of owned[entity.type.toUpperCase()] ?? []) pending.push(...slotRefs(entity.attributes[slot]));
  }
  return removed;
}
