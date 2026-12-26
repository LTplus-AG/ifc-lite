/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Materializes a `@ifc-lite/merge` `MergePlan` directly onto parsed STEP
 * records (starting from `ours`), copying newly added entities and modified
 * component subgraphs from `theirs`, pruning deleted/orphaned records, and
 * sequentially renumbering every entity ID `#1..#N`.
 */

import type { MergeOp, MergePlan } from '@ifc-lite/merge';
import { deterministicGlobalId } from '@ifc-lite/parser';
import { cachedAttributeNames, parseStepRecordSlots, refsInStepText, slotRefId, type MutableStepRecord } from './step-graph.js';
import {
  createTheirsSubgraphCopier,
  expandConflictOps,
  type MergeResolveStrategy,
} from './step-merge-copy.js';
import {
  applyEntityRetype,
  applySingleEntityOp,
  type EntityOpContext,
} from './step-merge-entity-ops.js';
import {
  applyExtraRelationsAndGeoref,
  type ExtraRelationsPlan,
} from './step-merge-extra-rels.js';
import { attachDefinitions } from './step-merge-definitions.js';
import { pruneAndRenumberStep } from './step-merge-prune.js';
import { readRelMetaAttrs } from './step-merge-rel-attrs.js';
import type { StepMutationWorkspace } from './step-merge-relations.js';
import {
  attachSimpleRel,
  reorderNestsRelation,
  scrubDeletedFromRelations,
  setFeatureHost,
  setSpatialParent,
} from './step-merge-spatial.js';
import type { EntityMergeMeta, MergeModelContext } from './step-merge-state.js';
import { parseSetComponentKey } from './step-merge-state-relations.js';

export type { MergeResolveStrategy };

export interface StepMergeMaterializeResult {
  readonly text: string;
  readonly idMap: Map<number, number>;
  readonly entityCount: number;
  readonly danglingReferences: number[];
}

export interface StepMergeApplyOptions {
  /** Newly-added paths of `theirs` whose dependency chain hits a target deleted in `ours` (`A2`). */
  readonly blockedAutoPaths?: ReadonlySet<string>;
  /** All unavailable targets (`deletedInOurs ∪ blockedAutoPaths`): existing entities skip ops targeting these (`A1`, `A2a`). */
  readonly blockedTargets?: ReadonlySet<string>;
  /** Component keys that `--resolve theirs` must not force-apply (`B6`, `B8`). */
  readonly manualComponentKeys?: ReadonlySet<string>;
  /** Planned georeferencing and unindexed `IfcRel*` replacements. */
  readonly extraPlan?: ExtraRelationsPlan;
}

/** Materialize `plan` (from `@ifc-lite/merge`'s `planFromStates`) onto `ours` + `theirs` STEP records. */
export function applyStepMergePlan(
  ours: MergeModelContext,
  theirs: MergeModelContext,
  plan: MergePlan,
  resolve?: MergeResolveStrategy,
  options: StepMergeApplyOptions = {},
): StepMergeMaterializeResult {
  const records = new Map<number, MutableStepRecord>();
  let maxId = 0;
  for (const [id, rec] of ours.model.parsed.instances) {
    records.set(id, { id, type: rec.type, body: rec.body });
    if (id > maxId) maxId = id;
    // Reserve referenced-but-missing IDs in `ours` so newly allocated copies never hijack dangling refs.
    for (const ref of refsInStepText(rec.body)) {
      if (ref > maxId) maxId = ref;
    }
  }

  let nextId = maxId + 1;
  const allocateId = (): number => nextId++;
  const canonicalToMergedId = new Map<string, number>(ours.expressIdByKey);
  const copier = createTheirsSubgraphCopier(ours, theirs, records, allocateId);
  const { theirsToMerged, copyFromTheirs, updatePlacementFromTheirs } = copier;

  const ws: StepMutationWorkspace = {
    records,
    primaryOwnerHistoryId: ours.primaryOwnerHistoryId,
    allocateId,
    copyFromTheirs,
  };

  // Keep blocked additions and ops pointing at deleted/blocked targets out unless `--resolve theirs` resurrects them (`A1`, `A2`).
  const holdBackAdditions = resolve === 'theirs' ? undefined : options.blockedAutoPaths;
  const holdBackTargets = resolve === 'theirs' ? undefined : options.blockedTargets;
  // Fix A3: only suppress property tombstones when `theirs` deleted the entire set (`conflict.theirs === undefined`),
  // NOT when both sides merely edited the set's Description while `theirs` legitimately deleted one property.
  const conflictedSets = new Set<string>();
  if (resolve !== 'theirs') {
    for (const conflict of plan.conflicts) {
      if (conflict.theirs !== undefined) continue;
      const parsed = conflict.componentKey ? parseSetComponentKey(conflict.componentKey) : null;
      if (parsed && (parsed.prefix === 'pset-attr' || parsed.prefix === 'qset-attr')) {
        conflictedSets.add(`${conflict.path}\0${parsed.prefix === 'qset-attr' ? 'qset' : 'pset'}\0${parsed.setName}`);
      }
    }
  }
  const SPATIAL_ROLES = new Set(['containedIn', 'aggregatedBy', 'nestedIn']);
  const pathsWithBlockedSpatialMove = new Set<string>();
  if (holdBackTargets && holdBackTargets.size > 0) {
    for (const op of plan.autoOps) {
      if (op.op === 'set-inherit' && SPATIAL_ROLES.has(op.name) && holdBackTargets.has(op.target)) {
        pathsWithBlockedSpatialMove.add(op.path);
      }
    }
  }
  const opTargetsBlocked = (op: MergeOp): boolean => {
    if (!holdBackTargets || holdBackTargets.size === 0) return false;
    if (op.op === 'set-inherit') return holdBackTargets.has(op.target);
    if (op.op === 'remove-inherit' && SPATIAL_ROLES.has(op.name) && pathsWithBlockedSpatialMove.has(op.path)) {
      return true;
    }
    if (op.op === 'set-component' && op.componentKey === 'type-assignment') {
      return typeof op.attributes.typeKey === 'string' && holdBackTargets.has(op.attributes.typeKey);
    }
    return false;
  };
  const resolvableConflicts = plan.conflicts.filter((c) => {
    if (!c.componentKey || !options.manualComponentKeys) return true;
    return !options.manualComponentKeys.has(`${c.path}\0${c.componentKey}`);
  });
  const effectiveOps = [
    ...plan.autoOps.filter((op) => {
      if (holdBackAdditions?.has(op.path)) return false;
      if (opTargetsBlocked(op)) return false;
      if (op.op === 'tombstone-component' && conflictedSets.size > 0) {
        const parsed = parseSetComponentKey(op.componentKey);
        if (parsed && (parsed.prefix === 'pset' || parsed.prefix === 'qset')) {
          if (conflictedSets.has(`${op.path}\0${parsed.prefix}\0${parsed.setName}`)) return false;
        }
      }
      return true;
    }),
    ...expandConflictOps(resolvableConflicts, ours, theirs, resolve),
  ];
  const deletedKeys = new Set<string>();
  const addedKeys = new Set<string>();
  const opsByPath = new Map<string, MergeOp[]>();

  for (const op of effectiveOps) {
    if (op.op === 'tombstone-entity') {
      deletedKeys.add(op.path);
      continue;
    }
    if (!canonicalToMergedId.has(op.path) && theirs.expressIdByKey.has(op.path)) {
      addedKeys.add(op.path);
    }
    const list = opsByPath.get(op.path);
    if (list) list.push(op);
    else opsByPath.set(op.path, [op]);
  }

  // 1. Copy newly added entities from `theirs` (type objects & spatial containers first).
  const orderedAdded = [...addedKeys].sort((a, b) => {
    const ma = theirs.metaByKey.get(a);
    const mb = theirs.metaByKey.get(b);
    const rank = (m?: EntityMergeMeta) => (
      m?.isTypeObject ? 0
        : m?.ifcType.startsWith('IfcBuilding') || m?.ifcType === 'IfcSite' || m?.ifcType === 'IfcSpace' ? 1
          : 2
    );
    return rank(ma) - rank(mb) || a.localeCompare(b);
  });

  for (const key of orderedAdded) {
    const theirsMeta = theirs.metaByKey.get(key);
    if (!theirsMeta) continue;
    const newId = copyFromTheirs(theirsMeta.expressId, false);
    canonicalToMergedId.set(key, newId);
    theirsToMerged.set(theirsMeta.expressId, newId);
    if (theirsMeta.placementId !== null) {
      const mergedRec = records.get(newId);
      if (mergedRec) {
        const slots = parseStepRecordSlots(mergedRec);
        const pIdx = cachedAttributeNames(theirsMeta.ifcType).indexOf('ObjectPlacement');
        const newPlacementId = pIdx >= 0 && pIdx < slots.length ? slotRefId(slots[pIdx]) : null;
        if (newPlacementId !== null) theirsToMerged.set(theirsMeta.placementId, newPlacementId);
      }
    }
  }

  for (const key of orderedAdded) {
    const theirsMeta = theirs.metaByKey.get(key);
    const mergedId = canonicalToMergedId.get(key);
    if (!theirsMeta || mergedId === undefined) continue;
    attachAddedEntityMetadata(ws, records, ours, theirs, theirsMeta, key, mergedId, canonicalToMergedId, copyFromTheirs, allocateId);
  }

  // 2. Apply component and hierarchy updates on existing entities in `ours`.
  const entityOpCtx: EntityOpContext = {
    ws,
    ours,
    theirs,
    canonicalToMergedId,
    copyFromTheirs,
    updatePlacementFromTheirs,
  };
  const deferredNestedOrderOps: Array<{ mergedId: number; theirsMeta: EntityMergeMeta }> = [];
  for (const [key, ops] of opsByPath) {
    if (addedKeys.has(key) || deletedKeys.has(key)) continue;
    const mergedId = canonicalToMergedId.get(key);
    const oursMeta = ours.metaByKey.get(key);
    const theirsMeta = theirs.metaByKey.get(key);
    if (mergedId === undefined || !oursMeta) continue;
    const record = records.get(mergedId);
    if (!record) continue;

    let activeType = oursMeta.ifcType;
    const retypeOp = ops.find((op) => op.op === 'set-component' && op.componentKey === 'attr:IfcType');
    if (retypeOp && theirsMeta) {
      activeType = applyEntityRetype(entityOpCtx, record, oursMeta, theirsMeta, ops);
    }
    const isSetAttrOp = (op: MergeOp) =>
      (op.op === 'set-component' || op.op === 'tombstone-component') &&
      (op.componentKey.startsWith('pset-attr:') || op.componentKey.startsWith('qset-attr:'));
    for (const op of ops) {
      if (op.op === 'set-component' && op.componentKey === 'nested-order' && theirsMeta?.nestedChildren) {
        deferredNestedOrderOps.push({ mergedId, theirsMeta });
        continue;
      }
      if (!isSetAttrOp(op)) applySingleEntityOp(entityOpCtx, record, activeType, key, mergedId, oursMeta, theirsMeta, op);
    }
    for (const op of ops) {
      if (isSetAttrOp(op)) applySingleEntityOp(entityOpCtx, record, activeType, key, mergedId, oursMeta, theirsMeta, op);
    }
  }
  // Apply `IfcRelNests` LIST ordering (`B1`) AFTER all added/moved children are attached!
  for (const key of orderedAdded) {
    const theirsMeta = theirs.metaByKey.get(key);
    const mergedId = canonicalToMergedId.get(key);
    if (theirsMeta?.nestedChildren && mergedId !== undefined) deferredNestedOrderOps.push({ mergedId, theirsMeta });
  }
  for (const { mergedId, theirsMeta } of deferredNestedOrderOps) {
    const desiredIds = (theirsMeta.nestedChildren ?? [])
      .map((childKey) => canonicalToMergedId.get(childKey))
      .filter((id): id is number => id !== undefined);
    reorderNestsRelation(ws, mergedId, desiredIds);
  }

  // 3. Apply planned georef / unindexed IfcRel* updates, scrub deleted refs, prune orphans, renumber #1..#N.
  const mergedAnchors = new Map<number, string>(ours.anchors);
  for (const [key, id] of canonicalToMergedId) mergedAnchors.set(id, `entity:${key}`);
  const outcome = applyExtraRelationsAndGeoref(records, ours, theirs, options.extraPlan, resolve, copyFromTheirs, mergedAnchors);
  copier.joinCopiedLists();
  const deletedIds = new Set<number>();
  for (const key of deletedKeys) {
    const id = canonicalToMergedId.get(key);
    if (id !== undefined) {
      deletedIds.add(id);
      records.delete(id);
      canonicalToMergedId.delete(key);
    }
  }
  scrubDeletedFromRelations(records, deletedIds);
  return pruneAndRenumberStep({
    header: ours.model.parsed.header,
    originals: ours.model.parsed.instances,
    originalElementIds: ours.keyByExpressId.keys(),
    records,
    survivingElementIds: canonicalToMergedId.values(),
    attachedCopies: copier.attachedCopies,
    ...outcome,
  });
}

function attachAddedEntityMetadata(
  ws: StepMutationWorkspace,
  records: Map<number, MutableStepRecord>,
  ours: MergeModelContext,
  theirs: MergeModelContext,
  theirsMeta: EntityMergeMeta,
  key: string,
  mergedId: number,
  canonicalToMergedId: ReadonlyMap<string, number>,
  copyFromTheirs: (theirsRootId: number, freshRoot?: boolean) => number,
  allocateId: () => number,
): void {
  if (!theirsMeta.isTypeObject) {
    const ohSet = ours.primaryOwnerHistoryId !== null ? `#${ours.primaryOwnerHistoryId}` : '$';
    for (const def of theirsMeta.setDefs) {
      const hdrKey = `${def.setType === 'IFCELEMENTQUANTITY' ? 'qset' : 'pset'}:${def.setName}`;
      // Skip sets with duplicate property/quantity names (`H1` / `I1` / `V6`): they are escalated as
      // manual conflicts on this added wall, so keeping `ours` (<absent>) avoids partial-drop ambiguity.
      if (theirsMeta.duplicateMemberSets.has(hdrKey)) continue;
      const copiedSetId = copyFromTheirs(def.defId, true);
      const relId = allocateId();
      const relGuid = deterministicGlobalId(`git-merge:add-set:${key}:${def.setName}:${relId}`);
      const attrs = readRelMetaAttrs(theirs, def.relId ?? undefined);
      records.set(relId, {
        id: relId,
        type: 'IFCRELDEFINESBYPROPERTIES',
        body: `'${relGuid}',${ohSet},${attrs?.nameToken ?? '$'},${attrs?.descToken ?? '$'},(#${mergedId}),#${copiedSetId}`,
      });
    }
    const owner = { id: mergedId, ifcType: theirsMeta.ifcType, isTypeObject: false, seedTag: key };
    for (const definitionIds of theirsMeta.definitions.values()) attachDefinitions(ws, owner, definitionIds);
  }
  if (theirsMeta.typeRel) {
    const targetTypeId = canonicalToMergedId.get(theirsMeta.typeRel.typeKey);
    if (targetTypeId !== undefined) {
      attachSimpleRel(ws, 'IFCRELDEFINESBYTYPE', mergedId, targetTypeId, key, readRelMetaAttrs(theirs, theirsMeta.typeRel.relId));
    }
  }
  for (const matRel of theirsMeta.materialRels) {
    const matId = copyFromTheirs(matRel.materialId, false);
    attachSimpleRel(ws, 'IFCRELASSOCIATESMATERIAL', mergedId, matId, key, readRelMetaAttrs(theirs, matRel.relId));
  }
  for (const cls of theirsMeta.classifications.values()) {
    const clsId = copyFromTheirs(cls.classRefId, false);
    attachSimpleRel(ws, 'IFCRELASSOCIATESCLASSIFICATION', mergedId, clsId, `${key}:${cls.label}`, readRelMetaAttrs(theirs, cls.relId));
  }
  for (const spatialRel of theirsMeta.spatialRels.values()) {
    const parentId = canonicalToMergedId.get(spatialRel.parentKey);
    if (parentId !== undefined) {
      setSpatialParent(ws, mergedId, parentId, spatialRel.relType, key, readRelMetaAttrs(theirs, spatialRel.relId));
    }
  }
  if (theirsMeta.hostRel) {
    const hostId = canonicalToMergedId.get(theirsMeta.hostRel.hostKey);
    if (hostId !== undefined) {
      setFeatureHost(ws, theirsMeta.hostRel.relType, mergedId, hostId, key, readRelMetaAttrs(theirs, theirsMeta.hostRel.relId));
    }
  }
  const oh = ours.primaryOwnerHistoryId !== null ? `#${ours.primaryOwnerHistoryId}` : '$';
  if (theirsMeta.fillsRel) {
    const openingId = canonicalToMergedId.get(theirsMeta.fillsRel.openingKey);
    if (openingId !== undefined) {
      const relId = allocateId();
      const guid = deterministicGlobalId(`git-merge:fills:${key}:${relId}`);
      const attrs = readRelMetaAttrs(theirs, theirsMeta.fillsRel.relId);
      records.set(relId, {
        id: relId,
        type: 'IFCRELFILLSELEMENT',
        body: `'${guid}',${oh},${attrs?.nameToken ?? '$'},${attrs?.descToken ?? '$'},#${openingId},#${mergedId}`,
      });
    }
  }
}
