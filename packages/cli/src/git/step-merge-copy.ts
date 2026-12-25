/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Subgraph copier, in-place placement updater, and conflict-resolution op
 * expander for STEP three-way merge.
 *
 * - Copies STEP records, their forward closures and everything attached to them
 *   (see `step-attachments.ts`) from `theirs` into `ours`'s working record map
 *   while reusing shared contexts, placements, entities, and owner histories.
 * - Remaps dangling `#id`s in `theirs` to fresh unoccupied IDs so they never
 *   silently re-bind onto an unrelated record in `ours`.
 * - Updates existing placements in place when unshared so child elements whose
 *   `PlacementRelTo` points at a moved parent storey or wall move with it.
 */

import type { MergeConflict, MergeOp } from '@ifc-lite/merge';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import { GitIfcLimitError, MAX_STEP_GRAPH_NODES } from './errors.js';
import { attachmentTargets } from './step-attachments.js';
import {
  formatRefList,
  parseStepRecordSlots,
  rewriteStepRefs,
  slotRefId,
  slotRefList,
  type MutableStepRecord,
} from './step-graph.js';
import { entitiesDeletedWith, featuresRehostedByTheirs } from './step-merge-conflicts.js';
import type { MergeModelContext } from './step-merge-state.js';

export type MergeResolveStrategy = 'ours' | 'theirs';

/** Conflicts on the model as a whole; `applyExtraRelationsAndGeoref` settles them. */
const MODEL_LEVEL_KEY = /^(?:child:|rel:|rel-attr:|context:|records:|attached:|georef$)/;

/** Convert conflicts into additional ops when `--resolve theirs` is requested. */
export function expandConflictOps(
  conflicts: readonly MergeConflict[],
  ours: MergeModelContext,
  theirs: MergeModelContext,
  resolve?: MergeResolveStrategy,
): MergeOp[] {
  if (resolve !== 'theirs') return [];
  const extra: MergeOp[] = [];
  for (const conflict of conflicts) {
    if (conflict.kind === 'modify-vs-delete') {
      const deleted = entitiesDeletedWith(conflict, ours, theirs);
      for (const path of deleted) extra.push({ op: 'tombstone-entity', path });
      for (const path of featuresRehostedByTheirs(deleted, ours, theirs)) {
        const entity = theirs.state.get(path)!;
        for (const [name, target] of entity.inherits) {
          if (name === 'voidsHost' || name === 'projectsHost') extra.push({ op: 'set-inherit', path, name, target });
        }
        const placement = entity.components.get('placement');
        if (placement) extra.push({ op: 'set-component', path, componentKey: 'placement', attributes: placement });
      }
      continue;
    }
    if (conflict.kind === 'delete-vs-modify') {
      const entity = theirs.state.get(conflict.path);
      if (!entity) continue;
      extra.push({ op: 'resurrect-entity', path: conflict.path });
      for (const [key, attrs] of entity.components) {
        extra.push({ op: 'set-component', path: conflict.path, componentKey: key, attributes: attrs });
      }
      for (const [role, target] of entity.inherits) {
        extra.push({ op: 'set-inherit', path: conflict.path, name: role, target });
      }
      continue;
    }
    const key = conflict.componentKey;
    if (!key) continue;
    if (key.startsWith('inherit:')) {
      const role = key.slice('inherit:'.length);
      const target = theirs.state.get(conflict.path)?.inherits.get(role);
      if (target !== undefined) extra.push({ op: 'set-inherit', path: conflict.path, name: role, target });
      else extra.push({ op: 'remove-inherit', path: conflict.path, name: role });
    } else if (!MODEL_LEVEL_KEY.test(key)) {
      const attrs = theirs.state.get(conflict.path)?.components.get(key);
      if (attrs !== undefined) {
        extra.push({ op: 'set-component', path: conflict.path, componentKey: key, attributes: attrs });
      } else {
        extra.push({ op: 'tombstone-component', path: conflict.path, componentKey: key, attributes: {} });
      }
    }
  }
  return extra;
}

export interface TheirsSubgraphCopier {
  readonly theirsToMerged: Map<number, number>;
  /** Copies of records that point at a copied record (styles, colour maps, material properties, ...). */
  readonly attachedCopies: ReadonlySet<number>;
  /** Add copied records to the lists (layers) they belong to in theirs. Call once, after all copying. */
  joinCopiedLists(): void;
  copyFromTheirs(theirsRootId: number, freshRoot?: boolean): number;
  /**
   * Update an existing entity's placement from `theirs` while keeping child
   * `PlacementRelTo` chains attached. Returns the merged placement record ID.
   */
  updatePlacementFromTheirs(
    oursEntityId: number,
    oursPlacementId: number | null,
    theirsPlacementId: number,
  ): number;
}

/** Check whether any entity other than `ownerEntityId` uses `placementId` as its own `ObjectPlacement`. */
function isPlacementSharedAsObjectPlacement(
  records: ReadonlyMap<number, MutableStepRecord>,
  placementId: number,
  ownerEntityId: number,
): boolean {
  for (const record of records.values()) {
    if (record.id === ownerEntityId || record.type === 'IFCLOCALPLACEMENT') continue;
    const attrNames = getAttributeNamesAcrossSchemas(record.type);
    const pIdx = attrNames.indexOf('ObjectPlacement');
    if (pIdx < 0) continue;
    const slots = parseStepRecordSlots(record);
    if (pIdx < slots.length && slotRefId(slots[pIdx]) === placementId) return true;
  }
  return false;
}

/** Build a memoized, budget-guarded copier from `theirs` into `records`. */
export function createTheirsSubgraphCopier(
  ours: MergeModelContext,
  theirs: MergeModelContext,
  records: Map<number, MutableStepRecord>,
  allocateId: () => number,
): TheirsSubgraphCopier {
  const theirsToMerged = new Map<number, number>();
  // Keep dangling references in `theirs` mapped to fresh unoccupied IDs so they
  // can never silently bind onto an existing unrelated record in `ours`.
  const danglingRemap = new Map<number, number>();

  for (const [key, oursId] of ours.expressIdByKey) {
    const theirsId = theirs.expressIdByKey.get(key);
    if (theirsId !== undefined) theirsToMerged.set(theirsId, oursId);
    const oursPlacement = ours.metaByKey.get(key)?.placementId;
    const theirsPlacement = theirs.metaByKey.get(key)?.placementId;
    if (oursPlacement !== null && oursPlacement !== undefined && theirsPlacement !== null && theirsPlacement !== undefined) {
      theirsToMerged.set(theirsPlacement, oursPlacement);
    }
  }
  for (const [ctxKey, theirsCtxId] of theirs.contextIndex) {
    const oursCtxId = ours.contextIndex.get(ctxKey);
    if (oursCtxId !== undefined) theirsToMerged.set(theirsCtxId, oursCtxId);
  }
  if (theirs.primaryOwnerHistoryId !== null && ours.primaryOwnerHistoryId !== null) {
    theirsToMerged.set(theirs.primaryOwnerHistoryId, ours.primaryOwnerHistoryId);
  }

  const attachedCopies = new Set<number>();
  /** `theirs` list attachment (a layer) -> copied records that belong to it. */
  const pendingMembers = new Map<number, number[]>();
  const mergedLists = new Map<string, number>();

  const copyFromTheirs = (theirsRootId: number, freshRoot = false): number => {
    const localOverride = new Map<number, number>();
    const toEmit: Array<{ theirsId: number; targetId: number }> = [];

    const emit = (theirsId: number, fresh: boolean): number => {
      if (toEmit.length >= MAX_STEP_GRAPH_NODES) {
        throw new GitIfcLimitError(
          'graph-budget',
          `STEP subgraph copy exceeded ${MAX_STEP_GRAPH_NODES} records.`,
        );
      }
      const assigned = allocateId();
      if (fresh) localOverride.set(theirsId, assigned);
      else theirsToMerged.set(theirsId, assigned);
      toEmit.push({ theirsId, targetId: assigned });
      return assigned;
    };

    const resolveRef = (theirsId: number, isRoot: boolean): number => {
      const fresh = isRoot && freshRoot;
      if (!fresh) {
        const known = localOverride.get(theirsId) ?? theirsToMerged.get(theirsId);
        if (known !== undefined) return known;
      }
      if (!theirs.model.parsed.instances.has(theirsId)) {
        let unusedId = danglingRemap.get(theirsId);
        if (unusedId === undefined) {
          unusedId = allocateId();
          danglingRemap.set(theirsId, unusedId);
        }
        return unusedId;
      }
      return emit(theirsId, fresh);
    };

    const rootTargetId = resolveRef(theirsRootId, true);
    for (let i = 0; i < toEmit.length; i++) {
      const { theirsId, targetId } = toEmit[i];
      const src = theirs.model.parsed.instances.get(theirsId);
      if (!src) continue;
      const rewrittenBody = rewriteStepRefs(src.body, (refId) => `#${resolveRef(refId, false)}`);
      records.set(targetId, { id: targetId, type: src.type, body: rewrittenBody });

      // Bring along what points at the copied record. A fresh root is a second
      // copy, so it gets its own attachments.
      const freshTarget = i === 0 && freshRoot;
      for (const attachmentId of theirs.attachments.get(theirsId) ?? []) {
        if (localOverride.has(attachmentId) || (!freshTarget && theirsToMerged.has(attachmentId))) continue;
        attachedCopies.add(emit(attachmentId, freshTarget));
      }
      for (const listId of theirs.attachments.listsByMember.get(theirsId) ?? []) {
        const members = pendingMembers.get(listId);
        if (members) members.push(targetId);
        else pendingMembers.set(listId, [targetId]);
      }
    }
    return rootTargetId;
  };

  const joinCopiedLists = (): void => {
    // Copying a list's own attributes may copy further members, hence the loop.
    while (pendingMembers.size > 0) {
      const [listId, added] = pendingMembers.entries().next().value!;
      pendingMembers.delete(listId);
      const source = theirs.model.parsed.instances.get(listId);
      const signature = theirs.attachments.signatureByList.get(listId);
      const slot = source && attachmentTargets(source)?.slotIndex;
      if (!source || signature === undefined || slot === undefined) continue;
      const target = records.get(mergedLists.get(signature) ?? ours.attachments.listBySignature.get(signature) ?? -1);
      if (target) {
        const slots = parseStepRecordSlots(target);
        slots[slot] = formatRefList([...new Set([...(slotRefList(slots[slot]) ?? []), ...added])]);
        target.body = slots.join(',');
        continue;
      }
      const id = allocateId();
      mergedLists.set(signature, id);
      attachedCopies.add(id);
      const slots = parseStepRecordSlots(source).map((text, index) =>
        index === slot ? formatRefList([...new Set(added)]) : rewriteStepRefs(text, (ref) => `#${copyFromTheirs(ref, false)}`));
      records.set(id, { id, type: source.type, body: slots.join(',') });
    }
  };

  const updatePlacementFromTheirs = (
    oursEntityId: number,
    oursPlacementId: number | null,
    theirsPlacementId: number,
  ): number => {
    const theirsPlc = theirs.model.parsed.instances.get(theirsPlacementId);
    if (!theirsPlc) return copyFromTheirs(theirsPlacementId, true);

    const canUpdateInPlace =
      oursPlacementId !== null &&
      records.has(oursPlacementId) &&
      !isPlacementSharedAsObjectPlacement(records, oursPlacementId, oursEntityId);

    if (canUpdateInPlace && theirsPlc.type === 'IFCLOCALPLACEMENT') {
      const slots = parseStepRecordSlots(theirsPlc);
      const nextSlots = slots.map((slot, idx) => {
        const refId = slotRefId(slot);
        if (refId === null) return slot;
        // Slot 0 is PlacementRelTo (map to existing parent placement); slot 1 is RelativePlacement (copy fresh).
        return `#${copyFromTheirs(refId, idx === 1)}`;
      });
      const target = records.get(oursPlacementId)!;
      target.type = theirsPlc.type;
      target.body = nextSlots.join(',');
      theirsToMerged.set(theirsPlacementId, oursPlacementId);
      return oursPlacementId;
    }

    if (oursPlacementId === null) {
      const alreadyCopied = theirsToMerged.get(theirsPlacementId);
      if (alreadyCopied !== undefined && records.has(alreadyCopied)) return alreadyCopied;
    }

    const newPlacementId = copyFromTheirs(theirsPlacementId, true);
    theirsToMerged.set(theirsPlacementId, newPlacementId);
    return newPlacementId;
  };

  return { theirsToMerged, attachedCopies, copyFromTheirs, joinCopiedLists, updatePlacementFromTheirs };
}
