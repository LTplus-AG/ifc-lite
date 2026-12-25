/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Safety net for records no element comparison covers.
 *
 * Most attachments travel with the geometry, material or property they describe
 * and are compared there. What is left over is compared here by record type, so
 * a change of theirs is either taken over or reported, never dropped:
 *
 * - `free` records touch nothing an element uses. They are taken as a whole when
 *   only theirs changed them.
 * - `bound` records hang on something the merge follows only indirectly. A
 *   change there cannot be re-attached safely and is always left to the user.
 */

import { snapshotOf, type MergeConflict } from '@ifc-lite/merge';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import { attachmentTargets, INFRA_TYPES } from './step-attachments.js';
import { canonicalSubgraphHash, collectForwardClosure, refsInStepText } from './step-graph.js';
import type { MergeModelContext } from './step-merge-state.js';

export interface LooseReplacement {
  readonly oursIds: readonly number[];
  readonly theirsIds: readonly number[];
}

export interface LooseRecordPlan {
  readonly take: readonly LooseReplacement[];
  /** Applied only on `--resolve theirs`. */
  readonly conflicted: readonly LooseReplacement[];
  readonly conflicts: readonly MergeConflict[];
  /** Component keys of conflicts `--resolve theirs` cannot settle. */
  readonly manualKeys: ReadonlySet<string>;
}

interface LooseGroup {
  readonly ids: number[];
  readonly signatures: string[];
}

function groupOf(groups: Map<string, LooseGroup>, type: string): LooseGroup {
  let group = groups.get(type);
  if (!group) groups.set(type, (group = { ids: [], signatures: [] }));
  return group;
}

function classifyLooseRecords(ctx: MergeModelContext): { free: Map<string, LooseGroup>; bound: Map<string, LooseGroup> } {
  const records = ctx.model.parsed.instances;
  const maxNodes = records.size + 1;
  const hash = (id: number) => canonicalSubgraphHash([id], ctx.model.parsed, ctx.anchors, new Map(), maxNodes);

  const rootedTypes = new Map<string, boolean>();
  const isRooted = (type: string): boolean => {
    let rooted = rootedTypes.get(type);
    if (rooted === undefined) {
      rooted = type.startsWith('IFCREL') || getAttributeNamesAcrossSchemas(type)[0] === 'GlobalId';
      rootedTypes.set(type, rooted);
    }
    return rooted;
  };

  // What the element and relation comparison visits, model-level records excluded.
  const stopIds = new Set<number>();
  const seeds: number[] = [];
  for (const record of records.values()) {
    if (INFRA_TYPES.has(record.type) && !ctx.keyByExpressId.has(record.id)) stopIds.add(record.id);
    else if (ctx.keyByExpressId.has(record.id) || record.type.startsWith('IFCREL')) seeds.push(record.id);
  }
  const covered = collectForwardClosure(seeds, records, { stopIds, maxNodes });
  for (const id of covered) {
    // Rooted records are compared attribute by attribute; what hangs on the record itself is not.
    if (ctx.anchors.has(id) || isRooted(records.get(id)!.type)) covered.delete(id);
  }
  const attached: number[] = [];
  for (const id of covered) attached.push(...(ctx.attachments.get(id) ?? []));
  const indirectly = collectForwardClosure(attached, records, { stopIds, maxNodes });

  const free = new Map<string, LooseGroup>();
  const bound = new Map<string, LooseGroup>();
  for (const id of ctx.attachments.looseHeads) {
    const record = records.get(id)!;
    const targets = attachmentTargets(record);
    if (targets?.kind === 'list') {
      const outside = targets.ids.filter((member) => !covered.has(member) && !indirectly.has(member));
      if (outside.length === 0) continue;
      const group = groupOf(bound, record.type);
      group.ids.push(id);
      group.signatures.push(`${ctx.attachments.signatureByList.get(id)}[${outside.map(hash).sort().join(',')}]`);
      continue;
    }
    const refs = targets ? targets.ids : refsInStepText(record.body).filter((ref) => {
      const refType = records.get(ref)?.type;
      return refType !== 'IFCAXIS2PLACEMENT3D' && refType !== 'IFCAXIS2PLACEMENT2D' && refType !== 'IFCCARTESIANPOINT' && refType !== 'IFCDIRECTION';
    });
    if (refs.some((ref) => covered.has(ref))) continue;
    const group = groupOf(refs.some((ref) => indirectly.has(ref)) ? bound : free, record.type);
    group.ids.push(id);
    group.signatures.push(hash(id));
  }
  return { free, bound };
}

/** Plan the records of theirs that no element, relation or context comparison covers. */
export function planLooseRecords(
  base: MergeModelContext,
  ours: MergeModelContext,
  theirs: MergeModelContext,
  projectKey: string,
  blockedTargets: ReadonlySet<string> = new Set(),
): LooseRecordPlan {
  const [b, o, t] = [classifyLooseRecords(base), classifyLooseRecords(ours), classifyLooseRecords(theirs)];
  const take: LooseReplacement[] = [];
  const conflicted: LooseReplacement[] = [];
  const conflicts: MergeConflict[] = [];
  const manualKeys = new Set<string>();

  const usesElementUnavailableInOurs = (ids: readonly number[]): boolean => {
    const records = theirs.model.parsed.instances;
    for (const id of collectForwardClosure(ids, records, { maxNodes: records.size + 1 })) {
      const key = theirs.keyByExpressId.get(id);
      if (key !== undefined && (ours.state.get(key)?.deleted || blockedTargets.has(key))) return true;
    }
    return false;
  };

  for (const kind of ['free', 'bound'] as const) {
    for (const type of [...new Set([...b[kind].keys(), ...t[kind].keys()])].sort()) {
      const [gb, go, gt] = [b[kind].get(type), o[kind].get(type), t[kind].get(type)];
      const signature = (group: LooseGroup | undefined) => [...(group?.signatures ?? [])].sort().join('\n');
      const [sb, so, st] = [signature(gb), signature(go), signature(gt)];
      if (st === sb || st === so) continue;
      const replacement = { oursIds: go?.ids ?? [], theirsIds: gt?.ids ?? [] };
      const portable = kind === 'free' && !usesElementUnavailableInOurs(replacement.theirsIds);
      if (portable && so === sb) {
        take.push(replacement);
        continue;
      }
      const componentKey = kind === 'free' ? `records:${type}` : `attached:${type}`;
      if (portable) conflicted.push(replacement);
      else manualKeys.add(componentKey);
      const show = (group: LooseGroup | undefined) =>
        snapshotOf({ display: `${group?.ids.length ?? 0} ${type} record(s)`, content: signature(group) });
      conflicts.push({ kind: 'concurrent-edit', path: projectKey, componentKey, base: show(gb), ours: show(go), theirs: show(gt) });
    }
  }
  return { take, conflicted, conflicts, manualKeys };
}
