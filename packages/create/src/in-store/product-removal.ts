/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #12372: deleting a product alone leaves the records only it used, each invalid on export: its
 * IfcProductDefinitionShape (ShapeOfProduct is SET [1:?]), its IfcLocalPlacement (PlacesObject, IFC2X3), an
 * IfcOpeningElement that voided it, and a material usage whose only association was this product. They are removed
 * with it in one atomic edit, so undo restores every one of them and redo removes them again. */
import { effectiveReferencers } from '@ifc-lite/export';
import { recordCompoundMutation, StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { AnchorEntityReader } from './resolve-anchor.js';
import { axis3d, composeFrame, refId } from './host-geometry-frame.js';
import { rehomeSpaceContents } from './edit/space-contents.js';
import { retireProductPlacement, retireProductShape } from './product-shape-retire.js';

const PLACEMENT_SLOT = 5;
const REPRESENTATION_SLOT = 6;
const VOID_RELATING_SLOT = 4;
const VOID_OPENING_SLOT = 5;
const FILL_OPENING_SLOT = 4;
const FILL_ELEMENT_SLOT = 5;
const MATERIAL_RELATED_SLOT = 4;
const MATERIAL_RELATING_SLOT = 5;
/** Deleting a room keeps what is in it: that moves to the storey, or to the space around the room (#14892). */
const SPACES = new Set(['IFCSPACE', 'IFCSPATIALZONE']);
const MATERIAL_USAGES = new Set(['IFCMATERIALLAYERSETUSAGE', 'IFCMATERIALPROFILESETUSAGE']);

/** Placements named by an opening's placement as PlacementRelTo, with the frame they get once the opening's is gone.
 * When nothing but those openings is relative to the deleted host's placement either, they skip it too, so it can retire. */
function reparentPlan(reader: AnchorEntityReader, openingPlacements: readonly number[], hostPlacement: number | null) {
  const plan: { placementId: number; parent: number | null; frame: NonNullable<ReturnType<typeof axis3d>> }[] = [];
  if (openingPlacements.length === 0) return plan;
  const targets = new Set(openingPlacements);
  const placements = [...reader.ids('IFCLOCALPLACEMENT')].map(id => ({ id, entity: reader.entity(id) }));
  const relTo = (entity: { attributes: unknown[] } | null | undefined) => refId(entity?.attributes[0]);
  const hostHeld = hostPlacement !== null && placements.some(p => relTo(p.entity) === hostPlacement && !targets.has(p.id));
  const host = hostPlacement === null ? null : reader.entity(hostPlacement);
  for (const { id, entity } of placements) {
    const openingId = relTo(entity);
    if (openingId === null || !targets.has(openingId)) continue;
    const opening = reader.entity(openingId);
    const outer = axis3d(reader, opening?.attributes[1]);
    const inner = axis3d(reader, entity?.attributes[1]);
    // An unreadable frame leaves the placement as it is: the opening's placement then stays.
    if (!outer || !inner) continue;
    let frame = composeFrame(outer, inner), parent = relTo(opening);
    if (parent !== null && parent === hostPlacement && !hostHeld) {
      const hostFrame = axis3d(reader, host?.attributes[1]);
      if (hostFrame) { frame = composeFrame(hostFrame, frame); parent = relTo(host); }
    }
    plan.push({ placementId: id, parent, frame });
  }
  return plan;
}

function refs(value: unknown): number[] {
  return (Array.isArray(value) ? value : [value]).map(refId).filter((id): id is number => id !== null);
}

/** Removes `productId`, and what only it used; returns every removed id (empty when `productId` was not live).
 * A non-product record is removed alone. */
export function removeProductInStore(store: IfcDataStore, editor: StoreEditor, productId: number): number[] {
  return editor.runAtomic(draft => removeProductFromDraft(store, draft, productId));
}

/** `removeProductInStore` as one recorded compound undo step (`undoRecordedMutationOperations` restores every retired
 * record), for hosts that keep no history of their own. False when `productId` is not live. */
export function removeProductRecorded(store: IfcDataStore, editor: StoreEditor, productId: number): boolean {
  const view = editor.getMutationView();
  if (!new AnchorEntityReader(store, view).entity(productId)) return false;
  return recordCompoundMutation(view, draft => removeProductFromDraft(store, new StoreEditor(store, draft), productId)).length > 0;
}

/** The same removal inside an already-owned atomic transaction. */
function removeProductFromDraft(store: IfcDataStore, draft: StoreEditor, productId: number): number[] {
  const reader = new AnchorEntityReader(store, draft.getMutationView());
  const entity = reader.entity(productId);
  if (!entity) return [];
  if (!entity.names.includes('ObjectPlacement')) return draft.removeEntity(productId) ? [productId] : [];

  const voids = [...reader.ids('IFCRELVOIDSELEMENT')].map(id => ({ id, entity: reader.entity(id) }))
    .filter(rel => rel.entity && refId(rel.entity.attributes[VOID_RELATING_SLOT]) === productId);
  const openings = voids.map(rel => refId(rel.entity!.attributes[VOID_OPENING_SLOT])).filter((id): id is number => id !== null);
  const openingSet = new Set(openings);
  // A fill relationship goes with the opening it fills, and with the door or window it names as the filling.
  const fills = [...reader.ids('IFCRELFILLSELEMENT')].filter(id => {
    const attributes = reader.entity(id)?.attributes;
    return openingSet.has(refId(attributes?.[FILL_OPENING_SLOT]) ?? -1) || refId(attributes?.[FILL_ELEMENT_SLOT]) === productId;
  });
  // An opening goes before its host so the host's placement, which the opening's is relative to, is free to retire.
  const doomed = [...openings, productId];
  const owned = doomed.map(id => {
    const record = reader.entity(id);
    return { id, placement: refId(record?.attributes[PLACEMENT_SLOT]), shape: refId(record?.attributes[REPRESENTATION_SLOT]) };
  });
  const reparent = reparentPlan(reader, owned.slice(0, openings.length).flatMap(o => o.placement === null ? [] : [o.placement]), owned[owned.length - 1]!.placement);
  const gone = new Set(doomed);
  const materialRels = [...reader.ids('IFCRELASSOCIATESMATERIAL')].map(id => ({ id, entity: reader.entity(id) }))
    .filter(rel => rel.entity && refs(rel.entity.attributes[MATERIAL_RELATED_SLOT]).some(id => gone.has(id)));

  if (SPACES.has(entity.type.toUpperCase())) rehomeSpaceContents(store, draft, new Map([[productId, null]]));
  if (!draft.removeEntity(productId)) return [];
  const removed = [productId];
  const drop = (id: number) => { if (draft.removeEntity(id)) removed.push(id); };
  for (const id of [...fills, ...voids.map(rel => rel.id), ...openings]) drop(id);

  // A filling placed in the opening keeps its world frame: it is re-parented to the opening placement's parent through
  // fresh records, since the opening's axis placement and its points may be shared.
  const displacedAxes: number[] = [];
  for (const { placementId, parent, frame } of reparent) {
    const displaced = refId(reader.entity(placementId)?.attributes[1]);
    if (displaced !== null) displacedAxes.push(displaced);
    const point = draft.addEntity('IfcCartesianPoint', [frame.o]).expressId;
    const z = draft.addEntity('IfcDirection', [frame.z]).expressId;
    const x = draft.addEntity('IfcDirection', [frame.x]).expressId;
    const axis = draft.addEntity('IfcAxis2Placement3D', [`#${point}`, `#${z}`, `#${x}`]).expressId;
    draft.setPositionalAttribute(placementId, 0, parent === null ? null : `#${parent}`);
    draft.setPositionalAttribute(placementId, 1, `#${axis}`);
  }
  // The axis a filling placement had loses its owner; it retires with its point and directions unless another record names it.
  for (const axisId of displacedAxes) removed.push(...retireProductPlacement(store, draft, axisId));

  const usages: number[] = [];
  for (const rel of materialRels) {
    const remaining = refs(rel.entity!.attributes[MATERIAL_RELATED_SLOT]).filter(id => !gone.has(id));
    if (remaining.length > 0) { draft.setPositionalAttribute(rel.id, MATERIAL_RELATED_SLOT, remaining.map(id => `#${id}`)); continue; }
    const relating = refId(rel.entity!.attributes[MATERIAL_RELATING_SLOT]);
    if (relating !== null) usages.push(relating);
    drop(rel.id);
  }

  for (const { shape } of owned) if (shape !== null) removed.push(...retireProductShape(store, draft, shape));
  for (const { placement } of owned) if (placement !== null) removed.push(...retireProductPlacement(store, draft, placement));
  const referencers = effectiveReferencers(store, draft.getMutationView());
  for (const id of new Set(usages)) {
    if (!MATERIAL_USAGES.has(reader.entity(id)?.type.toUpperCase() ?? '') || referencers(id).length > 0) continue;
    drop(id);
  }
  return removed;
}
