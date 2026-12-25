/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-anchor three-way planning and materialization for unindexed `IfcRel*`
 * relationship types (`IfcRelAssociatesDocument`, `IfcRelAssignsToGroup`,
 * `IfcRelConnectsPathElements`, `IfcRelSpaceBoundary`, classifications on
 * property sets, etc.).
 *
 * Groups records by `(relType, identityKey)` — or by content signature when no
 * semantic anchor exists — and merges each anchor's content multiset without
 * relying on relation `GlobalId` stability (`I1`, `I2`, `I4`, `I5`, `I6`).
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

function groupByUnitKey(
  bEntries: readonly UnindexedRelEntry[],
  oEntries: readonly UnindexedRelEntry[],
  tEntries: readonly UnindexedRelEntry[],
): AlignedRelUnit[] {
  const unitKeyOf = (e: UnindexedRelEntry): string => (e.identityKey !== null ? `a:${e.identityKey}` : `s:${e.sig}`);
  const bucket = (list: readonly UnindexedRelEntry[]) => {
    const m = new Map<string, UnindexedRelEntry[]>();
    for (const e of list) {
      const k = unitKeyOf(e);
      const arr = m.get(k);
      if (arr) arr.push(e);
      else m.set(k, [e]);
    }
    return m;
  };
  const [bMap, oMap, tMap] = [bucket(bEntries), bucket(oEntries), bucket(tEntries)];
  const units: AlignedRelUnit[] = [];
  for (const k of [...new Set([...bMap.keys(), ...oMap.keys(), ...tMap.keys()])].sort()) {
    units.push({ b: bMap.get(k) ?? [], o: oMap.get(k) ?? [], t: tMap.get(k) ?? [] });
  }
  return units;
}

/** Plan per-anchor three-way carry-over and conflicts for unindexed `IFCREL*` records (`I1`, `I2`, `I4`, `I5`, `I6`). */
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
    const units = groupByUnitKey(bByType.get(relType) ?? [], oByType.get(relType) ?? [], tByType.get(relType) ?? []);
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
          } else {
            resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs scrubbed or removed deleted-target reference(s) (${hitByTheirsDelete.join(', ')}) from ${componentKey}.` });
          }
          resolutionNotices.push({ resolve: 'ours', message: `--resolve ours kept ours and discarded theirs changes on ${componentKey}.` });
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
        if (blocksResolveTheirs) {
          manualKeys.add(componentKey);
        } else {
          conflicted.push(change);
          if (unit.o.length > 0 && unit.t.length > 0) {
            resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs replaced ours version of ${componentKey} with theirs.` });
          } else if (unit.o.length > 0) {
            resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs deleted ours version of ${componentKey}.` });
          } else {
            resolutionNotices.push({ resolve: 'theirs', message: `--resolve theirs applied theirs version of ${componentKey} over ours deletion.` });
          }
        }
        if (unit.t.length > 0) {
          resolutionNotices.push({ resolve: 'ours', message: `--resolve ours kept ours and discarded theirs changes on ${componentKey}.` });
        } else {
          resolutionNotices.push({ resolve: 'ours', message: `--resolve ours kept ours and discarded theirs deletion on ${componentKey}.` });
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

/**
 * Apply planned per-anchor unindexed `IFCREL*` changes onto the merged STEP
 * record map. Deletes all replaced `ours` records first so moved relations
 * (`z2`) never collide with a still-present `ours` GlobalId; allocates a fresh
 * root GlobalId if a copied `theirs` relation still collides with a kept `ours`
 * relation GlobalId.
 */
export function applyUnindexedRels(
  records: Map<number, MutableStepRecord>,
  plan: UnindexedRelsPlan,
  resolve: MergeResolveStrategy | undefined,
  copyFromTheirs: (theirsRootId: number, freshRoot?: boolean) => number,
  theirsInstances?: ReadonlyMap<number, StepRecord>,
): void {
  const changes = resolve === 'theirs' ? [...plan.take, ...plan.conflicted] : plan.take;
  for (const { oursIds } of changes) {
    for (const id of oursIds) records.delete(id);
  }
  const existingRelGuids = new Set<string>();
  for (const rec of records.values()) {
    if (!rec.type.startsWith('IFCREL')) continue;
    const g = decodeSlotString(parseStepRecordSlots(rec)[0] ?? '');
    if (g && g.length > 0) existingRelGuids.add(g);
  }
  for (const { theirsIds } of changes) {
    for (const id of theirsIds) {
      const tRec = theirsInstances?.get(id);
      const tGuid = tRec ? decodeSlotString(parseStepRecordSlots(tRec)[0] ?? '') : null;
      const collidesWithOurs = Boolean(tGuid && existingRelGuids.has(tGuid));
      copyFromTheirs(id, collidesWithOurs);
    }
  }
}
