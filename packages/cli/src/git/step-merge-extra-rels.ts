/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Three-way planning and materialization for model-level georeferencing
 * (`IfcMapConversion` / `IfcProjectedCRS`), representation contexts, records no
 * other comparison covers, indexed relation `Name`/`Description`, and
 * per-record unindexed `IfcRel*` relationships.
 */

import { createHash } from 'node:crypto';
import { snapshotOf, type MergeConflict, type MergePlan } from '@ifc-lite/merge';
import { GEOREF_TYPES } from './step-attachments.js';
import { canonicalSubgraphHash, type MutableStepRecord } from './step-graph.js';
import type { MergeResolveStrategy } from './step-merge-copy.js';
import { applyContexts, planContexts, type ContextPlan } from './step-merge-contexts.js';
import { planLooseRecords, type LooseRecordPlan } from './step-merge-loose.js';
import { applyIndexedRelAttrs, planIndexedRelAttrs, type IndexedRelAttrsPlan } from './step-merge-rel-attrs.js';
import type { MergeModelContext } from './step-merge-state.js';
import {
  applyUnindexedRels,
  INDEXED_REL_TYPES,
  planUnindexedRels,
  type UnindexedRelsPlan,
} from './step-merge-unindexed-rels.js';

export interface ExtraRelationsPlan {
  readonly takeTheirsGeoref: boolean;
  readonly georefConflicted: boolean;
  readonly unindexedRels: UnindexedRelsPlan;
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

/** Plan three-way merges and conflicts for georeferencing, unindexed `IfcRel*`, contexts, and loose records. */
export function planExtraRelationsAndGeoref(
  baseCtx: MergeModelContext,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
  plan: MergePlan,
  blockedTargets: ReadonlySet<string> = new Set(),
): ExtraRelationsPlan & { readonly rescuedDeleteKeys: ReadonlySet<string> } {
  const conflicts: MergeConflict[] = [];
  const projectKey = projectCanonicalKey(oursCtx);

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

  // 2. Per-record unindexed `IFCREL*` (plus `B7` non-entity classifications, `I1`, `I2`).
  const unindexedRels = planUnindexedRels(baseCtx, oursCtx, theirsCtx, plan, blockedTargets, projectKey);
  const manualRelKeys = new Set<string>(unindexedRels.manualKeys);
  conflicts.push(...unindexedRels.conflicts);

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
    unindexedRels,
    indexedRelAttrs,
    manualRelKeys,
    contexts,
    loose,
    conflicts,
    takenCount: unindexedRels.take.length + indexedRelAttrs.take.length + (takeTheirsGeoref ? 1 : 0) + contexts.take.size + loose.take.length,
    rescuedDeleteKeys: unindexedRels.rescuedDeleteKeys,
  };
}

/** Records the final clean-up must treat specially after {@link applyExtraRelationsAndGeoref}. */
export interface ExtraRelationsOutcome {
  readonly releasedContexts: ReadonlySet<number>;
  readonly retainedCopies: ReadonlySet<number>;
}

/** Apply planned model-level and per-record unindexed `IFCREL*` updates onto the merged STEP record map. */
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

  applyUnindexedRels(records, extraPlan.unindexedRels, resolve, copyFromTheirs, theirs.model.parsed.instances);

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
