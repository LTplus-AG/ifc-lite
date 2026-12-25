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

interface AlignedRelUnit {
  readonly b: UnindexedRelEntry[];
  readonly o: UnindexedRelEntry[];
  readonly t: UnindexedRelEntry[];
}

interface PairedRelSlot {
  b?: UnindexedRelEntry;
  o?: UnindexedRelEntry;
  t?: UnindexedRelEntry;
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

function sortedSigsKey(entries: readonly UnindexedRelEntry[]): string {
  if (entries.length === 0) return '';
  if (entries.length === 1) return entries[0].sig;
  return entries.map((e) => e.sig).sort().join('\0');
}

function alignRelUnits(
  bEntries: readonly UnindexedRelEntry[],
  oEntries: readonly UnindexedRelEntry[],
  tEntries: readonly UnindexedRelEntry[],
): AlignedRelUnit[] {
  const pairedSlots: PairedRelSlot[] = [];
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
      const slot: PairedRelSlot = {};
      if (bi[0] !== undefined) { slot.b = bEntries[bi[0]]; usedB.add(bi[0]); }
      if (oi[0] !== undefined) { slot.o = oEntries[oi[0]]; usedO.add(oi[0]); }
      if (ti[0] !== undefined) { slot.t = tEntries[ti[0]]; usedT.add(ti[0]); }
      pairedSlots.push(slot);
    }
  }

  // Pass 2a: attach unmatched o/t to Pass-1 slots whose base sig matches (`x2`).
  const openO = new Map<string, number[]>();
  const openT = new Map<string, number[]>();
  const pushOpen = (m: Map<string, number[]>, k: string, v: number) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  for (let i = 0; i < pairedSlots.length; i++) {
    const b = pairedSlots[i].b;
    if (!b) continue;
    if (!pairedSlots[i].o) pushOpen(openO, b.sig, i);
    if (!pairedSlots[i].t) pushOpen(openT, b.sig, i);
  }
  const attachBySig = (list: readonly UnindexedRelEntry[], used: Set<number>, open: Map<string, number[]>, side: 'o' | 't') => {
    for (const [sig, indices] of groupIdx(list, used, (e) => e.sig)) {
      const targets = open.get(sig);
      if (!targets) continue;
      for (let i = 0; i < Math.min(indices.length, targets.length); i++) { pairedSlots[targets[i]][side] = list[indices[i]]; used.add(indices[i]); }
    }
  };
  attachBySig(oEntries, usedO, openO, 'o');
  attachBySig(tEntries, usedT, openT, 't');

  // Pass 2b: pair remaining unmatched entries by exact content signature (`x1`, `x4`, `x7–x9`).
  const [bS, oS, tS] = [groupIdx(bEntries, usedB, (e) => e.sig), groupIdx(oEntries, usedO, (e) => e.sig), groupIdx(tEntries, usedT, (e) => e.sig)];
  for (const sig of new Set([...bS.keys(), ...oS.keys(), ...tS.keys()])) {
    const [bi, oi, ti] = [bS.get(sig) ?? [], oS.get(sig) ?? [], tS.get(sig) ?? []];
    for (let i = 0; (i < bi.length ? 1 : 0) + (i < oi.length ? 1 : 0) + (i < ti.length ? 1 : 0) >= 2; i++) {
      const slot: PairedRelSlot = {};
      if (i < bi.length) { slot.b = bEntries[bi[i]]; usedB.add(bi[i]); }
      if (i < oi.length) { slot.o = oEntries[oi[i]]; usedO.add(oi[i]); }
      if (i < ti.length) { slot.t = tEntries[ti[i]]; usedT.add(ti[i]); }
      pairedSlots.push(slot);
    }
  }

  // Pass 3 (`I5`): group any anchor with an unpaired record into one anchor unit,
  // pulling in all paired slots on that anchor (transitively if a slot moved anchors).
  const [bI, oI, tI] = [groupIdx(bEntries, usedB, (e) => e.identityKey), groupIdx(oEntries, usedO, (e) => e.identityKey), groupIdx(tEntries, usedT, (e) => e.identityKey)];
  const slotsByAnchor = new Map<string, number[]>();
  const slotAnchors = (s: PairedRelSlot) => [...new Set([s.b?.identityKey, s.o?.identityKey, s.t?.identityKey].filter((k): k is string => Boolean(k)))];
  for (let i = 0; i < pairedSlots.length; i++) for (const ik of slotAnchors(pairedSlots[i])) pushOpen(slotsByAnchor, ik, i);

  const units: AlignedRelUnit[] = [];
  const consumedAnchors = new Set<string>();
  const consumedSlots = new Set<number>();
  for (const seedAnchor of new Set([...bI.keys(), ...oI.keys(), ...tI.keys()])) {
    if (consumedAnchors.has(seedAnchor)) continue;
    const queue = [seedAnchor];
    consumedAnchors.add(seedAnchor);
    const [bUnit, oUnit, tUnit]: [UnindexedRelEntry[], UnindexedRelEntry[], UnindexedRelEntry[]] = [[], [], []];
    while (queue.length > 0) {
      const ik = queue.pop()!;
      for (const idx of bI.get(ik) ?? []) { bUnit.push(bEntries[idx]); usedB.add(idx); }
      for (const idx of oI.get(ik) ?? []) { oUnit.push(oEntries[idx]); usedO.add(idx); }
      for (const idx of tI.get(ik) ?? []) { tUnit.push(tEntries[idx]); usedT.add(idx); }
      for (const slotIdx of slotsByAnchor.get(ik) ?? []) {
        if (consumedSlots.has(slotIdx)) continue;
        consumedSlots.add(slotIdx);
        const slot = pairedSlots[slotIdx];
        if (slot.b) bUnit.push(slot.b);
        if (slot.o) oUnit.push(slot.o);
        if (slot.t) tUnit.push(slot.t);
        for (const otherIk of slotAnchors(slot)) if (!consumedAnchors.has(otherIk)) { consumedAnchors.add(otherIk); queue.push(otherIk); }
      }
    }
    units.push({ b: bUnit, o: oUnit, t: tUnit });
  }

  for (let i = 0; i < pairedSlots.length; i++) {
    if (consumedSlots.has(i)) continue;
    const s = pairedSlots[i];
    units.push({ b: s.b ? [s.b] : [], o: s.o ? [s.o] : [], t: s.t ? [s.t] : [] });
  }
  for (let i = 0; i < bEntries.length; i++) if (!usedB.has(i)) units.push({ b: [bEntries[i]], o: [], t: [] });
  for (let i = 0; i < oEntries.length; i++) if (!usedO.has(i)) units.push({ b: [], o: [oEntries[i]], t: [] });
  for (let i = 0; i < tEntries.length; i++) if (!usedT.has(i)) units.push({ b: [], o: [], t: [tEntries[i]] });
  return units;
}

/** Plan per-record and per-anchor three-way carry-over and conflicts for unindexed `IFCREL*` records (`I1`, `I2`, `I4`, `I5`). */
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
    const units = alignRelUnits(bByType.get(relType) ?? [], oByType.get(relType) ?? [], tByType.get(relType) ?? []);
    for (const unit of units) {
      const guidTag = unit.o[0]?.guid ?? unit.t[0]?.guid ?? unit.b[0]?.guid;
      const componentKey = guidTag ? `rel:${relType}:${guidTag}` : `rel:${relType}`;
      const labelSuffix = guidTag ? ` (${guidTag})` : '';
      const [bSig, oSig, tSig] = [sortedSigsKey(unit.b), sortedSigsKey(unit.o), sortedSigsKey(unit.t)];
      const oursRefs = new Set<string>();
      for (const e of unit.o) for (const k of e.referencedKeys) oursRefs.add(k);
      const theirsRefs = new Set<string>();
      for (const e of unit.t) for (const k of e.referencedKeys) theirsRefs.add(k);
      const change: UnindexedRelChange = { oursIds: unit.o.map((e) => e.id), theirsIds: unit.t.map((e) => e.id) };

      // Symmetry (`B4`, `I1`, `y6`): `ours` added/edited relation(s) referencing an entity `theirs` deletes.
      if (oSig !== bSig && unit.o.length > 0) {
        const hitByTheirsDelete = [...oursRefs].filter((k) => allTheirsDeleted.has(k));
        if (hitByTheirsDelete.length > 0) {
          const walk = [...hitByTheirsDelete];
          while (walk.length > 0) {
            const cur = walk.pop()!;
            if (rescuedDeleteKeys.has(cur)) continue;
            rescuedDeleteKeys.add(cur);
            for (const parent of referencedEntityKeys(cur, oursCtx)) if (allTheirsDeleted.has(parent)) walk.push(parent);
          }
          if (unit.t.length > 0) {
            const blocksTheirs = [...theirsRefs].some(
              (k) => deletedByTheirs.has(k) || (deletedInOurs.has(k) && !resurrectedOnResolveTheirs.has(k)),
            );
            if (blocksTheirs) manualKeys.add(componentKey);
            else {
              conflicted.push(change);
              resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs replaced ours edits on ${componentKey} with theirs version.` });
            }
            resolutionNotices.push({ resolve: 'ours', message: `--resolve ours kept ours and discarded theirs changes on ${componentKey}.` });
          } else {
            resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs scrubbed or removed deleted-target reference(s) (${hitByTheirsDelete.join(', ')}) from ${componentKey}.` });
          }
          for (const deletedTarget of hitByTheirsDelete) {
            conflicts.push({
              kind: 'modify-vs-delete', path: deletedTarget, componentKey,
              base: snapshotOf({ display: `${unit.b.length} ${relType}${labelSuffix}` }),
              ours: snapshotOf({ display: `${unit.o.length} ${relType}${labelSuffix}` }),
              theirs: snapshotOf({ display: `${unit.t.length} ${relType} (deleted target)` }),
            });
          }
          continue;
        }
      }

      if (tSig === bSig || oSig === tSig) continue;

      const referencesUnavailable = [...theirsRefs].some(
        (k) => deletedInOurs.has(k) || blockedTargets.has(k) || deletedByTheirs.has(k),
      );
      if (oSig === bSig && !referencesUnavailable) {
        take.push(change);
      } else {
        const blocksResolveTheirs = [...theirsRefs].some(
          (k) => deletedByTheirs.has(k) || (deletedInOurs.has(k) && !resurrectedOnResolveTheirs.has(k)),
        );
        if (blocksResolveTheirs) manualKeys.add(componentKey);
        else {
          conflicted.push(change);
          if (unit.o.length > 0) resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs replaced ours version of ${componentKey} with theirs.` });
        }
        if (unit.t.length > 0) {
          resolutionNotices.push({ resolve: 'ours', message: `--resolve ours kept ours and discarded theirs changes on ${componentKey}.` });
        }
        conflicts.push({
          kind: 'concurrent-edit', path: projectKey, componentKey,
          base: snapshotOf({ display: `${unit.b.length} ${relType}${labelSuffix}` }),
          ours: snapshotOf({ display: `${unit.o.length} ${relType}${labelSuffix}` }),
          theirs: snapshotOf({ display: `${unit.t.length} ${relType}${labelSuffix}` }),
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
