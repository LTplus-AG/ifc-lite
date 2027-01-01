/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Three-way handling of what a project declares for the whole model:
 *
 * - Representation contexts (precision, world coordinate system, true north):
 *   merged per context, or reported as a `context:<key>` conflict.
 * - Units: every number in the file is read in them, and the merge does not
 *   convert values, so branches that disagree on any unit are refused.
 */

import { snapshotOf, type MergeConflict } from '@ifc-lite/merge';
import type { ParsedStep, StepRecord } from '@ifc-lite/export';
import { GitIfcInputError } from './errors.js';
import {
  canonicalSubgraphHash,
  decodeSlotString,
  formatRefList,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  rewriteStepRefs,
  slotRefList,
  type MutableStepRecord,
  cachedAttributeNames,
} from './step-graph.js';
import type { MergeModelContext } from './step-merge-state.js';

const SUBCONTEXT = 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT';
const CONTEXT_TYPES = new Set(['IFCREPRESENTATIONCONTEXT', 'IFCGEOMETRICREPRESENTATIONCONTEXT', SUBCONTEXT]);

/** Build a stable lookup key for a representation context or subcontext. */
export function geometricContextKey(record: StepRecord): string | null {
  if (!CONTEXT_TYPES.has(record.type)) return null;
  const slots = parseStepRecordSlots(record);
  const ident = decodeSlotString(slots[0] ?? '') ?? '';
  const ctxType = decodeSlotString(slots[1] ?? '') ?? '';
  if (record.type === SUBCONTEXT) {
    return `sub:${ident}|${ctxType}|${normalizeStepToken(slots[8] ?? '')}`;
  }
  return `ctx:${ident}|${ctxType}`;
}

/** The units each unit assignment declares, and those of each project by its GlobalId. */
function declaredUnits(parsed: ParsedStep): { all: string; byProject: Map<string, string> } {
  const unitsOf = (assignment: StepRecord): string[] =>
    refsInStepText(assignment.body).map((id) => canonicalSubgraphHash([id], parsed, new Map(), new Map()));
  const signature = (units: Iterable<string>): string => [...new Set(units)].sort().join('\n');
  const all: string[] = [];
  const byProject = new Map<string, string>();
  const unitsSlot = cachedAttributeNames('IfcProject').indexOf('UnitsInContext');
  for (const record of parsed.instances.values()) {
    if (record.type === 'IFCUNITASSIGNMENT') all.push(...unitsOf(record));
    if (record.type !== 'IFCPROJECT') continue;
    const slots = parseStepRecordSlots(record);
    const assignment = parsed.instances.get(refsInStepText(slots[unitsSlot] ?? '')[0] ?? -1);
    byProject.set(decodeSlotString(slots[0] ?? '') ?? '', signature(assignment ? unitsOf(assignment) : []));
  }
  return { all: signature(all), byProject };
}

/**
 * Refuse a merge whose sides declare different units of any kind (area, volume, angle, ...),
 * in the file or in one of its projects: two projects can trade units (#14634).
 */
export function assertSameUnits(base: ParsedStep, ours: ParsedStep, theirs: ParsedStep): void {
  const expected = declaredUnits(base);
  const differs = (side: ParsedStep): boolean => {
    const { all, byProject } = declaredUnits(side);
    return all !== expected.all
      || [...byProject].some(([id, units]) => (expected.byProject.get(id) ?? units) !== units);
  };
  const changed = [
    ...(differs(ours) ? ['ours'] : []),
    ...(differs(theirs) ? ['theirs'] : []),
  ];
  if (changed.length === 0) return;
  throw new GitIfcInputError(
    'unit-mismatch',
    `Cannot three-way merge models with different project units (${changed.join(' and ')} changed the units of base). ` +
      'Values are not converted, so they would be read in the wrong unit. Use the same units on both branches before merging.',
  );
}

export interface ContextPlan {
  /** Context keys to take from theirs: changed, added or removed there only. */
  readonly take: ReadonlySet<string>;
  /** Context keys both sides changed differently. */
  readonly conflicted: ReadonlySet<string>;
  readonly conflicts: readonly MergeConflict[];
}

function contextsByKey(ctx: MergeModelContext): Map<string, { id: number; hashes: string[] }> {
  const byKey = new Map<string, { id: number; hashes: string[] }>();
  for (const record of ctx.model.parsed.instances.values()) {
    const key = geometricContextKey(record);
    if (key === null) continue;
    const hash = canonicalSubgraphHash([record.id], ctx.model.parsed, ctx.anchors, ctx.attachments);
    const entry = byKey.get(key);
    if (entry) entry.hashes.push(hash);
    else byKey.set(key, { id: record.id, hashes: [hash] });
  }
  return byKey;
}

/** Compare every representation context across the three sides. */
export function planContexts(
  base: MergeModelContext,
  ours: MergeModelContext,
  theirs: MergeModelContext,
  projectKey: string,
): ContextPlan {
  const [b, o, t] = [contextsByKey(base), contextsByKey(ours), contextsByKey(theirs)];
  const take = new Set<string>();
  const conflicted = new Set<string>();
  const conflicts: MergeConflict[] = [];
  const signature = (side: typeof b, key: string) => [...(side.get(key)?.hashes ?? [])].sort().join(' ');
  for (const key of [...new Set([...b.keys(), ...t.keys()])].sort()) {
    const [sb, so, st] = [signature(b, key), signature(o, key), signature(t, key)];
    if (st === sb || st === so) continue;
    if ((o.get(key)?.hashes.length ?? 0) > 1 || (t.get(key)?.hashes.length ?? 0) > 1) {
      throw new GitIfcInputError(
        'invalid-step',
        `theirs changed the representation context "${key}", which a file declares more than once; the merge cannot tell which one is meant. Give each context its own identifier or type before merging.`,
      );
    }
    if (so === sb) {
      take.add(key);
      continue;
    }
    conflicted.add(key);
    const show = (ctx: MergeModelContext, side: typeof b) => {
      const record = ctx.model.parsed.instances.get(side.get(key)?.id ?? -1);
      return record && { display: `${record.type}(${normalizeStepToken(record.body)})`, hash: signature(side, key) };
    };
    const [vb, vo, vt] = [show(base, b), show(ours, o), show(theirs, t)];
    conflicts.push({
      kind: 'concurrent-edit',
      path: projectKey,
      componentKey: `context:${key}`,
      ...(vb ? { base: snapshotOf(vb) } : {}),
      ...(vo ? { ours: snapshotOf(vo) } : {}),
      ...(vt ? { theirs: snapshotOf(vt) } : {}),
    });
  }
  return { take, conflicted, conflicts };
}

/** Slot index and listed ids of a project's `RepresentationContexts`, or `null` for any other record. */
export function projectContextList(record: Pick<StepRecord, 'type' | 'body'>): { slot: number; ids: number[] } | null {
  if (record.type !== 'IFCPROJECT') return null;
  const slot = cachedAttributeNames('IfcProject').indexOf('RepresentationContexts');
  const slots = parseStepRecordSlots(record);
  if (slot < 0 || slot >= slots.length) return null;
  return { slot, ids: slotRefList(slots[slot]) ?? [] };
}

export function setProjectContextList(record: MutableStepRecord, slot: number, ids: readonly number[]): void {
  const slots = parseStepRecordSlots(record);
  slots[slot] = ids.length > 0 ? formatRefList(ids) : '$';
  record.body = slots.join(',');
}

/**
 * Take the contexts `keys` from theirs. Changed ones are updated in place, so
 * all geometry stays attached. Returns the contexts theirs removed: they go
 * only if nothing that survives the merge still uses them.
 */
export function applyContexts(
  records: Map<number, MutableStepRecord>,
  ours: MergeModelContext,
  theirs: MergeModelContext,
  keys: Iterable<string>,
  copyFromTheirs: (theirsRootId: number, freshRoot?: boolean) => number,
): Set<number> {
  const released = new Set<number>();
  for (const key of keys) {
    const oursId = ours.contextIndex.get(key);
    const theirsId = theirs.contextIndex.get(key);
    if (theirsId === undefined) {
      if (oursId !== undefined) released.add(oursId);
      continue;
    }
    const source = theirs.model.parsed.instances.get(theirsId)!;
    const target = oursId === undefined ? undefined : records.get(oursId);
    if (target) {
      target.type = source.type;
      target.body = rewriteStepRefs(source.body, (ref) => `#${copyFromTheirs(ref, false)}`);
    } else {
      // The final clean-up adds new contexts to the project's list.
      copyFromTheirs(theirsId, false);
    }
  }
  return released;
}
