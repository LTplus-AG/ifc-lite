/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #12372: deleting a product alone leaves the records only it used, each invalid on export: its
 * IfcProductDefinitionShape (ShapeOfProduct is SET [1:?]), its IfcLocalPlacement (PlacesObject, IFC2X3), the
 * openings, projections and surface features that belong to it (each needs exactly one host, #14626), and a material
 * usage whose only association was this product. They are removed with it in one atomic edit, so undo restores every one
 * of them and redo removes them again. */
import { effectiveReferencers } from '@ifc-lite/export/step-records';
import { recordCompoundMutation, StoreEditor, storeHasSourceEntity, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { AnchorEntityReader } from './resolve-anchor.js';
import { featureTie, hostedFeaturesForMany, refs } from './hosted-features.js';
import { axis3d, composeFrame, refId } from './host-geometry-frame.js';
import { rehomeSpaceContents } from './edit/space-contents.js';
import { retireProductPlacementsBatch, retireProductShapesBatch } from './product-shape-retire.js';
import { planRemoveWithParts } from './product-parts-plan.js';

const PLACEMENT_SLOT = 5;
const REPRESENTATION_SLOT = 6;
const FILL_OPENING_SLOT = 4;
const FILL_ELEMENT_SLOT = 5;
const MATERIAL_RELATED_SLOT = 4;
const MATERIAL_RELATING_SLOT = 5;
const DECOMP_RELATING_SLOT = 4;
const DECOMP_RELATED_SLOT = 5;
/** Deleting a room keeps what is in it: that moves to the storey, or to the space around the room (#14892). */
const SPACES = new Set(['IFCSPACE', 'IFCSPATIALZONE']);
const MATERIAL_USAGES = new Set(['IFCMATERIALLAYERSETUSAGE', 'IFCMATERIALPROFILESETUSAGE']);

/** Placements named by a feature's placement as PlacementRelTo, with the frame they get once the feature's is gone.
 * When nothing but those features is relative to the deleted host's placement either, they skip it too, so it can retire. */
function reparentPlan(
  reader: AnchorEntityReader,
  featurePlacements: readonly number[],
  doomedHostPlacements: ReadonlySet<number>,
  stayingHostPlacements: ReadonlySet<number>,
) {
  const plan: { placementId: number; parent: number | null; frame: NonNullable<ReturnType<typeof axis3d>> }[] = [];
  // A feature may share its host's placement, which stays while another product is relative to it.
  const targets = new Set(
    featurePlacements.filter((id) => !doomedHostPlacements.has(id) && !stayingHostPlacements.has(id)),
  );
  if (targets.size === 0) return plan;
  const placements = [...reader.ids('IFCLOCALPLACEMENT')].map((id) => ({ id, entity: reader.entity(id) }));
  const relTo = (entity: { attributes: unknown[] } | null | undefined) => refId(entity?.attributes[0]);
  const heldHosts = new Set<number>(stayingHostPlacements);
  for (const { id, entity } of placements) {
    const parent = relTo(entity);
    if (parent !== null && doomedHostPlacements.has(parent) && !targets.has(id) && !doomedHostPlacements.has(id)) {
      heldHosts.add(parent);
    }
  }
  for (const { id, entity } of placements) {
    const featureId = relTo(entity);
    if (featureId === null || !targets.has(featureId) || targets.has(id) || doomedHostPlacements.has(id)) continue;
    const feature = reader.entity(featureId);
    const outer = axis3d(reader, feature?.attributes[1]);
    const inner = axis3d(reader, entity?.attributes[1]);
    // An unreadable frame leaves the placement as it is: the feature's placement then stays.
    if (!outer || !inner) continue;
    let frame = composeFrame(outer, inner), parent = relTo(feature);
    const seenParents = new Set<number>([id, featureId]);
    while (parent !== null && !seenParents.has(parent) && doomedHostPlacements.has(parent) && !heldHosts.has(parent)) {
      seenParents.add(parent);
      const host = reader.entity(parent);
      const hostFrame = axis3d(reader, host?.attributes[1]);
      if (!hostFrame) break;
      frame = composeFrame(hostFrame, frame);
      parent = relTo(host);
    }
    plan.push({ placementId: id, parent, frame });
  }
  return plan;
}

/** Removes `productId`, and what only it used; returns every removed id (empty when `productId` was not live).
 * A relationship that ties an opening, a projection or surface features to their host takes those that no other host has
 * (#14854). Any other non-product record is removed alone. */
export function removeProductInStore(store: IfcDataStore, editor: StoreEditor, productId: number): number[] {
  return editor.runAtomic((draft) => removeProductsFromDraft(store, draft, [productId]));
}

/** `removeProductInStore` as one recorded compound undo step (`undoRecordedMutationOperations` restores every retired
 * record), for hosts that keep no history of their own. False when `productId` is not live. */
export function removeProductRecorded(store: IfcDataStore, editor: StoreEditor, productId: number): boolean {
  const view = editor.getMutationView();
  if (!new AnchorEntityReader(store, view).entity(productId)) return false;
  return recordCompoundMutation(view, (draft) => removeProductsFromDraft(store, new StoreEditor(store, draft), [productId])).length > 0;
}

/**
 * @internal
 * Plan or remove `rootId` together with its non-shared decomposed parts (`IfcRelAggregates` / `IfcRelNests`)
 * in one atomic transaction. Shared by `@ifc-lite/sdk` and the viewer store adapter.
 */
export function removeProductWithPartsInStore(
  store: IfcDataStore,
  editorOrGetter: StoreEditor | (() => StoreEditor) | null,
  rootId: number,
  options?: { preview?: boolean; view?: MutablePropertyView | null; recordCompound?: boolean },
): {
  removed: number[];
  kept: Array<{ expressId: number; reason: string }>;
  deletedIds: number[];
  preview: boolean;
} {
  const preview = options?.preview === true;
  const readView = options?.view !== undefined
    ? options.view
    : typeof editorOrGetter === 'object' && editorOrGetter !== null
      ? editorOrGetter.getMutationView()
      : null;
  const plan = planRemoveWithParts(store, readView, rootId);
  if (preview || plan.removed.length === 0) {
    return { removed: plan.removed, kept: plan.kept, deletedIds: [], preview };
  }
  const editor = typeof editorOrGetter === 'function' ? editorOrGetter() : editorOrGetter;
  if (!editor) {
    throw new Error('removeProductWithPartsInStore: a StoreEditor is required when preview is false');
  }
  const apply = (draft: StoreEditor) => removeProductsFromDraft(store, draft, plan.removed, {
    decompRelIds: plan.decompRelIds,
    removedElementSet: plan.removedSet,
  });
  const deletedIds = options?.recordCompound
    ? recordCompoundMutation(editor.getMutationView(), (draft) => apply(new StoreEditor(store, draft)))
    : editor.runAtomic(apply);
  const deletedSet = new Set(deletedIds);
  return {
    removed: plan.removed.filter((id) => deletedSet.has(id)),
    kept: plan.kept,
    deletedIds,
    preview: false,
  };
}

/** Batch removal inside an already-owned atomic transaction. Builds each reader/index at most once. */
function removeProductsFromDraft(
  store: IfcDataStore,
  draft: StoreEditor,
  targetIds: readonly number[],
  decomp?: { decompRelIds: ReadonlySet<number>; removedElementSet: ReadonlySet<number> },
): number[] {
  const view = draft.getMutationView();
  const reader = new AnchorEntityReader(store, view);
  const plainIds: number[] = [];
  const ifcxBaseIds: number[] = [];
  const activeIds: number[] = [];
  const productIds: number[] = [];
  const stayingHostIds: number[] = [];
  const spaceIds: number[] = [];

  for (const id of targetIds) {
    const entity = reader.entity(id);
    if (!entity) {
      if (!storeHasSourceEntity(store, id) && !view.isDeleted(id) && store.entityIndex.byId.size === 0 && store.getEntity?.(id) != null) {
        ifcxBaseIds.push(id);
      }
      continue;
    }
    const isProduct = entity.names.includes('ObjectPlacement');
    const tie = isProduct ? undefined : featureTie(reader, entity);
    if (!isProduct && !tie) {
      plainIds.push(id);
      continue;
    }
    activeIds.push(id);
    if (isProduct) {
      productIds.push(id);
      if (SPACES.has(entity.type.toUpperCase())) spaceIds.push(id);
    } else if (tie) {
      const hostId = refId(entity.attributes[entity.names.indexOf(tie.hostAttr)]);
      if (hostId !== null) stayingHostIds.push(hostId);
    }
  }

  const removed: number[] = [];
  const retired = new Set<number>();
  const drop = (id: number) => {
    if (draft.removeEntity(id)) {
      removed.push(id);
      retired.add(id);
    }
  };

  if (activeIds.length === 0) {
    for (const id of plainIds) drop(id);
    for (const id of ifcxBaseIds) if (view.deleteEntity(id)) { removed.push(id); retired.add(id); }
    if (decomp) cleanupDecompRelations(reader, draft, decomp.decompRelIds, decomp.removedElementSet, drop);
    return removed;
  }

  const { features, relationships } = hostedFeaturesForMany(reader, activeIds);
  const featureSet = new Set(features);
  const productSet = new Set(productIds);
  // A fill relationship goes with the opening it fills, and with the door or window it names as the filling.
  const fills: number[] = [];
  for (const id of reader.ids('IFCRELFILLSELEMENT')) {
    const attributes = reader.entity(id)?.attributes;
    if (!attributes) continue;
    const openingId = refId(attributes[FILL_OPENING_SLOT]);
    const fillingId = refId(attributes[FILL_ELEMENT_SLOT]);
    if ((openingId !== null && featureSet.has(openingId)) || (fillingId !== null && productSet.has(fillingId))) {
      fills.push(id);
    }
  }

  // Features go before hosts, and child products before parents so placement chains can retire cleanly.
  const doomedProducts = [...features, ...productIds];
  const ownedShapes: number[] = [];
  const ownedPlacements: number[] = [];
  const featurePlacements: number[] = [];
  const doomedHostPlacements = new Set<number>();
  const stayingHostPlacements = new Set<number>();

  for (const id of features) {
    const record = reader.entity(id);
    const placement = refId(record?.attributes[PLACEMENT_SLOT]);
    const shape = refId(record?.attributes[REPRESENTATION_SLOT]);
    if (shape !== null) ownedShapes.push(shape);
    if (placement !== null) {
      ownedPlacements.push(placement);
      featurePlacements.push(placement);
    }
  }
  for (const id of productIds) {
    const record = reader.entity(id);
    const placement = refId(record?.attributes[PLACEMENT_SLOT]);
    const shape = refId(record?.attributes[REPRESENTATION_SLOT]);
    if (shape !== null) ownedShapes.push(shape);
    if (placement !== null) {
      ownedPlacements.push(placement);
      doomedHostPlacements.add(placement);
    }
  }
  for (const hostId of stayingHostIds) {
    const placement = refId(reader.entity(hostId)?.attributes[PLACEMENT_SLOT]);
    if (placement !== null && !doomedHostPlacements.has(placement)) stayingHostPlacements.add(placement);
  }

  const reparent = reparentPlan(reader, featurePlacements, doomedHostPlacements, stayingHostPlacements);
  const gone = new Set(doomedProducts);
  const materialRels = [...reader.ids('IFCRELASSOCIATESMATERIAL')]
    .map((id) => ({ id, entity: reader.entity(id) }))
    .filter((rel) => rel.entity && refs(rel.entity.attributes[MATERIAL_RELATED_SLOT]).some((id) => gone.has(id)));

  if (spaceIds.length > 0) rehomeSpaceContents(store, draft, new Map(spaceIds.map((id) => [id, null])));

  for (const id of plainIds) drop(id);
  for (const id of ifcxBaseIds) if (view.deleteEntity(id)) { removed.push(id); retired.add(id); }
  for (const id of activeIds) drop(id);
  if (removed.length === 0) return [];
  for (const id of [...fills, ...relationships, ...features]) drop(id);

  if (decomp) cleanupDecompRelations(reader, draft, decomp.decompRelIds, decomp.removedElementSet, drop);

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

  const usages: number[] = [];
  for (const rel of materialRels) {
    const remaining = refs(rel.entity!.attributes[MATERIAL_RELATED_SLOT]).filter((id) => !gone.has(id));
    if (remaining.length > 0) {
      draft.setPositionalAttribute(rel.id, MATERIAL_RELATED_SLOT, remaining.map((id) => `#${id}`));
      continue;
    }
    const relating = refId(rel.entity!.attributes[MATERIAL_RELATING_SLOT]);
    if (relating !== null) usages.push(relating);
    drop(rel.id);
  }

  // All creations and attribute rewrites are finished; build one reverse-reference lookup for the entire retirement pass.
  const referencers = effectiveReferencers(store, draft.getMutationView());
  if (ownedShapes.length > 0) {
    removed.push(...retireProductShapesBatch(draft, reader, referencers, retired, ownedShapes));
  }
  const placementRoots = [...displacedAxes, ...ownedPlacements];
  if (placementRoots.length > 0) {
    removed.push(...retireProductPlacementsBatch(draft, reader, referencers, retired, placementRoots, new Set(ownedPlacements)));
  }
  for (const id of new Set(usages)) {
    if (!MATERIAL_USAGES.has(reader.entity(id)?.type.toUpperCase() ?? '')) continue;
    if (referencers(id).some((parentId) => !retired.has(parentId) && !view.isDeleted(parentId))) continue;
    drop(id);
  }
  return removed;
}

/** Drop decomposition relations whose whole went; narrow surviving ones that still hold other parts. */
function cleanupDecompRelations(
  reader: AnchorEntityReader,
  draft: StoreEditor,
  decompRelIds: ReadonlySet<number>,
  removedElementSet: ReadonlySet<number>,
  drop: (id: number) => void,
): void {
  for (const relId of decompRelIds) {
    if (removedElementSet.has(relId)) continue;
    const entity = reader.entity(relId);
    if (!entity) continue;
    const relating = refId(entity.attributes[DECOMP_RELATING_SLOT]);
    if (relating !== null && removedElementSet.has(relating)) {
      drop(relId);
      continue;
    }
    const related = refs(entity.attributes[DECOMP_RELATED_SLOT]);
    const remaining = related.filter((id) => !removedElementSet.has(id));
    if (remaining.length === 0) drop(relId);
    else if (remaining.length < related.length) {
      draft.setPositionalAttribute(relId, DECOMP_RELATED_SLOT, remaining.map((id) => `#${id}`));
    }
  }
}
