/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-record three-way planning and materialization for unindexed `IfcRel*`
 * relationship types (`IfcRelAssociatesDocument`, `IfcRelAssignsToGroup`,
 * `IfcRelConnectsPathElements`, `IfcRelSpaceBoundary`, classifications on
 * property sets, etc.).
 *
 * Matching per relation record (by `GlobalId` when unique within its type, else
 * by canonical `#id`-free content signature) ensures that:
 *   - Independent additions/edits on two branches (e.g. `ours` adds a document
 *     to C, `theirs` adds a document to B) merge cleanly with zero conflict (`I2`).
 *   - Editing one group conflicts only on that group while undisputed edits to
 *     other groups of the same type still carry over cleanly (`I2`).
 *   - Deleting an entity referenced by `ours` conflicts only on the affected
 *     relation, and `--resolve theirs` keeps `ours`'s surviving endpoints (`I1`).
 */

import { snapshotOf, type MergeConflict, type MergePlan } from '@ifc-lite/merge';
import type { StepRecord } from '@ifc-lite/export';
import {
  canonicalSubgraphHash,
  collectForwardClosure,
  decodeSlotString,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  slotRefList,
  type MutableStepRecord,
} from './step-graph.js';
import { referencedEntityKeys } from './step-merge-conflict-guards.js';
import type { MergeResolveStrategy } from './step-merge-copy.js';
import type { MergeModelContext } from './step-merge-state.js';

export const INDEXED_REL_TYPES: ReadonlySet<string> = new Set([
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

export interface UnindexedRelChange {
  readonly oursIds: readonly number[];
  readonly theirsIds: readonly number[];
}

export interface UnindexedRelsPlan {
  readonly take: readonly UnindexedRelChange[];
  readonly conflicted: readonly UnindexedRelChange[];
  readonly manualKeys: ReadonlySet<string>;
  readonly conflicts: readonly MergeConflict[];
  readonly rescuedDeleteKeys: ReadonlySet<string>;
}

interface UnindexedRelEntry {
  readonly id: number;
  readonly relType: string;
  readonly key: string;
  readonly shortId: string;
  readonly sig: string;
  readonly referencedKeys: Set<string>;
}

/** True when an `IFCREL*` record is NOT covered by per-entity relation indexing (includes `B7`: classifications on property sets). */
export function isUnindexedRelRecord(record: Pick<StepRecord, 'id' | 'type' | 'body'>, ctx: MergeModelContext): boolean {
  if (!record.type.startsWith('IFCREL')) return false;
  if (!INDEXED_REL_TYPES.has(record.type)) return true;
  if (record.type === 'IFCRELASSOCIATESCLASSIFICATION') {
    const slots = parseStepRecordSlots(record);
    const objIds = slotRefList(slots[4] ?? '') ?? [];
    return objIds.some((id) => !ctx.keyByExpressId.has(id));
  }
  return false;
}

function canonicalRelRecordSignature(record: StepRecord, ctx: MergeModelContext): string {
  const slots = parseStepRecordSlots(record);
  const payload = slots.slice(2).map((slot) => {
    const refs = refsInStepText(slot);
    if (refs.length === 0) return normalizeStepToken(slot);
    const refHashes = refs.map((id) => {
      const anchor = ctx.anchors.get(id);
      if (anchor !== undefined) return `@anchor:${anchor}`;
      return canonicalSubgraphHash([id], ctx.model.parsed, ctx.anchors, ctx.attachments);
    });
    const trimmed = normalizeStepToken(slot);
    return trimmed.startsWith('(') && trimmed.endsWith(')') ? `SET(${[...refHashes].sort().join(',')})` : refHashes.join(',');
  });
  return `${record.type}(${payload.join('|')})`;
}

function indexUnindexedRelEntries(ctx: MergeModelContext): Map<string, UnindexedRelEntry[]> {
  const instances = ctx.model.parsed.instances;
  const raw: Array<{ rec: StepRecord; guid: string | null }> = [];
  const guidCounts = new Map<string, number>();

  for (const rec of instances.values()) {
    if (!isUnindexedRelRecord(rec, ctx)) continue;
    const slots = parseStepRecordSlots(rec);
    const g = decodeSlotString(slots[0] ?? '');
    const guid = g && g.length > 0 ? g : null;
    if (guid) {
      const gk = `${rec.type}\0${guid}`;
      guidCounts.set(gk, (guidCounts.get(gk) ?? 0) + 1);
    }
    raw.push({ rec, guid });
  }

  const byKey = new Map<string, UnindexedRelEntry[]>();
  for (const { rec, guid } of raw) {
    const sig = canonicalRelRecordSignature(rec, ctx);
    const uniqueGuid = guid !== null && guidCounts.get(`${rec.type}\0${guid}`) === 1;
    const key = uniqueGuid ? `guid:${rec.type}:${guid}` : `sig:${rec.type}:${sig}`;
    const shortId = uniqueGuid ? guid : '';
    const slots = parseStepRecordSlots(rec);
    const seedRefs: number[] = [];
    for (let i = 2; i < slots.length; i++) seedRefs.push(...refsInStepText(slots[i]));
    const referencedKeys = new Set<string>();
    for (const refId of collectForwardClosure(seedRefs, instances, { maxNodes: instances.size + 1 })) {
      const ek = ctx.keyByExpressId.get(refId);
      if (ek !== undefined) referencedKeys.add(ek);
    }
    const entry: UnindexedRelEntry = { id: rec.id, relType: rec.type, key, shortId, sig, referencedKeys };
    const list = byKey.get(key);
    if (list) list.push(entry);
    else byKey.set(key, [entry]);
  }
  return byKey;
}

/** Plan per-record three-way carry-over and conflicts for every unindexed `IFCREL*` record (`I1`, `I2`). */
export function planUnindexedRels(
  baseCtx: MergeModelContext,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
  plan: MergePlan,
  blockedTargets: ReadonlySet<string>,
  projectKey: string,
): UnindexedRelsPlan {
  const bMap = indexUnindexedRelEntries(baseCtx);
  const oMap = indexUnindexedRelEntries(oursCtx);
  const tMap = indexUnindexedRelEntries(theirsCtx);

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

  const take: UnindexedRelChange[] = [];
  const conflicted: UnindexedRelChange[] = [];
  const manualKeys = new Set<string>();
  const conflicts: MergeConflict[] = [];
  const rescuedDeleteKeys = new Set<string>();

  const sigOf = (list: readonly UnindexedRelEntry[] | undefined) =>
    (list ?? []).map((e) => e.sig).sort().join('\n');
  const refsOf = (list: readonly UnindexedRelEntry[] | undefined) => {
    const out = new Set<string>();
    for (const e of list ?? []) for (const k of e.referencedKeys) out.add(k);
    return out;
  };

  for (const key of [...new Set([...bMap.keys(), ...oMap.keys(), ...tMap.keys()])].sort()) {
    const [bList, oList, tList] = [bMap.get(key), oMap.get(key), tMap.get(key)];
    const sample = (tList ?? oList ?? bList)![0];
    const [bSig, oSig, tSig] = [sigOf(bList), sigOf(oList), sigOf(tList)];
    const componentKey = sample.shortId ? `rel:${sample.relType}:${sample.shortId}` : `rel:${sample.relType}`;
    const labelSuffix = sample.shortId ? ` (${sample.shortId})` : '';

    // Symmetry (`B4`, `I1`): if `ours` added/edited this relation referencing an entity `theirs` deletes,
    // rescue the entity + its deleted parent chain and report a conflict on this specific relation.
    if (oSig !== bSig) {
      const hitByTheirsDelete = [...refsOf(oList)].filter((k) => allTheirsDeleted.has(k));
      if (hitByTheirsDelete.length > 0) {
        const walk = [...hitByTheirsDelete];
        while (walk.length > 0) {
          const cur = walk.pop()!;
          if (rescuedDeleteKeys.has(cur)) continue;
          rescuedDeleteKeys.add(cur);
          for (const parent of referencedEntityKeys(cur, oursCtx)) {
            if (allTheirsDeleted.has(parent)) walk.push(parent);
          }
        }
        // If `theirs` still carries its own surviving version of this same relation (e.g. `g5` group),
        // `--resolve theirs` replaces ours with theirs; if `theirs` has no version (e.g. `R3`/`g4`/`c3`),
        // `scrubDeletedFromRelations` strips deleted endpoints from `ours`'s relation cleanly.
        if (tList && tList.length > 0) {
          conflicted.push({ oursIds: (oList ?? []).map((e) => e.id), theirsIds: tList.map((e) => e.id) });
        }
        for (const deletedTarget of hitByTheirsDelete) {
          conflicts.push({
            kind: 'modify-vs-delete',
            path: deletedTarget,
            componentKey,
            base: snapshotOf({ display: `${bList?.length ?? 0} ${sample.relType}${labelSuffix}` }),
            ours: snapshotOf({ display: `${oList?.length ?? 0} ${sample.relType}${labelSuffix}` }),
            theirs: snapshotOf({ display: `${tList?.length ?? 0} ${sample.relType} (deleted target)` }),
          });
        }
        continue;
      }
    }

    if (tSig === bSig || oSig === tSig) continue;

    const theirsRefs = refsOf(tList);
    const referencesUnavailable = [...theirsRefs].some(
      (k) => deletedInOurs.has(k) || blockedTargets.has(k) || deletedByTheirs.has(k),
    );
    const change: UnindexedRelChange = {
      oursIds: (oList ?? []).map((e) => e.id),
      theirsIds: (tList ?? []).map((e) => e.id),
    };
    if (oSig === bSig && !referencesUnavailable) {
      take.push(change);
    } else {
      const blocksResolveTheirs = [...theirsRefs].some(
        (k) => deletedByTheirs.has(k) || (deletedInOurs.has(k) && !resurrectedOnResolveTheirs.has(k)),
      );
      if (blocksResolveTheirs) manualKeys.add(componentKey);
      else conflicted.push(change);
      conflicts.push({
        kind: 'concurrent-edit',
        path: projectKey,
        componentKey,
        base: snapshotOf({ display: `${bList?.length ?? 0} ${sample.relType}${labelSuffix}` }),
        ours: snapshotOf({ display: `${oList?.length ?? 0} ${sample.relType}${labelSuffix}` }),
        theirs: snapshotOf({ display: `${tList?.length ?? 0} ${sample.relType}${labelSuffix}` }),
      });
    }
  }

  return { take, conflicted, manualKeys, conflicts, rescuedDeleteKeys };
}

/** Apply planned per-record unindexed `IFCREL*` changes onto the merged STEP record map. */
export function applyUnindexedRels(
  records: Map<number, MutableStepRecord>,
  plan: UnindexedRelsPlan,
  resolve: MergeResolveStrategy | undefined,
  copyFromTheirs: (theirsRootId: number, freshRoot?: boolean) => number,
): void {
  const changes = resolve === 'theirs' ? [...plan.take, ...plan.conflicted] : plan.take;
  for (const { oursIds, theirsIds } of changes) {
    for (const id of oursIds) records.delete(id);
    for (const id of theirsIds) copyFromTheirs(id, false);
  }
}
