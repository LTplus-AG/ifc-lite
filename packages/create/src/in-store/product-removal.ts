/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #12372: deleting a product alone leaves the records only it used, each invalid on export: its
 * IfcProductDefinitionShape (ShapeOfProduct is SET [1:?]), its IfcLocalPlacement (PlacesObject, IFC2X3), the
 * openings, projections and surface features that belong to it (each needs exactly one host, #14626), and a material
 * usage whose only association was this product. They are removed with it in one atomic edit, so undo restores every one
 * of them and redo removes them again. */
import { effectiveReferencers, HOST_FEATURE_RELATIONS } from '@ifc-lite/export/step-records';
import { recordCompoundMutation, StoreEditor } from '@ifc-lite/mutations';
import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { AnchorEntityReader } from './resolve-anchor.js';
import { axis3d, composeFrame, refId } from './host-geometry-frame.js';
import { retireProductPlacement, retireProductShape } from './product-shape-retire.js';

const PLACEMENT_SLOT = 5;
const REPRESENTATION_SLOT = 6;
const FILL_OPENING_SLOT = 4;
const FILL_ELEMENT_SLOT = 5;
const MATERIAL_RELATED_SLOT = 4;
const MATERIAL_RELATING_SLOT = 5;
const MATERIAL_USAGES = new Set(['IFCMATERIALLAYERSETUSAGE', 'IFCMATERIALPROFILESETUSAGE']);

/** Placements named by a feature's placement as PlacementRelTo, with the frame they get once the feature's is gone.
 * When nothing but those features is relative to the deleted host's placement either, they skip it too, so it can retire.
 * `hostStays`: only the features go. */
function reparentPlan(reader: AnchorEntityReader, featurePlacements: readonly number[], hostPlacement: number | null, hostStays: boolean) {
  const plan: { placementId: number; parent: number | null; frame: NonNullable<ReturnType<typeof axis3d>> }[] = [];
  // A feature may share its host's placement, which stays while another product is relative to it.
  const targets = new Set(featurePlacements.filter(id => id !== hostPlacement));
  if (targets.size === 0) return plan;
  const placements = [...reader.ids('IFCLOCALPLACEMENT')].map(id => ({ id, entity: reader.entity(id) }));
  const relTo = (entity: { attributes: unknown[] } | null | undefined) => refId(entity?.attributes[0]);
  const hostHeld = hostStays || hostPlacement !== null && placements.some(p => relTo(p.entity) === hostPlacement && !targets.has(p.id));
  const host = hostPlacement === null ? null : reader.entity(hostPlacement);
  for (const { id, entity } of placements) {
    const featureId = relTo(entity);
    if (featureId === null || !targets.has(featureId) || targets.has(id)) continue;
    const feature = reader.entity(featureId);
    const outer = axis3d(reader, feature?.attributes[1]);
    const inner = axis3d(reader, entity?.attributes[1]);
    // An unreadable frame leaves the placement as it is: the feature's placement then stays.
    if (!outer || !inner) continue;
    let frame = composeFrame(outer, inner), parent = relTo(feature);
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

/** Which relationship between features and their host `entity` is, when it is one and the file's schema declares it. */
const featureTie = (reader: AnchorEntityReader, entity: { readonly type: string }) =>
  HOST_FEATURE_RELATIONS.find(({ type }) => type === entity.type.toUpperCase() && reader.declares(type));

/** The features (openings, projections, surface features) that lose their host with `removedId`, innermost first, and the
 * relationships that tie them to it. `removedId` is the host, or one of these relationships itself (#14854). A feature
 * another host still has through the same kind of relationship stays, as in the Rust delete (`plan/delete/unhost.rs`). So
 * does the feature of a relationship the file's schema does not declare (`IfcRelAdheresToElement` before IFC4X3), where
 * nothing says that it needs a host, and whatever a malformed relationship names that is no feature, such as a wall. */
function hostedFeatures(reader: AnchorEntityReader, removedId: number): { features: number[]; relationships: number[] } {
  const ties = HOST_FEATURE_RELATIONS.filter(({ type }) => reader.declares(type)).flatMap(({ type, hostAttr, featureAttr }) => [...reader.ids(type)].flatMap(id => {
    const entity = reader.entity(id);
    if (!entity) return [];
    const slot = (name: string) => entity.attributes[entity.names.indexOf(name)];
    return [{ id, type, host: refId(slot(hostAttr)), features: new Set(refs(slot(featureAttr))) }];
  }));
  const isFeature = (id: number) => getInheritanceChainAcrossSchemas(reader.entity(id)?.type ?? '').includes('IfcFeatureElement');
  const relationships: number[] = [];
  const gone = new Set([removedId]);
  // A Set visits what is added to it on the way, so a feature that hosts another one takes that along.
  for (const host of gone) for (const tie of ties) {
    if (tie.host !== host && tie.id !== host) continue;
    if (tie.id !== removedId) relationships.push(tie.id);
    for (const feature of tie.features) {
      if (isFeature(feature) && !ties.some(other => other.type === tie.type && other.features.has(feature) && other.id !== removedId && !gone.has(other.host ?? -1))) gone.add(feature);
    }
  }
  gone.delete(removedId);
  return { features: [...gone].reverse(), relationships };
}

/** Removes `productId`, and what only it used; returns every removed id (empty when `productId` was not live).
 * A relationship that ties an opening, a projection or surface features to their host takes those that no other host has
 * (#14854). Any other non-product record is removed alone. */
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
  const isProduct = entity.names.includes('ObjectPlacement');
  const tie = isProduct ? undefined : featureTie(reader, entity);
  if (!isProduct && !tie) return draft.removeEntity(productId) ? [productId] : [];

  const { features, relationships } = hostedFeatures(reader, productId);
  const featureSet = new Set(features);
  // A fill relationship goes with the opening it fills, and with the door or window it names as the filling.
  const fills = [...reader.ids('IFCRELFILLSELEMENT')].filter(id => {
    const attributes = reader.entity(id)?.attributes;
    return featureSet.has(refId(attributes?.[FILL_OPENING_SLOT]) ?? -1) || refId(attributes?.[FILL_ELEMENT_SLOT]) === productId;
  });
  // A feature goes before its host so the host's placement, which the feature's is relative to, is free to retire.
  const doomed = [...features, productId];
  const owned = (isProduct ? doomed : features).map(id => {
    const record = reader.entity(id);
    return { id, placement: refId(record?.attributes[PLACEMENT_SLOT]), shape: refId(record?.attributes[REPRESENTATION_SLOT]) };
  });
  const hostId = tie ? refId(entity.attributes[entity.names.indexOf(tie.hostAttr)]) : productId;
  const hostPlacement = hostId === null ? null : refId(reader.entity(hostId)?.attributes[PLACEMENT_SLOT]);
  const reparent = reparentPlan(reader, owned.slice(0, features.length).flatMap(o => o.placement === null ? [] : [o.placement]), hostPlacement, !isProduct);
  const gone = new Set(doomed);
  const materialRels = [...reader.ids('IFCRELASSOCIATESMATERIAL')].map(id => ({ id, entity: reader.entity(id) }))
    .filter(rel => rel.entity && refs(rel.entity.attributes[MATERIAL_RELATED_SLOT]).some(id => gone.has(id)));

  if (!draft.removeEntity(productId)) return [];
  const removed = [productId];
  const drop = (id: number) => { if (draft.removeEntity(id)) removed.push(id); };
  for (const id of [...fills, ...relationships, ...features]) drop(id);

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
