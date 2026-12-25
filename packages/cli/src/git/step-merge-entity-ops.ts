/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-entity STEP mutation helpers for `step-merge-apply.ts`:
 * handles IFC class retyping (preserving non-conflicting `ours` scalar edits
 * and remapping `theirs` reference slots) and individual component / hierarchy
 * ops (`attr:*`, `ref:*`, `placement`, `geometry:body`, `geometry:type-maps`,
 * `pset:*`, `qset:*`, `psetdef:*`, `type-assignment`, `material`, `classification:*`,
 * `container`, `voidsHost`, `projectsHost`, `fillsOpening`).
 */

import type { MergeOp } from '@ifc-lite/merge';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import {
  parseStepRecordSlots,
  refsInStepText,
  rewriteStepRefs,
  type MutableStepRecord,
} from './step-graph.js';
import { replaceDefinitions } from './step-merge-definitions.js';
import {
  removeSetMember,
  setPropertySetAttr,
  setRecordAttributeSlot,
  upsertSetMember,
  type StepMutationWorkspace,
} from './step-merge-relations.js';
import {
  attachSimpleRel,
  detachFromEntityListRel,
  reorderNestsRelation,
  setFeatureHost,
  setFillOpening,
  setSpatialParent,
} from './step-merge-spatial.js';
import { readRelMetaAttrs } from './step-merge-rel-attrs.js';
import type { EntityMergeMeta, MergeModelContext } from './step-merge-state.js';
import { parseSetComponentKey, ROLE_TO_SPATIAL_REL } from './step-merge-state-relations.js';

export interface EntityOpContext {
  readonly ws: StepMutationWorkspace;
  readonly ours: MergeModelContext;
  readonly theirs: MergeModelContext;
  readonly canonicalToMergedId: ReadonlyMap<string, number>;
  readonly copyFromTheirs: (theirsRootId: number, freshRoot?: boolean) => number;
  readonly updatePlacementFromTheirs: (
    oursEntityId: number,
    oursPlacementId: number | null,
    theirsPlacementId: number,
  ) => number;
}

/** Retype an existing `ours` entity to `theirs`'s class without dropping `ours`'s edits or leaking raw IDs. */
export function applyEntityRetype(
  ctx: EntityOpContext,
  record: MutableStepRecord,
  oursMeta: EntityMergeMeta,
  theirsMeta: EntityMergeMeta,
  ops: readonly MergeOp[],
): string {
  const theirsRec = ctx.theirs.model.parsed.instances.get(theirsMeta.expressId);
  if (!theirsRec) return oursMeta.ifcType;
  const theirsSlots = parseStepRecordSlots(theirsRec);
  const oursSlots = parseStepRecordSlots(record);
  const newNames = getAttributeNamesAcrossSchemas(theirsMeta.ifcType);
  const oldNames = getAttributeNamesAcrossSchemas(oursMeta.ifcType);

  // Rewrite every non-preserved reference slot from `theirs` so no raw `theirs` `#id` leaks into `ours`.
  const mergedSlots = theirsSlots.map((slot, idx) => {
    if (idx < 2 || refsInStepText(slot).length === 0) return slot;
    return rewriteStepRefs(slot, (refId) => `#${ctx.copyFromTheirs(refId, false)}`);
  });

  mergedSlots[0] = oursSlots[0] ?? mergedSlots[0];
  mergedSlots[1] = oursSlots[1] ?? (ctx.ours.primaryOwnerHistoryId !== null ? `#${ctx.ours.primaryOwnerHistoryId}` : '$');

  for (const preservedRef of ['ObjectPlacement', 'Representation', 'RepresentationMaps', 'HasPropertySets']) {
    const oldIdx = oldNames.indexOf(preservedRef);
    const newIdx = newNames.indexOf(preservedRef);
    if (oldIdx >= 0 && newIdx >= 0 && oldIdx < oursSlots.length && newIdx < mergedSlots.length) {
      mergedSlots[newIdx] = oursSlots[oldIdx];
    }
  }

  // Preserve every concurrent scalar and reference edit `ours` holds when `theirs` did not win that attribute (`B9`).
  const theirsTouchedAttrs = new Set<string>();
  const theirsTouchedRefs = new Set<string>();
  for (const op of ops) {
    if (op.op !== 'set-component' && op.op !== 'tombstone-component') continue;
    if (op.componentKey.startsWith('attr:')) theirsTouchedAttrs.add(op.componentKey.slice('attr:'.length));
    else if (op.componentKey.startsWith('ref:')) theirsTouchedRefs.add(op.componentKey.slice('ref:'.length));
  }
  for (const [attrName, handle] of oursMeta.scalarAttrs) {
    if (theirsTouchedAttrs.has(attrName)) continue;
    const newIdx = newNames.indexOf(attrName);
    if (newIdx >= 2 && newIdx < mergedSlots.length) {
      mergedSlots[newIdx] = handle.rawToken;
    }
  }
  for (const [attrName, handle] of oursMeta.refAttrs) {
    if (theirsTouchedRefs.has(attrName)) continue;
    const newIdx = newNames.indexOf(attrName);
    if (newIdx >= 2 && newIdx < mergedSlots.length) {
      mergedSlots[newIdx] = handle.rawToken;
    }
  }

  record.type = theirsRec.type;
  record.body = mergedSlots.join(',');
  return theirsMeta.ifcType;
}

/** Apply one component or hierarchy op onto an existing `ours` entity record. */
export function applySingleEntityOp(
  ctx: EntityOpContext,
  record: MutableStepRecord,
  activeType: string,
  key: string,
  mergedId: number,
  oursMeta: EntityMergeMeta,
  theirsMeta: EntityMergeMeta | undefined,
  op: MergeOp,
): void {
  if ((op.op === 'set-inherit' || op.op === 'remove-inherit') && (op.name === 'containedIn' || op.name === 'aggregatedBy' || op.name === 'nestedIn')) {
    const relType = ROLE_TO_SPATIAL_REL[op.name];
    if (op.op === 'remove-inherit') {
      setSpatialParent(ctx.ws, mergedId, null, relType, key);
      return;
    }
    // Fix A2a: never treat a missing/blocked target as `null` (which would strip ours's parent!).
    const parentId = ctx.canonicalToMergedId.get(op.target);
    if (parentId === undefined) return;
    const relAttrs = readRelMetaAttrs(ctx.theirs, theirsMeta?.spatialRels.get(relType)?.relId);
    setSpatialParent(ctx.ws, mergedId, parentId, relType, key, relAttrs);
    return;
  }
  if ((op.op === 'set-inherit' || op.op === 'remove-inherit') && (op.name === 'voidsHost' || op.name === 'projectsHost')) {
    const relType = op.name === 'voidsHost' ? 'IFCRELVOIDSELEMENT' : 'IFCRELPROJECTSELEMENT';
    if (op.op === 'remove-inherit') {
      setFeatureHost(ctx.ws, relType, mergedId, null, key);
      return;
    }
    const hostId = ctx.canonicalToMergedId.get(op.target);
    if (hostId === undefined) return;
    const relAttrs = readRelMetaAttrs(ctx.theirs, theirsMeta?.hostRel?.relId);
    setFeatureHost(ctx.ws, relType, mergedId, hostId, key, relAttrs);
    return;
  }
  if (op.op === 'set-inherit' && op.name === 'fillsOpening') {
    const openingId = ctx.canonicalToMergedId.get(op.target);
    if (openingId === undefined) return;
    const relAttrs = readRelMetaAttrs(ctx.theirs, theirsMeta?.fillsRel?.relId);
    setFillOpening(ctx.ws, mergedId, openingId, key, relAttrs);
    return;
  }
  if (op.op === 'remove-inherit' && op.name === 'fillsOpening') {
    setFillOpening(ctx.ws, mergedId, null, key);
    return;
  }
  if (op.op !== 'set-component' && op.op !== 'tombstone-component') return;

  const isDelete = op.op === 'tombstone-component';
  const compKey = op.componentKey;
  if (compKey === 'attr:IfcType') return;
  if (compKey === 'nested-order') {
    if (!isDelete && theirsMeta?.nestedChildren) {
      const desiredIds = theirsMeta.nestedChildren
        .map((childKey) => ctx.canonicalToMergedId.get(childKey))
        .filter((id): id is number => id !== undefined);
      reorderNestsRelation(ctx.ws, mergedId, desiredIds);
    }
    return;
  }

  if (compKey.startsWith('attr:')) {
    const attrName = compKey.slice('attr:'.length);
    const token = isDelete ? '$' : (theirsMeta?.scalarAttrs.get(attrName)?.rawToken ?? '$');
    setRecordAttributeSlot(record, activeType, attrName, token);
  } else if (compKey.startsWith('ref:')) {
    const attrName = compKey.slice('ref:'.length);
    if (isDelete) {
      setRecordAttributeSlot(record, activeType, attrName, '$');
    } else {
      const handle = theirsMeta?.refAttrs.get(attrName);
      if (handle) {
        const rewritten = rewriteStepRefs(handle.rawToken, (refId) => `#${ctx.copyFromTheirs(refId, false)}`);
        setRecordAttributeSlot(record, activeType, attrName, rewritten);
      }
    }
  } else if (compKey === 'placement') {
    if (isDelete || theirsMeta?.placementId === null || theirsMeta?.placementId === undefined) {
      setRecordAttributeSlot(record, activeType, 'ObjectPlacement', '$');
    } else {
      const updatedId = ctx.updatePlacementFromTheirs(mergedId, oursMeta.placementId, theirsMeta.placementId);
      setRecordAttributeSlot(record, activeType, 'ObjectPlacement', `#${updatedId}`);
    }
  } else if (compKey === 'geometry:body') {
    if (isDelete || theirsMeta?.representationId === null || theirsMeta?.representationId === undefined) {
      setRecordAttributeSlot(record, activeType, 'Representation', '$');
    } else {
      setRecordAttributeSlot(record, activeType, 'Representation', `#${ctx.copyFromTheirs(theirsMeta.representationId, true)}`);
    }
  } else if (compKey === 'geometry:type-maps') {
    if (isDelete || theirsMeta?.representationMapsSlot === null || theirsMeta?.representationMapsSlot === undefined) {
      setRecordAttributeSlot(record, activeType, 'RepresentationMaps', '$');
    } else {
      const theirsRec = ctx.theirs.model.parsed.instances.get(theirsMeta.expressId);
      const rawMapsSlot = theirsRec ? parseStepRecordSlots(theirsRec)[theirsMeta.representationMapsSlot] : undefined;
      if (rawMapsSlot) {
        const rewritten = rewriteStepRefs(rawMapsSlot, (refId) => `#${ctx.copyFromTheirs(refId, true)}`);
        setRecordAttributeSlot(record, activeType, 'RepresentationMaps', rewritten);
      }
    }
  } else if (compKey.startsWith('pset:')) {
    if (isDelete) {
      const handle = oursMeta.properties.get(compKey);
      if (handle) {
        removeSetMember(ctx.ws, mergedId, activeType, oursMeta.isTypeObject, 'IFCPROPERTYSET', handle.psetName, handle.propName, key);
      }
    } else {
      const handle = theirsMeta?.properties.get(compKey);
      if (handle) {
        upsertSetMember(
          ctx.ws, mergedId, activeType, oursMeta.isTypeObject, 'IFCPROPERTYSET',
          handle.psetName, handle.propName, handle.propId, key,
          theirsMeta?.setHeaders.get(`pset:${handle.psetName}`),
        );
      }
    }
  } else if (compKey.startsWith('qset:')) {
    if (isDelete) {
      const handle = oursMeta.quantities.get(compKey);
      if (handle) {
        removeSetMember(ctx.ws, mergedId, activeType, oursMeta.isTypeObject, 'IFCELEMENTQUANTITY', handle.qsetName, handle.qtyName, key);
      }
    } else {
      const handle = theirsMeta?.quantities.get(compKey);
      if (handle) {
        upsertSetMember(
          ctx.ws, mergedId, activeType, oursMeta.isTypeObject, 'IFCELEMENTQUANTITY',
          handle.qsetName, handle.qtyName, handle.qtyId, key,
          theirsMeta?.setHeaders.get(`qset:${handle.qsetName}`),
        );
      }
    }
  } else if (compKey.startsWith('pset-attr:') || compKey.startsWith('qset-attr:')) {
    const parsedKey = parseSetComponentKey(compKey);
    if (parsedKey) {
      const isQset = parsedKey.prefix === 'qset-attr';
      const setName = parsedKey.setName;
      const attrName = parsedKey.memberName;
      const setType = isQset ? 'IFCELEMENTQUANTITY' : 'IFCPROPERTYSET';
      const header = theirsMeta?.setHeaders.get(`${isQset ? 'qset' : 'pset'}:${setName}`);
      // If ours deleted the whole set and `--resolve theirs` chose theirs's header edit, restore its members too.
      if (!isDelete && theirsMeta && !oursMeta.setHeaders.has(`${isQset ? 'qset' : 'pset'}:${setName}`)) {
        if (isQset) {
          for (const h of theirsMeta.quantities.values()) {
            if (h.qsetName === setName) upsertSetMember(ctx.ws, mergedId, activeType, oursMeta.isTypeObject, setType, h.qsetName, h.qtyName, h.qtyId, key, header);
          }
        } else {
          for (const h of theirsMeta.properties.values()) {
            if (h.psetName === setName) upsertSetMember(ctx.ws, mergedId, activeType, oursMeta.isTypeObject, setType, h.psetName, h.propName, h.propId, key, header);
          }
        }
      }
      const rawToken = isDelete ? '$' : (attrName === 'MethodOfMeasurement' ? header?.methodToken : header?.descriptionToken) ?? '$';
      setPropertySetAttr(ctx.ws, mergedId, activeType, oursMeta.isTypeObject, setType, setName, attrName, rawToken, key);
    }
  } else if (compKey.startsWith('psetdef:')) {
    const owner = { id: mergedId, ifcType: activeType, isTypeObject: oursMeta.isTypeObject, seedTag: `${key}:${compKey}` };
    const theirsIds = isDelete ? [] : (theirsMeta?.definitions.get(compKey) ?? []);
    replaceDefinitions(ctx.ws, ctx.theirs, owner, oursMeta.definitions.get(compKey) ?? [], theirsIds);
  } else if (compKey === 'type-assignment') {
    detachFromEntityListRel(ctx.ws, mergedId, 'IFCRELDEFINESBYTYPE');
    if (!isDelete && theirsMeta?.typeRel) {
      const targetTypeId = ctx.canonicalToMergedId.get(theirsMeta.typeRel.typeKey);
      if (targetTypeId !== undefined) {
        attachSimpleRel(ctx.ws, 'IFCRELDEFINESBYTYPE', mergedId, targetTypeId, key, readRelMetaAttrs(ctx.theirs, theirsMeta.typeRel.relId));
      }
    }
  } else if (compKey === 'material') {
    detachFromEntityListRel(ctx.ws, mergedId, 'IFCRELASSOCIATESMATERIAL');
    if (!isDelete && theirsMeta?.materialRel) {
      attachSimpleRel(
        ctx.ws, 'IFCRELASSOCIATESMATERIAL', mergedId,
        ctx.copyFromTheirs(theirsMeta.materialRel.materialId, false), key,
        readRelMetaAttrs(ctx.theirs, theirsMeta.materialRel.relId),
      );
    }
  } else if (compKey.startsWith('classification:')) {
    const oldCls = oursMeta.classifications.get(compKey);
    if (oldCls) detachFromEntityListRel(ctx.ws, mergedId, 'IFCRELASSOCIATESCLASSIFICATION', (r) => r.id === oldCls.relId);
    if (!isDelete) {
      const newCls = theirsMeta?.classifications.get(compKey);
      if (newCls) {
        attachSimpleRel(
          ctx.ws, 'IFCRELASSOCIATESCLASSIFICATION', mergedId,
          ctx.copyFromTheirs(newCls.classRefId, false), `${key}:${newCls.label}`,
          readRelMetaAttrs(ctx.theirs, newCls.relId),
        );
      }
    }
  }
}
