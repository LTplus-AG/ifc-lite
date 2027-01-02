/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-product removal for `bim.store.removeWithParts`: plans once, executes
 * inside one atomic draft, and aborts cleanly on any unexpected miss.
 */

import { effectiveReferencers } from '@ifc-lite/export/step-records';
import { recordCompoundMutation, StoreEditor, type MutablePropertyView } from '@ifc-lite/mutations';
import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import { AnchorEntityReader } from './resolve-anchor.js';
import { featureTie, refs } from './hosted-features.js';
import { axis3d, composeFrame, refId } from './host-geometry-frame.js';
import { rehomeSpaceContents } from './edit/space-contents.js';
import { retireProductPlacementsBatch, retireProductShapesBatch } from './product-shape-retire.js';
import { planRemoveWithParts, type RemoveWithPartsPlan, type ResolvedDecompRel } from './product-parts-plan.js';

const PLACEMENT_SLOT = 5;
const REPRESENTATION_SLOT = 6;
const FILL_OPENING_SLOT = 4;
const FILL_ELEMENT_SLOT = 5;
const MATERIAL_RELATED_SLOT = 4;
const MATERIAL_RELATING_SLOT = 5;
const DECOMP_RELATED_SLOT = 5;
const SPACES = new Set(['IFCSPACE', 'IFCSPATIALZONE']);
const MATERIAL_USAGES = new Set(['IFCMATERIALLAYERSETUSAGE', 'IFCMATERIALPROFILESETUSAGE']);

/**
 * @internal
 * Shared by `@ifc-lite/sdk` and the viewer store adapter to plan or remove `rootId` together with its
 * non-shared decomposed parts (`IfcRelAggregates` / `IfcRelNests`) in one atomic transaction; programs
 * call `bim.store.removeWithParts`.
 */
export function removeProductWithPartsInStore(
  store: IfcDataStore,
  editorOrGetter: StoreEditor | (() => StoreEditor) | null,
  rootId: number,
  options?: {
    preview?: boolean;
    view?: MutablePropertyView | null;
    recordCompound?: boolean;
    runCommit?: (apply: (draft: StoreEditor) => number[]) => number[];
  },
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
  const apply = (draft: StoreEditor) => removeWithPartsFromDraft(store, draft, plan);
  let deletedIds: number[];
  if (options?.runCommit) {
    deletedIds = options.runCommit(apply);
  } else {
    const editor = typeof editorOrGetter === 'function' ? editorOrGetter() : editorOrGetter;
    if (!editor) {
      throw new Error('removeProductWithPartsInStore: a StoreEditor is required when preview is false');
    }
    deletedIds = options?.recordCompound
      ? recordCompoundMutation(editor.getMutationView(), (draft) => apply(new StoreEditor(store, draft)))
      : editor.runAtomic(apply);
  }
  return {
    removed: plan.removed,
    kept: plan.kept,
    deletedIds,
    preview: false,
  };
}

function reparentBatchPlan(
  reader: AnchorEntityReader,
  featurePlacements: readonly number[],
  doomedHostPlacements: ReadonlySet<number>,
  stayingHostPlacements: ReadonlySet<number>,
) {
  const plan: { placementId: number; parent: number | null; frame: NonNullable<ReturnType<typeof axis3d>> }[] = [];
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

/** Execute one pre-validated removal plan inside an owned atomic draft. Aborts on any missed deletion. */
function removeWithPartsFromDraft(store: IfcDataStore, draft: StoreEditor, plan: RemoveWithPartsPlan): number[] {
  const view = draft.getMutationView();
  const reader = new AnchorEntityReader(store, view);
  const plainIds: number[] = [];
  const activeIds: number[] = [];
  const productIds: number[] = [];
  const stayingHostIds: number[] = [];
  const spaceIds: number[] = [];

  for (const id of plan.removed) {
    const entity = reader.entity(id);
    if (!entity) {
      // Deferred-only source entities (property/quantity atoms) sit outside entityIndex.byId
      // and have no placement, shape, or hosted features; StoreEditor removes them directly.
      plainIds.push(id);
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
  const dropRequired = (id: number) => {
    if (retired.has(id)) return;
    if (!draft.removeEntity(id)) {
      throw new Error(`bim.store.removeWithParts: failed to remove planned entity #${id}.`);
    }
    removed.push(id);
    retired.add(id);
  };
  const dropOptional = (id: number) => {
    if (retired.has(id)) return;
    if (draft.removeEntity(id)) {
      removed.push(id);
      retired.add(id);
    }
  };

  if (activeIds.length === 0) {
    for (const id of plainIds) dropRequired(id);
    cleanupDecompRelations(view, draft, plan.decompRels, plan.removedSet, dropOptional);
    return removed;
  }

  const { features, relationships } = plan.hosted;
  const featureSet = new Set(features);
  const productSet = new Set(productIds);
  const fills: number[] = [];
  for (const id of reader.ids('IFCRELFILLSELEMENT')) {
    const attributes = reader.entity(id)?.attributes;
    if (!attributes) continue;
    const openingId = refId(attributes[FILL_OPENING_SLOT]);
    const fillingId = refId(attributes[FILL_ELEMENT_SLOT]);
    if (
      (openingId !== null && (featureSet.has(openingId) || productSet.has(openingId)))
      || (fillingId !== null && productSet.has(fillingId))
    ) {
      fills.push(id);
    }
  }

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
      if (record && getInheritanceChainAcrossSchemas(record.type).includes('IfcFeatureElement')) {
        featurePlacements.push(placement);
      } else {
        doomedHostPlacements.add(placement);
      }
    }
  }
  for (const hostId of stayingHostIds) {
    const placement = refId(reader.entity(hostId)?.attributes[PLACEMENT_SLOT]);
    if (placement !== null && !doomedHostPlacements.has(placement)) stayingHostPlacements.add(placement);
  }

  const reparent = reparentBatchPlan(reader, featurePlacements, doomedHostPlacements, stayingHostPlacements);
  const gone = new Set(doomedProducts);
  const materialRels = [...reader.ids('IFCRELASSOCIATESMATERIAL')]
    .map((id) => ({ id, entity: reader.entity(id) }))
    .filter((rel) => rel.entity && refs(rel.entity.attributes[MATERIAL_RELATED_SLOT]).some((id) => gone.has(id)));

  if (spaceIds.length > 0) rehomeSpaceContents(store, draft, new Map(spaceIds.map((id) => [id, null])));

  for (const id of plainIds) dropRequired(id);
  for (const id of activeIds) dropRequired(id);
  for (const id of fills) dropOptional(id);
  for (const id of relationships) dropOptional(id);
  for (const id of features) dropRequired(id);

  const allDoomedElements = new Set<number>([...plan.removedSet, ...features]);
  cleanupDecompRelations(view, draft, plan.decompRels, allDoomedElements, dropOptional);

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
    dropOptional(rel.id);
  }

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
    dropOptional(id);
  }
  return removed;
}

/** Drop or narrow touching decomposition relations using the endpoints already resolved by the planner. */
function cleanupDecompRelations(
  view: MutablePropertyView,
  draft: StoreEditor,
  decompRels: ReadonlyMap<number, ResolvedDecompRel>,
  removedSet: ReadonlySet<number>,
  drop: (id: number) => void,
): void {
  for (const [relId, { relating, related }] of decompRels) {
    if (removedSet.has(relId)) continue;
    if (relating.some((id) => removedSet.has(id))) {
      drop(relId);
      continue;
    }
    const remaining = related.filter((id) => !removedSet.has(id) && !view.isDeleted(id));
    if (remaining.length === 0) drop(relId);
    else if (remaining.length < related.length) {
      draft.setPositionalAttribute(relId, DECOMP_RELATED_SLOT, remaining.map((id) => `#${id}`));
    }
  }
}
