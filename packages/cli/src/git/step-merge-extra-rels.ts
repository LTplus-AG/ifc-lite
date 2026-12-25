/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Three-way planning and materialization for model-level georeferencing
 * (`IfcMapConversion` / `IfcProjectedCRS`), representation contexts, records no
 * other comparison covers, and any `IfcRel*` relationship
 * types not handled at per-entity component granularity (such as
 * `IfcRelAssociatesDocument`, `IfcRelAssignsToGroup`,
 * `IfcRelConnectsPathElements`, `IfcRelSpaceBoundary`, etc.).
 *
 * Guarantees zero silent drops: one-sided edits from `theirs` are cleanly
 * adopted when endpoints survive; divergent edits on both branches (or edits
 * referencing a deleted entity) produce explicit conflicts instead of silently
 * exiting 0.
 */

import { createHash } from 'node:crypto';
import { snapshotOf, type MergeConflict, type MergePlan } from '@ifc-lite/merge';
import type { StepRecord } from '@ifc-lite/export';
import { GEOREF_TYPES } from './step-attachments.js';
import {
  canonicalSubgraphHash,
  collectForwardClosure,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  slotRefList,
  type MutableStepRecord,
} from './step-graph.js';
import { referencedEntityKeys } from './step-merge-conflict-guards.js';
import type { MergeResolveStrategy } from './step-merge-copy.js';
import { applyContexts, planContexts, type ContextPlan } from './step-merge-contexts.js';
import { planLooseRecords, type LooseRecordPlan } from './step-merge-loose.js';
import { applyIndexedRelAttrs, planIndexedRelAttrs, type IndexedRelAttrsPlan } from './step-merge-rel-attrs.js';
import type { MergeModelContext } from './step-merge-state.js';

const INDEXED_REL_TYPES = new Set([
  'IFCRELDEFINESBYPROPERTIES',
  'IFCRELDEFINESBYTYPE',
  'IFCRELASSOCIATESMATERIAL',
  'IFCRELASSOCIATESCLASSIFICATION',
  'IFCRELCONTAINEDINSPATIALSTRUCTURE',
  'IFCRELAGGREGATES',
  'IFCRELNESTS',
  'IFCRELVOIDSELEMENT',
  'IFCRELPROJECTSELEMENT',
  'IFCRELFILLSELEMENT',
]);

export interface ExtraRelationsPlan {
  readonly takeTheirsGeoref: boolean;
  readonly georefConflicted: boolean;
  readonly takeTheirsRelTypes: ReadonlySet<string>;
  readonly conflictedRelTypes: ReadonlySet<string>;
  readonly indexedRelAttrs: IndexedRelAttrsPlan;
  /** Relation conflicts that `--resolve theirs` cannot apply without resurrecting deleted elements. */
  readonly manualRelKeys: ReadonlySet<string>;
  readonly contexts: ContextPlan;
  readonly loose: LooseRecordPlan;
  readonly conflicts: readonly MergeConflict[];
  /** Changes taken from theirs without a conflict. */
  readonly takenCount: number;
}

function projectCanonicalKey(ctx: MergeModelContext): string {
  for (const [key, meta] of ctx.metaByKey) {
    if (meta.ifcType === 'IfcProject') return key;
  }
  return 'IfcProject';
}

/** Canonical, `#id`-independent signature of a set of georeference records. */
function georefSignature(ctx: MergeModelContext): { hash: string; count: number } {
  const { anchors } = ctx;
  const sigs: string[] = [];
  for (const record of ctx.model.parsed.instances.values()) {
    if (!GEOREF_TYPES.has(record.type)) continue;
    sigs.push(canonicalSubgraphHash([record.id], ctx.model.parsed, anchors, ctx.attachments));
  }
  sigs.sort();
  return {
    hash: sigs.length === 0 ? '' : `sha256:${createHash('sha256').update(sigs.join('\n')).digest('hex')}`,
    count: sigs.length,
  };
}

/**
 * Canonical, `#id`-independent signature of one unindexed `IFCREL*` record.
 * Ignores slot 0 (`GlobalId`) and slot 1 (`OwnerHistory`) so re-exported
 * relationships with unchanged endpoints and attributes fold cleanly.
 */
function canonicalRelRecordSignature(record: StepRecord, ctx: MergeModelContext, anchors: ReadonlyMap<number, string>): string {
  const slots = parseStepRecordSlots(record);
  const payload = slots.slice(2).map((slot) => {
    const refs = refsInStepText(slot);
    if (refs.length === 0) return normalizeStepToken(slot);
    // Hash each referenced subgraph anchored at comparable entity keys.
    const refHashes = refs.map((id) => {
      const anchor = anchors.get(id);
      if (anchor !== undefined) return `@anchor:${anchor}`;
      return canonicalSubgraphHash([id], ctx.model.parsed, anchors, ctx.attachments);
    });
    // Sort ref hashes inside SET slots `(#a,#b)` so member reordering is not a false diff.
    const trimmed = normalizeStepToken(slot);
    const isList = trimmed.startsWith('(') && trimmed.endsWith(')');
    return isList ? `SET(${[...refHashes].sort().join(',')})` : refHashes.join(',');
  });
  return `${record.type}(${payload.join('|')})`;
}

/** True when an `IFCREL*` record is NOT covered by per-entity relation indexing (includes `B7`: classifications on property sets). */
function isUnindexedRelRecord(record: Pick<StepRecord, 'id' | 'type' | 'body'>, ctx: MergeModelContext): boolean {
  if (!record.type.startsWith('IFCREL')) return false;
  if (!INDEXED_REL_TYPES.has(record.type)) return true;
  if (record.type === 'IFCRELASSOCIATESCLASSIFICATION') {
    const slots = parseStepRecordSlots(record);
    const objIds = slotRefList(slots[4] ?? '') ?? [];
    return objIds.some((id) => !ctx.keyByExpressId.has(id));
  }
  return false;
}

function unindexedRelSignature(
  ctx: MergeModelContext,
  relType: string,
  anchors: ReadonlyMap<number, string>,
): { hash: string; count: number; referencedKeys: Set<string> } {
  const sigs: string[] = [];
  const seedRefs: number[] = [];
  for (const record of ctx.model.parsed.instances.values()) {
    if (record.type !== relType || !isUnindexedRelRecord(record, ctx)) continue;
    sigs.push(canonicalRelRecordSignature(record, ctx, anchors));
    const slots = parseStepRecordSlots(record);
    for (let i = 2; i < slots.length; i++) seedRefs.push(...refsInStepText(slots[i]));
  }
  const referencedKeys = new Set<string>();
  const instances = ctx.model.parsed.instances;
  for (const refId of collectForwardClosure(seedRefs, instances, { maxNodes: instances.size + 1 })) {
    const key = ctx.keyByExpressId.get(refId);
    if (key !== undefined) referencedKeys.add(key);
  }
  sigs.sort();
  return {
    hash: sigs.length === 0 ? '' : `sha256:${createHash('sha256').update(sigs.join('\n')).digest('hex')}`,
    count: sigs.length,
    referencedKeys,
  };
}

/** Plan three-way merges and conflicts for georeferencing and all unindexed `IfcRel*` types. */
export function planExtraRelationsAndGeoref(
  baseCtx: MergeModelContext,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
  plan: MergePlan,
  blockedTargets: ReadonlySet<string> = new Set(),
): ExtraRelationsPlan & { readonly rescuedDeleteKeys: ReadonlySet<string> } {
  const conflicts: MergeConflict[] = [];
  const projectKey = projectCanonicalKey(oursCtx);
  const rescuedDeleteKeys = new Set<string>();

  // 1. Georeferencing (`IfcMapConversion` / `IfcProjectedCRS`).
  const bGeo = georefSignature(baseCtx);
  const oGeo = georefSignature(oursCtx);
  const tGeo = georefSignature(theirsCtx);
  let takeTheirsGeoref = false;
  let georefConflicted = false;
  if (tGeo.hash !== bGeo.hash && oGeo.hash !== tGeo.hash) {
    if (oGeo.hash === bGeo.hash) {
      takeTheirsGeoref = true;
    } else {
      georefConflicted = true;
      conflicts.push({
        kind: 'concurrent-edit',
        path: projectKey,
        componentKey: 'georef',
        base: snapshotOf({ display: `${bGeo.count} georef record(s)` }),
        ours: snapshotOf({ display: `${oGeo.count} georef record(s)` }),
        theirs: snapshotOf({ display: `${tGeo.count} georef record(s)` }),
      });
    }
  }

  // 2. Every unindexed `IFCREL*` type (plus `B7` non-entity classifications) across base, ours, or theirs.
  const relTypes = new Set<string>();
  for (const ctx of [baseCtx, oursCtx, theirsCtx]) {
    for (const record of ctx.model.parsed.instances.values()) {
      if (isUnindexedRelRecord(record, ctx)) relTypes.add(record.type);
    }
  }

  const deletedInOurs = new Set<string>();
  for (const [key, entity] of oursCtx.state) {
    if (entity.deleted && baseCtx.state.has(key)) deletedInOurs.add(key);
  }
  const deletedByTheirs = new Set<string>();
  for (const op of plan.autoOps) {
    if (op.op === 'tombstone-entity') deletedByTheirs.add(op.path);
  }
  const allTheirsDeleted = new Set<string>(deletedByTheirs);
  for (const [key, entity] of theirsCtx.state) {
    if (entity.deleted && baseCtx.state.has(key)) allTheirsDeleted.add(key);
  }
  const resurrectedOnResolveTheirs = new Set<string>();
  for (const conflict of plan.conflicts) {
    if (conflict.kind === 'delete-vs-modify' && conflict.componentKey === undefined) {
      resurrectedOnResolveTheirs.add(conflict.path);
    }
  }

  const takeTheirsRelTypes = new Set<string>();
  const conflictedRelTypes = new Set<string>();
  const manualRelKeys = new Set<string>();

  for (const relType of [...relTypes].sort()) {
    const bSig = unindexedRelSignature(baseCtx, relType, baseCtx.anchors);
    const oSig = unindexedRelSignature(oursCtx, relType, oursCtx.anchors);
    const tSig = unindexedRelSignature(theirsCtx, relType, theirsCtx.anchors);
    // Fix B4: symmetry — if `ours` added/edited `relType` referencing an entity `theirs` deletes,
    // rescue the entity (and its deleted parent chain) and emit a conflict instead of silently dropping both!
    if (oSig.hash !== bSig.hash) {
      const hitByTheirsDelete = [...oSig.referencedKeys].filter((k) => allTheirsDeleted.has(k));
      if (hitByTheirsDelete.length > 0) {
        const rescueWalk = [...hitByTheirsDelete];
        while (rescueWalk.length > 0) {
          const cur = rescueWalk.pop()!;
          if (rescuedDeleteKeys.has(cur)) continue;
          rescuedDeleteKeys.add(cur);
          for (const parent of referencedEntityKeys(cur, oursCtx)) {
            if (allTheirsDeleted.has(parent)) rescueWalk.push(parent);
          }
        }
        const componentKey = `rel:${relType}`;
        conflicts.push({
          kind: 'modify-vs-delete',
          path: hitByTheirsDelete[0],
          componentKey,
          base: snapshotOf({ display: `${bSig.count} ${relType} record(s)` }),
          ours: snapshotOf({ display: `${oSig.count} ${relType} record(s)` }),
          theirs: snapshotOf({ display: `${tSig.count} ${relType} record(s) (deleted target)` }),
        });
        continue;
      }
    }
    if (tSig.hash === bSig.hash || oSig.hash === tSig.hash) continue;

    // Fix A2c: relations referencing blocked additions (`blockedTargets`) must NOT be auto-taken!
    const referencesUnavailable = [...tSig.referencedKeys].some(
      (key) => deletedInOurs.has(key) || blockedTargets.has(key) || deletedByTheirs.has(key),
    );
    if (oSig.hash === bSig.hash && !referencesUnavailable) {
      takeTheirsRelTypes.add(relType);
    } else {
      const componentKey = `rel:${relType}`;
      const blocksResolveTheirs = [...tSig.referencedKeys].some(
        (key) => deletedByTheirs.has(key) || (deletedInOurs.has(key) && !resurrectedOnResolveTheirs.has(key)),
      );
      if (blocksResolveTheirs) manualRelKeys.add(componentKey);
      else conflictedRelTypes.add(relType);
      conflicts.push({
        kind: 'concurrent-edit',
        path: projectKey,
        componentKey,
        base: snapshotOf({ display: `${bSig.count} ${relType} record(s)` }),
        ours: snapshotOf({ display: `${oSig.count} ${relType} record(s)` }),
        theirs: snapshotOf({ display: `${tSig.count} ${relType} record(s)` }),
      });
    }
  }

  // 2b. Compare Name & Description (slots 2 & 3) on all indexed `IFCREL*` types.
  const indexedRelAttrs = planIndexedRelAttrs(baseCtx, oursCtx, theirsCtx, INDEXED_REL_TYPES, projectKey);
  for (const key of indexedRelAttrs.manualKeys) manualRelKeys.add(key);
  conflicts.push(...indexedRelAttrs.conflicts);

  // 3. Representation contexts, then every record no comparison above covers.
  const contexts = planContexts(baseCtx, oursCtx, theirsCtx, projectKey);
  const loose = planLooseRecords(baseCtx, oursCtx, theirsCtx, projectKey, blockedTargets);
  conflicts.push(...contexts.conflicts, ...loose.conflicts);

  return {
    takeTheirsGeoref,
    georefConflicted,
    takeTheirsRelTypes,
    conflictedRelTypes,
    indexedRelAttrs,
    manualRelKeys,
    contexts,
    loose,
    conflicts,
    takenCount: takeTheirsRelTypes.size + indexedRelAttrs.take.length + (takeTheirsGeoref ? 1 : 0) + contexts.take.size + loose.take.length,
    rescuedDeleteKeys,
  };
}

/** Records the final clean-up must treat specially after {@link applyExtraRelationsAndGeoref}. */
export interface ExtraRelationsOutcome {
  readonly releasedContexts: ReadonlySet<number>;
  readonly retainedCopies: ReadonlySet<number>;
}

/** Apply planned model-level and unindexed `IFCREL*` replacements onto the merged STEP record map. */
export function applyExtraRelationsAndGeoref(
  records: Map<number, MutableStepRecord>,
  ours: MergeModelContext,
  theirs: MergeModelContext,
  extraPlan: ExtraRelationsPlan | undefined,
  resolve: MergeResolveStrategy | undefined,
  copyFromTheirs: (theirsRootId: number, freshRoot?: boolean) => number,
  mergedAnchors?: ReadonlyMap<number, string>,
): ExtraRelationsOutcome {
  const retainedCopies = new Set<number>();
  if (!extraPlan) return { releasedContexts: new Set(), retainedCopies };

  const contextKeys = [...extraPlan.contexts.take, ...(resolve === 'theirs' ? extraPlan.contexts.conflicted : [])];
  const releasedContexts = applyContexts(records, ours, theirs, contextKeys, copyFromTheirs);
  for (const { oursIds, theirsIds } of [...extraPlan.loose.take, ...(resolve === 'theirs' ? extraPlan.loose.conflicted : [])]) {
    for (const id of oursIds) records.delete(id);
    for (const id of theirsIds) retainedCopies.add(copyFromTheirs(id, false));
  }

  const shouldTakeGeoref = extraPlan.takeTheirsGeoref || (resolve === 'theirs' && extraPlan.georefConflicted);
  if (shouldTakeGeoref) {
    for (const [id, rec] of records) {
      if (GEOREF_TYPES.has(rec.type)) records.delete(id);
    }
    for (const rec of theirs.model.parsed.instances.values()) {
      if (GEOREF_TYPES.has(rec.type)) copyFromTheirs(rec.id, false);
    }
  }

  const relTypesToTake = new Set<string>(extraPlan.takeTheirsRelTypes);
  if (resolve === 'theirs') {
    for (const relType of extraPlan.conflictedRelTypes) relTypesToTake.add(relType);
  }

  for (const relType of relTypesToTake) {
    for (const [id, rec] of records) {
      if (rec.type === relType && isUnindexedRelRecord(rec, ours)) records.delete(id);
    }
    for (const rec of theirs.model.parsed.instances.values()) {
      if (rec.type === relType && isUnindexedRelRecord(rec, theirs)) copyFromTheirs(rec.id, false);
    }
  }

  applyIndexedRelAttrs(
    records,
    [
      ...extraPlan.indexedRelAttrs.take,
      ...(resolve === 'theirs' ? extraPlan.indexedRelAttrs.conflicted : []),
    ],
    mergedAnchors,
  );
  return { releasedContexts, retainedCopies };
}
