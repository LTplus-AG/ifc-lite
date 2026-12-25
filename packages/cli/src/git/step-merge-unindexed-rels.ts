/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-record three-way planning and materialization for unindexed `IfcRel*`
 * relationship types (`IfcRelAssociatesDocument`, `IfcRelAssignsToGroup`,
 * `IfcRelConnectsPathElements`, `IfcRelSpaceBoundary`, classifications on
 * property sets, etc.).
 *
 * Uses three-tier alignment within each `relType` so both stable GlobalIds and
 * authoring tools that regenerate relation GlobalIds on re-export (`I4`) work:
 *   1. Unique `GlobalId` match across sides.
 *   2. Exact `#id`-free content signature match (ignoring `GlobalId`).
 *   3. Unique semantic anchor (`identityKey`: group, document, connected pair,
 *      etc.), reporting a conflict whenever multiple candidates remain.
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
  slotRefId,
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

export interface UnindexedRelResolutionNotice {
  readonly resolve: MergeResolveStrategy;
  readonly message: string;
}

export interface UnindexedRelsPlan {
  readonly take: readonly UnindexedRelChange[];
  readonly conflicted: readonly UnindexedRelChange[];
  readonly manualKeys: ReadonlySet<string>;
  readonly conflicts: readonly MergeConflict[];
  readonly rescuedDeleteKeys: ReadonlySet<string>;
  readonly resolutionNotices: readonly UnindexedRelResolutionNotice[];
}

interface UnindexedRelEntry {
  readonly id: number;
  readonly relType: string;
  readonly guid: string | null;
  readonly sig: string;
  readonly identityKey: string | null;
  readonly referencedKeys: Set<string>;
}

interface AlignedRelSlot {
  b?: UnindexedRelEntry;
  o?: UnindexedRelEntry;
  t?: UnindexedRelEntry;
  ambiguous?: boolean;
  ambiguousOurs?: UnindexedRelEntry[];
  ambiguousTheirs?: UnindexedRelEntry[];
}

/** True when an `IFCREL*` record is NOT covered by per-entity relation indexing (`B7` included). */
export function isUnindexedRelRecord(record: Pick<StepRecord, 'id' | 'type' | 'body'>, ctx: MergeModelContext): boolean {
  if (!record.type.startsWith('IFCREL')) return false;
  if (!INDEXED_REL_TYPES.has(record.type)) return true;
  if (record.type === 'IFCRELASSOCIATESCLASSIFICATION') {
    const slots = parseStepRecordSlots(record);
    return (slotRefList(slots[4] ?? '') ?? []).some((id) => !ctx.keyByExpressId.has(id));
  }
  return false;
}

function hashRelSlot(slot: string, ctx: MergeModelContext): string {
  const refs = refsInStepText(slot);
  if (refs.length === 0) return normalizeStepToken(slot);
  const refHashes = refs.map((id) => {
    const anchor = ctx.anchors.get(id);
    if (anchor !== undefined) return `@anchor:${anchor}`;
    return canonicalSubgraphHash([id], ctx.model.parsed, ctx.anchors, ctx.attachments);
  });
  const trimmed = normalizeStepToken(slot);
  return trimmed.startsWith('(') && trimmed.endsWith(')') ? `SET(${[...refHashes].sort().join(',')})` : refHashes.join(',');
}

function relIdentityKey(rec: StepRecord, slots: readonly string[], ctx: MergeModelContext): string | null {
  const h = (idx: number) => (idx < slots.length ? hashRelSlot(slots[idx], ctx) : '$');
  if (rec.type === 'IFCRELASSIGNSTOGROUP' && slots.length > 6) return `grp:${h(6)}`;
  if (rec.type === 'IFCRELASSOCIATESDOCUMENT' && slots.length > 5) return `doc:${h(5)}`;
  if (rec.type === 'IFCRELASSOCIATESCLASSIFICATION' && slots.length > 5) return `cls:${h(5)}`;
  if (
    (rec.type === 'IFCRELCONNECTSPATHELEMENTS' || rec.type === 'IFCRELCONNECTSELEMENTS' || rec.type === 'IFCRELCONNECTSWITHREALIZINGELEMENTS') &&
    slots.length > 6
  ) {
    return `con:${[h(5), h(6)].sort().join('|')}`;
  }
  if (rec.type.startsWith('IFCRELSPACEBOUNDARY') && slots.length > 5) return `sb:${h(4)}|${h(5)}`;
  const scalarRefs: string[] = [];
  for (let i = 4; i < slots.length; i++) {
    if (slotRefId(slots[i]) !== null) scalarRefs.push(`${i}:${h(i)}`);
  }
  return scalarRefs.length > 0 ? `ref:${scalarRefs.join('|')}` : null;
}

function indexUnindexedByType(ctx: MergeModelContext): Map<string, UnindexedRelEntry[]> {
  const instances = ctx.model.parsed.instances;
  const byType = new Map<string, UnindexedRelEntry[]>();
  for (const rec of instances.values()) {
    if (!isUnindexedRelRecord(rec, ctx)) continue;
    const slots = parseStepRecordSlots(rec);
    const g = decodeSlotString(slots[0] ?? '');
    const guid = g && g.length > 0 ? g : null;
    const sig = `${rec.type}(${slots.slice(2).map((s) => hashRelSlot(s, ctx)).join('|')})`;
    const seedRefs: number[] = [];
    for (let i = 2; i < slots.length; i++) seedRefs.push(...refsInStepText(slots[i]));
    const referencedKeys = new Set<string>();
    for (const refId of collectForwardClosure(seedRefs, instances, { maxNodes: instances.size + 1 })) {
      const ek = ctx.keyByExpressId.get(refId);
      if (ek !== undefined) referencedKeys.add(ek);
    }
    const entry: UnindexedRelEntry = {
      id: rec.id, relType: rec.type, guid, sig,
      identityKey: relIdentityKey(rec, slots, ctx), referencedKeys,
    };
    const list = byType.get(rec.type);
    if (list) list.push(entry);
    else byType.set(rec.type, [entry]);
  }
  return byType;
}

function alignRelEntries(
  bEntries: readonly UnindexedRelEntry[],
  oEntries: readonly UnindexedRelEntry[],
  tEntries: readonly UnindexedRelEntry[],
): AlignedRelSlot[] {
  const slots: AlignedRelSlot[] = [];
  const usedB = new Set<number>();
  const usedO = new Set<number>();
  const usedT = new Set<number>();
  const groupIdx = (list: readonly UnindexedRelEntry[], used: ReadonlySet<number>, keyFn: (e: UnindexedRelEntry) => string | null) => {
    const map = new Map<string, number[]>();
    for (let i = 0; i < list.length; i++) {
      if (used.has(i)) continue;
      const k = keyFn(list[i]);
      if (k === null) continue;
      const arr = map.get(k);
      if (arr) arr.push(i);
      else map.set(k, [i]);
    }
    return map;
  };

  // Pass 1: unique GlobalId across sides.
  const [bG, oG, tG] = [groupIdx(bEntries, usedB, (e) => e.guid), groupIdx(oEntries, usedO, (e) => e.guid), groupIdx(tEntries, usedT, (e) => e.guid)];
  for (const g of new Set([...bG.keys(), ...oG.keys(), ...tG.keys()])) {
    const [bi, oi, ti] = [bG.get(g) ?? [], oG.get(g) ?? [], tG.get(g) ?? []];
    if (bi.length <= 1 && oi.length <= 1 && ti.length <= 1 && bi.length + oi.length + ti.length >= 2) {
      const slot: AlignedRelSlot = {};
      if (bi[0] !== undefined) { slot.b = bEntries[bi[0]]; usedB.add(bi[0]); }
      if (oi[0] !== undefined) { slot.o = oEntries[oi[0]]; usedO.add(oi[0]); }
      if (ti[0] !== undefined) { slot.t = tEntries[ti[0]]; usedT.add(ti[0]); }
      slots.push(slot);
    }
  }

  // Pass 2a: attach unmatched o/t to Pass-1 slots whose base sig matches identically (`x2`).
  const attachByKey = (keyFn: (e: UnindexedRelEntry) => string | null, requireUnique: boolean): void => {
    const openO = new Map<string, number[]>();
    const openT = new Map<string, number[]>();
    for (let i = 0; i < slots.length; i++) {
      const b = slots[i].b;
      if (!b) continue;
      const k = keyFn(b);
      if (k === null) continue;
      if (!slots[i].o) { const arr = openO.get(k); if (arr) arr.push(i); else openO.set(k, [i]); }
      if (!slots[i].t) { const arr = openT.get(k); if (arr) arr.push(i); else openT.set(k, [i]); }
    }
    const attachSide = (list: readonly UnindexedRelEntry[], used: Set<number>, open: Map<string, number[]>, side: 'o' | 't') => {
      const unmatched = groupIdx(list, used, keyFn);
      for (const [k, indices] of unmatched) {
        const targets = open.get(k);
        if (!targets || targets.length === 0) continue;
        if (requireUnique && (indices.length !== 1 || targets.length !== 1)) continue;
        const count = Math.min(indices.length, targets.length);
        for (let i = 0; i < count; i++) {
          slots[targets[i]][side] = list[indices[i]];
          used.add(indices[i]);
        }
      }
    };
    attachSide(oEntries, usedO, openO, 'o');
    attachSide(tEntries, usedT, openT, 't');
  };

  attachByKey((e) => e.sig, false);

  // Pass 2b: pair remaining unmatched entries by exact content signature (`x1`, `x4`, `x7`, `x8`, `x9`).
  const [bS, oS, tS] = [groupIdx(bEntries, usedB, (e) => e.sig), groupIdx(oEntries, usedO, (e) => e.sig), groupIdx(tEntries, usedT, (e) => e.sig)];
  for (const sig of new Set([...bS.keys(), ...oS.keys(), ...tS.keys()])) {
    const [bi, oi, ti] = [bS.get(sig) ?? [], oS.get(sig) ?? [], tS.get(sig) ?? []];
    for (let i = 0; ; i++) {
      const present = (i < bi.length ? 1 : 0) + (i < oi.length ? 1 : 0) + (i < ti.length ? 1 : 0);
      if (present < 2) break;
      const slot: AlignedRelSlot = {};
      if (i < bi.length) { slot.b = bEntries[bi[i]]; usedB.add(bi[i]); }
      if (i < oi.length) { slot.o = oEntries[oi[i]]; usedO.add(oi[i]); }
      if (i < ti.length) { slot.t = tEntries[ti[i]]; usedT.add(ti[i]); }
      slots.push(slot);
    }
  }

  // Pass 3a/3b: unique semantic anchor (`identityKey`) matching (`x5`, `x6`, `x10`).
  attachByKey((e) => e.identityKey, true);
  const [bI, oI, tI] = [groupIdx(bEntries, usedB, (e) => e.identityKey), groupIdx(oEntries, usedO, (e) => e.identityKey), groupIdx(tEntries, usedT, (e) => e.identityKey)];
  for (const ik of new Set([...bI.keys(), ...oI.keys(), ...tI.keys()])) {
    const [bi, oi, ti] = [bI.get(ik) ?? [], oI.get(ik) ?? [], tI.get(ik) ?? []];
    const sides = (bi.length > 0 ? 1 : 0) + (oi.length > 0 ? 1 : 0) + (ti.length > 0 ? 1 : 0);
    if (sides < 2) continue;
    if (bi.length <= 1 && oi.length <= 1 && ti.length <= 1) {
      const slot: AlignedRelSlot = {};
      if (bi[0] !== undefined) { slot.b = bEntries[bi[0]]; usedB.add(bi[0]); }
      if (oi[0] !== undefined) { slot.o = oEntries[oi[0]]; usedO.add(oi[0]); }
      if (ti[0] !== undefined) { slot.t = tEntries[ti[0]]; usedT.add(ti[0]); }
      slots.push(slot);
    } else {
      for (const idx of bi) usedB.add(idx);
      for (const idx of oi) usedO.add(idx);
      for (const idx of ti) usedT.add(idx);
      slots.push({
        b: bi[0] !== undefined ? bEntries[bi[0]] : undefined,
        o: oi[0] !== undefined ? oEntries[oi[0]] : undefined,
        t: ti[0] !== undefined ? tEntries[ti[0]] : undefined,
        ambiguous: true,
        ambiguousOurs: oi.map((idx) => oEntries[idx]),
        ambiguousTheirs: ti.map((idx) => tEntries[idx]),
      });
    }
  }

  // Pass 4: remaining singletons (unmatched additions/deletions).
  for (let i = 0; i < bEntries.length; i++) if (!usedB.has(i)) slots.push({ b: bEntries[i] });
  for (let i = 0; i < oEntries.length; i++) if (!usedO.has(i)) slots.push({ o: oEntries[i] });
  for (let i = 0; i < tEntries.length; i++) if (!usedT.has(i)) slots.push({ t: tEntries[i] });
  return slots;
}

/** Plan per-record three-way carry-over and conflicts for every unindexed `IFCREL*` record (`I1`, `I2`, `I4`). */
export function planUnindexedRels(
  baseCtx: MergeModelContext,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
  plan: MergePlan,
  blockedTargets: ReadonlySet<string>,
  projectKey: string,
): UnindexedRelsPlan {
  const [bByType, oByType, tByType] = [indexUnindexedByType(baseCtx), indexUnindexedByType(oursCtx), indexUnindexedByType(theirsCtx)];
  const deletedInOurs = new Set<string>();
  for (const [key, entity] of oursCtx.state) if (entity.deleted && baseCtx.state.has(key)) deletedInOurs.add(key);
  const deletedByTheirs = new Set<string>();
  for (const op of plan.autoOps) if (op.op === 'tombstone-entity') deletedByTheirs.add(op.path);
  const allTheirsDeleted = new Set<string>(deletedByTheirs);
  for (const [key, entity] of theirsCtx.state) if (entity.deleted && baseCtx.state.has(key)) allTheirsDeleted.add(key);
  const resurrectedOnResolveTheirs = new Set<string>();
  for (const c of plan.conflicts) if (c.kind === 'delete-vs-modify' && c.componentKey === undefined) resurrectedOnResolveTheirs.add(c.path);

  const take: UnindexedRelChange[] = [];
  const conflicted: UnindexedRelChange[] = [];
  const manualKeys = new Set<string>();
  const conflicts: MergeConflict[] = [];
  const rescuedDeleteKeys = new Set<string>();
  const resolutionNotices: UnindexedRelResolutionNotice[] = [];

  for (const relType of [...new Set([...bByType.keys(), ...oByType.keys(), ...tByType.keys()])].sort()) {
    const slots = alignRelEntries(bByType.get(relType) ?? [], oByType.get(relType) ?? [], tByType.get(relType) ?? []);
    for (const slot of slots) {
      const guidTag = slot.o?.guid ?? slot.t?.guid ?? slot.b?.guid;
      const componentKey = !slot.ambiguous && guidTag ? `rel:${relType}:${guidTag}` : `rel:${relType}`;
      const labelSuffix = !slot.ambiguous && guidTag ? ` (${guidTag})` : '';
      const [bSig, oSig, tSig] = [slot.b?.sig ?? '', slot.o?.sig ?? '', slot.t?.sig ?? ''];

      if (slot.ambiguous) {
        manualKeys.add(componentKey);
        conflicts.push({
          kind: 'concurrent-edit', path: projectKey, componentKey,
          base: snapshotOf({ display: `ambiguous ${relType}` }),
          ours: snapshotOf({ display: `${slot.ambiguousOurs?.length ?? 0} ${relType}` }),
          theirs: snapshotOf({ display: `${slot.ambiguousTheirs?.length ?? 0} ${relType}` }),
        });
        continue;
      }

      // Symmetry (`B4`, `I1`): `ours` added/edited a relation referencing an entity `theirs` deletes.
      if (oSig !== bSig && slot.o) {
        const hitByTheirsDelete = [...slot.o.referencedKeys].filter((k) => allTheirsDeleted.has(k));
        if (hitByTheirsDelete.length > 0) {
          const walk = [...hitByTheirsDelete];
          while (walk.length > 0) {
            const cur = walk.pop()!;
            if (rescuedDeleteKeys.has(cur)) continue;
            rescuedDeleteKeys.add(cur);
            for (const parent of referencedEntityKeys(cur, oursCtx)) if (allTheirsDeleted.has(parent)) walk.push(parent);
          }
          if (slot.t) {
            conflicted.push({ oursIds: [slot.o.id], theirsIds: [slot.t.id] });
            resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs replaced ours edits on ${componentKey} with theirs version.` });
          } else {
            resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs scrubbed or removed deleted-target reference(s) (${hitByTheirsDelete.join(', ')}) from ${componentKey}.` });
          }
          for (const deletedTarget of hitByTheirsDelete) {
            conflicts.push({
              kind: 'modify-vs-delete', path: deletedTarget, componentKey,
              base: snapshotOf({ display: `${slot.b ? 1 : 0} ${relType}${labelSuffix}` }),
              ours: snapshotOf({ display: `1 ${relType}${labelSuffix}` }),
              theirs: snapshotOf({ display: `${slot.t ? 1 : 0} ${relType} (deleted target)` }),
            });
          }
          continue;
        }
      }

      if (tSig === bSig || oSig === tSig) continue;

      const theirsRefs = slot.t?.referencedKeys ?? new Set<string>();
      const referencesUnavailable = [...theirsRefs].some(
        (k) => deletedInOurs.has(k) || blockedTargets.has(k) || deletedByTheirs.has(k),
      );
      const change: UnindexedRelChange = { oursIds: slot.o ? [slot.o.id] : [], theirsIds: slot.t ? [slot.t.id] : [] };
      if (oSig === bSig && !referencesUnavailable) {
        take.push(change);
      } else {
        const blocksResolveTheirs = [...theirsRefs].some(
          (k) => deletedByTheirs.has(k) || (deletedInOurs.has(k) && !resurrectedOnResolveTheirs.has(k)),
        );
        if (blocksResolveTheirs) manualKeys.add(componentKey);
        else {
          conflicted.push(change);
          if (slot.o) resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs replaced ours version of ${componentKey} with theirs.` });
        }
        if (slot.t) {
          resolutionNotices.push({ resolve: 'ours', message: `--resolve ours kept ours and discarded theirs changes on ${componentKey}.` });
        }
        conflicts.push({
          kind: 'concurrent-edit', path: projectKey, componentKey,
          base: snapshotOf({ display: `${slot.b ? 1 : 0} ${relType}${labelSuffix}` }),
          ours: snapshotOf({ display: `${slot.o ? 1 : 0} ${relType}${labelSuffix}` }),
          theirs: snapshotOf({ display: `${slot.t ? 1 : 0} ${relType}${labelSuffix}` }),
        });
      }
    }
  }

  return { take, conflicted, manualKeys, conflicts, rescuedDeleteKeys, resolutionNotices };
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
