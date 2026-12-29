/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fixed-seed fuzz tests for blind edits followed by late reader attachment (#14977).
 *
 * Applies random sequences of property/set operations (set, delete, create set,
 * delete set by name or by GlobalId, rename set, rename/move property, retype,
 * snapshot/restore, undo, redo) once with a property reader attached from the
 * start and once starting without a reader (attaching it mid-sequence or only
 * at export).
 *
 * Checks BOTH directions:
 *  1. Safety: either `refuseBlindEdits` throws a clear refusal error, or the
 *     effective property sets (set names, member names, values, types,
 *     dataTypes, units) match the reader-first view identically — never
 *     silently dropping members, losing source types/units, or modifying
 *     predefined sets.
 *  2. No false refusals: unambiguous sequences (detaching all source sets of a
 *     name by GlobalId or deleting by name before blind authoring/renaming, or
 *     renaming purely in-session sets) are never refused and match identically.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, type PropertySet } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayPropertyMutation } from './property-replay.js';
import type { Mutation } from './types.js';

// Random operations may name missing, ambiguous or read-only sets. Keep those
// refusals in the trace and surface unexpected failures instead of skipping them.
function recordRefusal(trace: string[], operation: string, error: unknown): void {
  if (!(error instanceof Error) || !/predefined property set|[Aa]mbiguous|already exists|not found|^Cannot rename |^No source set |^Duplicate property names/.test(error.message)) throw error;
  trace.push(operation + ' rejected: ' + error.message);
}

const ENTITY = 8;
const SOURCE_HASH = `sha256:${'0'.repeat(64)}`;
const PREDEFINED_NAMES = ['Lining', 'EmptyPredefined'] as const;

const DETACH_TARGETS: ReadonlyArray<readonly [string, string]> = [
  ['Pset_X', 'g-x'],
  ['Pset_Other', 'g-other'],
  ['Pset_Dup', 'g-dup1'],
  ['Pset_Dup', 'g-dup2'],
];

function baseSets(): PropertySet[] {
  return [
    {
      name: 'Pset_X',
      globalId: 'g-x',
      properties: [
        { name: 'A', value: 'a', type: PropertyValueType.Label },
        { name: 'B', value: 'b', type: PropertyValueType.Label, dataType: 'IFCIDENTIFIER' },
        { name: 'Depth', value: 120, type: PropertyValueType.Real, dataType: 'IFCLENGTHMEASURE', unit: 'MM' },
      ],
    },
    {
      name: 'Pset_Other',
      globalId: 'g-other',
      properties: [
        { name: 'K', value: 'k', type: PropertyValueType.Label },
      ],
    },
    {
      name: 'Pset_Dup',
      globalId: 'g-dup1',
      properties: [
        { name: 'D', value: 'd1', type: PropertyValueType.Label, dataType: 'IFCIDENTIFIER' },
      ],
    },
    {
      name: 'Pset_Dup',
      globalId: 'g-dup2',
      properties: [
        { name: 'D', value: 'd2', type: PropertyValueType.Label, dataType: 'IFCIDENTIFIER' },
      ],
    },
    {
      name: 'Lining',
      globalId: 'g-lining',
      predefined: true,
      properties: [
        { name: 'LiningDepth', value: 40, type: PropertyValueType.Real, dataType: 'IFCLENGTHMEASURE', unit: 'MM' },
      ],
    },
  ];
}

function attachReader(view: MutablePropertyView): void {
  view.setOnDemandExtractor(() => baseSets());
  view.setPredefinedSetNames(() => [...PREDEFINED_NAMES]);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canonical(view: MutablePropertyView) {
  const sets = view.getForEntity(ENTITY, () => baseSets());
  return sets
    .map(set => ({
      name: set.name,
      predefined: Boolean(set.predefined),
      properties: [...set.properties]
        .map(p => ({
          name: p.name,
          value: p.value,
          type: p.type,
          dataType: p.dataType ?? null,
          unit: p.unit ?? null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || Number(a.predefined) - Number(b.predefined) || JSON.stringify(a.properties).localeCompare(JSON.stringify(b.properties)));
}

function revertSingle(view: MutablePropertyView, m: Mutation): void {
  if (m.setOverlay) {
    view.replayRecord(m, 'undo', () => view.restoreSetOverlay(m.setOverlay!.before));
  } else if (m.type === 'UPDATE_ENTITY_TYPE') {
    view.replayRecord(m, 'undo', () => view.removeTypeMutation(m.entityId));
  } else if (m.type === 'CREATE_PROPERTY' || m.type === 'UPDATE_PROPERTY' || m.type === 'DELETE_PROPERTY') {
    replayPropertyMutation(view, m, 'undo', true);
  }
}

function undoLastOp(view: MutablePropertyView, count: number): Mutation[] {
  const active = view.getMutations().filter(m => !m.undone);
  const toUndo = active.slice(-count).reverse();
  for (const m of toUndo) revertSingle(view, m);
  return toUndo.reverse();
}

function redoOp(view: MutablePropertyView, records: readonly Mutation[]): void {
  for (const m of records) {
    if (m.setOverlay) {
      view.replayRecord(m, 'redo', () => view.restoreSetOverlay(m.setOverlay!.after));
    } else if (m.type === 'UPDATE_ENTITY_TYPE') {
      view.replayRecord(m, 'redo', () => view.setEntityType(m.entityId, m.entityType ?? String(m.newValue ?? ''), m.predefinedType ?? null, undefined, true));
    } else if (m.type === 'CREATE_PROPERTY' || m.type === 'UPDATE_PROPERTY' || m.type === 'DELETE_PROPERTY') {
      replayPropertyMutation(view, m, 'redo', true);
    }
  }
}

const ORDINARY_SETS = ['Pset_X', 'Pset_Y', 'Pset_Z', 'Pset_W', 'Pset_Other', 'Pset_Dup'] as const;
const ALL_SETS = [...ORDINARY_SETS, 'Lining', 'EmptyPredefined'] as const;
const ORDINARY_PROPS = ['A', 'B', 'B2', 'B3', 'Depth', 'K', 'D'] as const;
const ALL_PROPS = [...ORDINARY_PROPS, 'LiningDepth'] as const;
const VALS = ['v1', 'v2', 'new'] as const;

function runFuzz(seed: number, sequences: number, sets: readonly string[], props: readonly string[]) {
  const rand = mulberry32(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

  let totalRefused = 0;
  let totalMatched = 0;
  const failures: string[] = [];

  for (let seq = 0; seq < sequences; seq++) {
    let blind = new MutablePropertyView(null, 'm');
    let ref = new MutablePropertyView(null, 'm');
    attachReader(ref);

    const steps = 4 + Math.floor(rand() * 7); // 4..10 operations
    // ~25% never attach before export, ~75% attach mid-sequence
    const attachAt = rand() < 0.25 ? steps + 1 : 1 + Math.floor(rand() * (steps - 1));
    let attached = false;
    const undoStack: Array<{ blindCount: number; refCount: number }> = [];
    const redoStack: Array<{ blindRows: Mutation[]; refRows: Mutation[] }> = [];
    const trace: string[] = [];

    const runOp = (label: string, fn: (v: MutablePropertyView) => boolean | void) => {
      const bBefore = blind.getMutationCount();
      try {
        if (fn(blind) === false) return;
      } catch (error) {
        recordRefusal(trace, label, error);
        return;
      }
      const bAdded = blind.getMutationCount() - bBefore;
      trace.push(label);
      const rBefore = ref.getMutationCount();
      let rAdded = 0;
      try {
        fn(ref);
        rAdded = ref.getMutationCount() - rBefore;
      } catch (error) {
        recordRefusal(trace, 'reference ' + label, error);
      }
      if (bAdded > 0) {
        undoStack.push({ blindCount: bAdded, refCount: rAdded });
        redoStack.length = 0;
      }
    };

    for (let s = 0; s < steps; s++) {
      if (s === attachAt && !attached) {
        attachReader(blind);
        attached = true;
        trace.push('ATTACH_READER');
      }

      const visible = blind.getForEntity(ENTITY).filter(set => !set.predefined);
      const r = rand();
      if (r < 0.24) {
        const set = visible.length && rand() < 0.35 ? pick(visible).name : pick(sets);
        const prop = pick(props);
        const val = pick(VALS);
        runOp(`set(${set}.${prop}=${val})`, v => { v.setProperty(ENTITY, set, prop, val, PropertyValueType.Label); });
      } else if (r < 0.54) {
        // renameProperty — strongly bias source toward visible sets/props so chained renames & moves fire densely
        const srcSet = visible.length && rand() < 0.9 ? pick(visible) : undefined;
        const fromSet = srcSet ? srcSet.name : pick(sets);
        const toSet = pick(sets);
        const mode = rand();
        const fromProp = srcSet && srcSet.properties.length ? pick(srcSet.properties).name : pick(props);
        const toProp = pick(props);
        const from = mode < 0.4 ? { psetName: fromSet } : { psetName: fromSet, propName: fromProp };
        const to = mode < 0.4 ? { psetName: toSet } : mode < 0.7 ? { psetName: fromSet, propName: toProp } : { psetName: toSet, propName: toProp };
        runOp(
          `rename(${from.psetName}${from.propName ? '.' + from.propName : ''}->${to.psetName}${to.propName ? '.' + to.propName : ''})`,
          v => { v.renameProperty([ENTITY], from, to); },
        );
      } else if (r < 0.63) {
        const srcSet = visible.length && rand() < 0.85 ? pick(visible) : undefined;
        const set = srcSet ? srcSet.name : pick(sets);
        const prop = srcSet && srcSet.properties.length ? pick(srcSet.properties).name : pick(props);
        runOp(`delProp(${set}.${prop})`, v => v.deleteProperty(ENTITY, set, prop) !== null);
      } else if (r < 0.70) {
        const set = pick(sets);
        const prop = pick(props);
        const val = pick(VALS);
        runOp(`createSet(${set}[${prop}=${val}])`, v => {
          v.createPropertySet(ENTITY, set, [{ name: prop, value: val, type: PropertyValueType.Label }]);
        });
      } else if (r < 0.76) {
        const set = visible.length && rand() < 0.5 ? pick(visible).name : pick(sets);
        runOp(`delSet(${set})`, v => { v.deletePropertySet(ENTITY, set); });
      } else if (r < 0.84) {
        // Detach a source set by GlobalId (before or after blind edits/renames)
        const [set, gid] = pick(DETACH_TARGETS);
        runOp(`detach(${set}#${gid})`, v => { v.deletePropertySet(ENTITY, set, { globalId: gid }); });
      } else if (r < 0.90) {
        const restoreWithReader = attached || rand() < 0.5;
        const snapBlind = snapshotOverlay(blind, { sourceContentHash: SOURCE_HASH });
        const nextBlind = new MutablePropertyView(null, 'm');
        if (restoreWithReader) {
          attachReader(nextBlind);
          attached = true;
        }
        restoreOverlay(nextBlind, snapBlind, { sourceContentHash: SOURCE_HASH });
        blind = nextBlind;

        const snapRef = snapshotOverlay(ref, { sourceContentHash: SOURCE_HASH });
        const nextRef = new MutablePropertyView(null, 'm');
        attachReader(nextRef);
        restoreOverlay(nextRef, snapRef, { sourceContentHash: SOURCE_HASH });
        ref = nextRef;
        trace.push(`snapshotRestore(reader=${restoreWithReader})`);
      } else if (r < 0.94) {
        const frame = undoStack.pop();
        if (!frame) continue;
        let blindRows: Mutation[] = [];
        try {
          blindRows = undoLastOp(blind, frame.blindCount);
          trace.push(`undo(${frame.blindCount})`);
        } catch (error) {
          recordRefusal(trace, 'undo', error);
          continue;
        }
        let refRows: Mutation[] = [];
        if (frame.refCount > 0) {
          try {
            refRows = undoLastOp(ref, frame.refCount);
          } catch (error) {
            recordRefusal(trace, 'reference undo', error);
          }
        }
        redoStack.push({ blindRows, refRows });
      } else if (r < 0.97) {
        const frame = redoStack.pop();
        if (!frame) continue;
        try {
          redoOp(blind, frame.blindRows);
          trace.push(`redo(${frame.blindRows.length})`);
        } catch (error) {
          recordRefusal(trace, 'redo', error);
          continue;
        }
        if (frame.refRows.length > 0) {
          try {
            redoOp(ref, frame.refRows);
          } catch (error) {
            recordRefusal(trace, 'reference redo', error);
          }
        }
        undoStack.push({ blindCount: frame.blindRows.length, refCount: frame.refRows.length });
      } else {
        const nextType = rand() < 0.5 ? 'IfcWallStandardCase' : 'IfcWall';
        runOp(`retype(${nextType})`, v => { v.setEntityType(ENTITY, nextType); });
      }
    }

    let refused = false;
    try {
      blind.refuseBlindEdits(ENTITY, () => baseSets(), () => [...PREDEFINED_NAMES]);
    } catch (err) {
      refused = true;
      expect(String(err)).toMatch(/Cannot export/);
    }

    if (refused) {
      totalRefused++;
      continue;
    }

    const blindCanon = canonical(blind);
    const lining = blindCanon.find(s => s.name === 'Lining');
    const expectedLining = {
      name: 'Lining',
      predefined: true,
      properties: [{ name: 'LiningDepth', value: 40, type: PropertyValueType.Real, dataType: 'IFCLENGTHMEASURE', unit: 'MM' }],
    };
    const predefinedChange = blind.getEffectiveChanges(ENTITY).find(c => c.setName === 'Lining' || c.setName === 'EmptyPredefined');
    if (JSON.stringify(lining) !== JSON.stringify(expectedLining) || blindCanon.find(s => s.name === 'EmptyPredefined') !== undefined || predefinedChange !== undefined) {
      if (failures.length < 25) failures.push(`[PREDEFINED] seq=${seq} trace=${trace.join(' -> ')}\n  change=${JSON.stringify(predefinedChange)}\n  blind=${JSON.stringify(blindCanon)}`);
      continue;
    }

    const refCanon = canonical(ref);
    if (JSON.stringify(blindCanon) !== JSON.stringify(refCanon)) {
      if (failures.length < 25) {
        failures.push(`[MISMATCH] seq=${seq} trace=${trace.join(' -> ')}\n  blind=${JSON.stringify(blindCanon)}\n  ref  =${JSON.stringify(refCanon)}`);
      }
    } else {
      totalMatched++;
    }
  }

  expect(failures, `Found ${failures.length} failures (matched=${totalMatched}, refused=${totalRefused}):\n${failures.join('\n')}`).toEqual([]);
  expect(totalRefused).toBeGreaterThan(50);
  expect(totalMatched).toBeGreaterThan(50);
}

describe('blind edits + late reader fixed-seed fuzz (#14977)', () => {
  it('never silently drops members or loses types/units across 2,000 ordinary-set sequences (including GlobalId detaches)', () => {
    runFuzz(0x14977, 2000, ORDINARY_SETS, ORDINARY_PROPS);
  }, 60_000);

  it('never leaks predefined-set edits or silently drops members across 1,000 mixed sequences', () => {
    runFuzz(0x14977b, 1000, ALL_SETS, ALL_PROPS);
  }, 60_000);

  it('never falsely refuses unambiguous blind sequences (detach by GlobalId or delete by name before rewrite+rename) across 1,000 sequences', () => {
    const rand = mulberry32(0x14977c);
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
    const safeTargets = ['Pset_Y', 'Pset_Z', 'Pset_W'] as const;
    const failures: string[] = [];

    for (let seq = 0; seq < 1000; seq++) {
      let blind = new MutablePropertyView(null, 'm');
      let ref = new MutablePropertyView(null, 'm');
      attachReader(ref);
      const trace: string[] = [];
      const both = (label: string, fn: (v: MutablePropertyView) => void) => {
        fn(blind);
        fn(ref);
        trace.push(label);
      };

      // Choose a cleared source set: either detach all its source GlobalIds, delete it by name, or use a fresh set name.
      const clearedKind = rand();
      let setName: string;
      if (clearedKind < 0.35) {
        setName = 'Pset_X';
        both('detach(Pset_X#g-x)', v => v.deletePropertySet(ENTITY, 'Pset_X', { globalId: 'g-x' }));
      } else if (clearedKind < 0.55) {
        setName = 'Pset_Dup';
        both('detach(Pset_Dup#g-dup1)', v => v.deletePropertySet(ENTITY, 'Pset_Dup', { globalId: 'g-dup1' }));
        both('detach(Pset_Dup#g-dup2)', v => v.deletePropertySet(ENTITY, 'Pset_Dup', { globalId: 'g-dup2' }));
      } else if (clearedKind < 0.8) {
        setName = rand() < 0.5 ? 'Pset_X' : 'Pset_Other';
        both(`delSet(${setName})`, v => v.deletePropertySet(ENTITY, setName));
      } else {
        setName = pick(safeTargets);
      }

      // Author property via setProperty or createPropertySet while still blind.
      const prop = pick(['A', 'B', 'Depth', 'K', 'D'] as const);
      if (rand() < 0.5) {
        both(`set(${setName}.${prop}=mine)`, v => v.setProperty(ENTITY, setName, prop, 'mine', PropertyValueType.Label));
      } else {
        both(`createSet(${setName}[${prop}=mine])`, v => v.createPropertySet(ENTITY, setName, [{ name: prop, value: 'mine', type: PropertyValueType.Label }]));
      }

      // Apply 1..3 unambiguous renames (within set, cross-set to a free target, or whole-set rename to a free target),
      // optionally snapshot/restoring and attaching the reader mid-way or at the end.
      let curSet = setName;
      let curProp: string = prop;
      let attached = false;
      const renames = 1 + Math.floor(rand() * 3);
      for (let step = 0; step < renames; step++) {
        if (!attached && rand() < 0.4) {
          attachReader(blind);
          attached = true;
          trace.push('ATTACH_READER');
        }
        const kind = rand();
        if (kind < 0.34) {
          const nextProp = pick(['B2', 'B3', 'C'] as const);
          if (nextProp !== curProp) {
            both(`rename(${curSet}.${curProp}->${curSet}.${nextProp})`, v => v.renameProperty([ENTITY], { psetName: curSet, propName: curProp }, { psetName: curSet, propName: nextProp }));
            curProp = nextProp;
          }
        } else if (kind < 0.67) {
          const nextSet = pick(safeTargets);
          const nextProp = pick(['B2', 'B3', 'C'] as const);
          if (nextSet !== curSet || nextProp !== curProp) {
            both(`rename(${curSet}.${curProp}->${nextSet}.${nextProp})`, v => v.renameProperty([ENTITY], { psetName: curSet, propName: curProp }, { psetName: nextSet, propName: nextProp }));
            curSet = nextSet;
            curProp = nextProp;
          }
        } else {
          const nextSet = pick(safeTargets);
          if (nextSet !== curSet) {
            both(`rename(${curSet}->${nextSet})`, v => v.renameProperty([ENTITY], { psetName: curSet }, { psetName: nextSet }));
            curSet = nextSet;
          }
        }
        if (rand() < 0.3) {
          const snapB = snapshotOverlay(blind, { sourceContentHash: SOURCE_HASH });
          const nextB = new MutablePropertyView(null, 'm');
          if (attached || rand() < 0.5) { attachReader(nextB); attached = true; }
          restoreOverlay(nextB, snapB, { sourceContentHash: SOURCE_HASH });
          blind = nextB;
          const snapR = snapshotOverlay(ref, { sourceContentHash: SOURCE_HASH });
          const nextR = new MutablePropertyView(null, 'm');
          attachReader(nextR);
          restoreOverlay(nextR, snapR, { sourceContentHash: SOURCE_HASH });
          ref = nextR;
          trace.push(`snapshotRestore(reader=${attached})`);
        }
      }
      if (!attached && rand() < 0.6) {
        attachReader(blind);
        attached = true;
        trace.push('ATTACH_READER');
      }

      try {
        blind.refuseBlindEdits(ENTITY, () => baseSets(), () => [...PREDEFINED_NAMES]);
      } catch (err) {
        if (failures.length < 25) failures.push(`[FALSE_REFUSAL] seq=${seq} trace=${trace.join(' -> ')} err=${String(err)}`);
        continue;
      }
      const bCanon = canonical(blind);
      const rCanon = canonical(ref);
      if (JSON.stringify(bCanon) !== JSON.stringify(rCanon)) {
        if (failures.length < 25) failures.push(`[MISMATCH] seq=${seq} trace=${trace.join(' -> ')}\n  blind=${JSON.stringify(bCanon)}\n  ref  =${JSON.stringify(rCanon)}`);
      }
    }

    expect(failures, `Found ${failures.length} false refusals or mismatches:\n${failures.join('\n')}`).toEqual([]);
  }, 60_000);

  it('matches reader-first oracle or refuses across 5,000 equal-weight sequences covering all orders of blind write, detach, delete, rename, rewrite, attach, snapshot, undo, redo', () => {
    const plainBase = (): PropertySet[] => [
      ...baseSets(),
      { name: 'Pset_Empty', globalId: 'g-empty', properties: [] },
    ];
    const attachPlain = (v: MutablePropertyView) => {
      v.setOnDemandExtractor(() => plainBase());
      v.setPredefinedSetNames(() => [...PREDEFINED_NAMES]);
    };
    const canonicalPlain = (v: MutablePropertyView) => v.getForEntity(ENTITY, () => plainBase())
      .map(set => ({
        name: set.name,
        predefined: Boolean(set.predefined),
        properties: [...set.properties]
          .map(p => ({ name: p.name, value: p.value, type: p.type, dataType: p.dataType ?? null, unit: p.unit ?? null }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || Number(a.predefined) - Number(b.predefined) || JSON.stringify(a.properties).localeCompare(JSON.stringify(b.properties)));

    const sets = ['Pset_X', 'Pset_Y', 'Pset_Z', 'Pset_Other', 'Pset_Dup', 'Pset_Empty', 'Lining'] as const;
    const props = ['A', 'B', 'B2', 'Depth', 'K', 'D', 'N'] as const;
    const detaches: ReadonlyArray<readonly [string, string]> = [...DETACH_TARGETS, ['Pset_Empty', 'g-empty']];
    const rand = mulberry32(0x149770);
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

    let refused = 0;
    let matched = 0;
    const failures: string[] = [];

    for (let seq = 0; seq < 5000; seq++) {
      let blind = new MutablePropertyView(null, 'm');
      let ref = new MutablePropertyView(null, 'm');
      attachPlain(ref);
      const steps = 4 + Math.floor(rand() * 8);
      let attached = false;
      const undoStack: Array<{ blindCount: number; refCount: number }> = [];
      const redoStack: Array<{ blindRows: Mutation[]; refRows: Mutation[] }> = [];
      const trace: string[] = [];

      const runOp = (label: string, fn: (v: MutablePropertyView) => boolean | void) => {
        const bBefore = blind.getMutationCount();
        try { if (fn(blind) === false) return; } catch (error) { recordRefusal(trace, label, error); return; }
        const bAdded = blind.getMutationCount() - bBefore;
        trace.push(label);
        const rBefore = ref.getMutationCount();
        let rAdded = 0;
        try { fn(ref); rAdded = ref.getMutationCount() - rBefore; } catch (error) { recordRefusal(trace, 'reference ' + label, error); }
        if (bAdded > 0) { undoStack.push({ blindCount: bAdded, refCount: rAdded }); redoStack.length = 0; }
      };

      for (let s = 0; s < steps; s++) {
        const vis = blind.getForEntity(ENTITY).filter(set => !set.predefined);
        const kind = Math.floor(rand() * 9);
        if (kind === 0) {
          const set = vis.length && rand() < 0.4 ? pick(vis).name : pick(sets);
          const prop = pick(props), val = pick(VALS);
          runOp(`set(${set}.${prop}=${val})`, v => { v.setProperty(ENTITY, set, prop, val, PropertyValueType.Label); });
        } else if (kind === 1) {
          if (!attached) { attachPlain(blind); attached = true; trace.push('ATTACH_READER'); }
        } else if (kind === 2) {
          const [set, gid] = pick(detaches);
          runOp(`detach(${set}#${gid})`, v => { v.deletePropertySet(ENTITY, set, { globalId: gid }); });
        } else if (kind === 3) {
          const set = vis.length && rand() < 0.5 ? pick(vis).name : pick(sets);
          runOp(`delSet(${set})`, v => { v.deletePropertySet(ENTITY, set); });
        } else if (kind === 4) {
          const src = vis.length && rand() < 0.85 ? pick(vis) : undefined;
          const fromSet = src ? src.name : pick(sets), toSet = pick(sets);
          const fromProp = src && src.properties.length ? pick(src.properties).name : pick(props), toProp = pick(props);
          const mode = rand();
          const from = mode < 0.4 ? { psetName: fromSet } : { psetName: fromSet, propName: fromProp };
          const to = mode < 0.4 ? { psetName: toSet } : mode < 0.7 ? { psetName: fromSet, propName: toProp } : { psetName: toSet, propName: toProp };
          runOp(`rename(${from.psetName}${from.propName ? '.' + from.propName : ''}->${to.psetName}${to.propName ? '.' + to.propName : ''})`,
            v => { v.renameProperty([ENTITY], from, to); });
        } else if (kind === 5) {
          const set = pick(sets), prop = pick(props), val = pick(VALS);
          runOp(`createSet(${set}[${prop}=${val}])`, v => { v.createPropertySet(ENTITY, set, [{ name: prop, value: val, type: PropertyValueType.Label }]); });
        } else if (kind === 6) {
          const src = vis.length && rand() < 0.85 ? pick(vis) : undefined;
          const set = src ? src.name : pick(sets);
          const prop = src && src.properties.length ? pick(src.properties).name : pick(props);
          runOp(`delProp(${set}.${prop})`, v => v.deleteProperty(ENTITY, set, prop) !== null);
        } else if (kind === 7) {
          const frame = undoStack.pop();
          if (!frame) continue;
          let blindRows: Mutation[] = [], refRows: Mutation[] = [];
          try { blindRows = undoLastOp(blind, frame.blindCount); } catch (error) { recordRefusal(trace, 'undo', error); continue; }
          if (frame.refCount > 0) {
            try { refRows = undoLastOp(ref, frame.refCount); } catch (error) {
              recordRefusal(trace, 'reference undo', error);
            }
          }
          trace.push(`undo(${frame.blindCount}/${frame.refCount})`);
          redoStack.push({ blindRows, refRows });
        } else if (rand() < 0.5 && redoStack.length) {
          const frame = redoStack.pop()!;
          try { redoOp(blind, frame.blindRows); } catch (error) { recordRefusal(trace, 'redo', error); continue; }
          if (frame.refRows.length > 0) {
            try { redoOp(ref, frame.refRows); } catch (error) {
              recordRefusal(trace, 'reference redo', error);
            }
          }
          trace.push(`redo(${frame.blindRows.length}/${frame.refRows.length})`);
          undoStack.push({ blindCount: frame.blindRows.length, refCount: frame.refRows.length });
        } else {
          const withReader = attached || rand() < 0.5;
          const sb = snapshotOverlay(blind, { sourceContentHash: SOURCE_HASH });
          blind = new MutablePropertyView(null, 'm');
          if (withReader) { attachPlain(blind); attached = true; }
          restoreOverlay(blind, sb, { sourceContentHash: SOURCE_HASH });
          const sr = snapshotOverlay(ref, { sourceContentHash: SOURCE_HASH });
          ref = new MutablePropertyView(null, 'm');
          attachPlain(ref);
          restoreOverlay(ref, sr, { sourceContentHash: SOURCE_HASH });
          trace.push(`snap(r=${withReader})`);
        }
      }

      let isRefused = false;
      try {
        blind.refuseBlindEdits(ENTITY, () => plainBase(), () => [...PREDEFINED_NAMES]);
      } catch (err) {
        isRefused = true;
        expect(String(err)).toMatch(/Cannot export/);
      }
      if (isRefused) { refused++; continue; }

      const bc = canonicalPlain(blind), rc = canonicalPlain(ref);
      if (JSON.stringify(bc) !== JSON.stringify(rc)) {
        if (failures.length < 25) failures.push(`[MISMATCH] seq=${seq} trace=${trace.join(' -> ')}\n  blind=${JSON.stringify(bc)}\n  ref  =${JSON.stringify(rc)}`);
      } else {
        matched++;
      }
    }

    expect(failures, `Found ${failures.length} failures (matched=${matched}, refused=${refused}):\n${failures.join('\n')}`).toEqual([]);
    expect(refused).toBeGreaterThan(200);
    expect(matched).toBeGreaterThan(2000);
  }, 60_000);

  it('refuses blind write -> GlobalId detach -> rename (all 5 orders, including non-file member and late reader before rename) and lifts refusal on undo', () => {
    const fileBase = (): PropertySet[] => [{
      name: 'S', globalId: 'g1', properties: [
        { name: 'A', value: 'a', type: PropertyValueType.Label },
        { name: 'K', value: 'k', type: PropertyValueType.Label },
      ],
    }];
    const cases: Array<[string, (v: MutablePropertyView, attach: () => void) => void]> = [
      ['set S.A, detach g1, set S.B, rename S->Y', (v, attach) => {
        v.setProperty(1, 'S', 'A', 'old', PropertyValueType.Label);
        v.deletePropertySet(1, 'S', { globalId: 'g1' });
        attach();
        v.setProperty(1, 'S', 'B', 'new', PropertyValueType.Label);
        v.renameProperty([1], { psetName: 'S' }, { psetName: 'Y' });
      }],
      ['set S.A, detach g1, rename S.A->Y.B', (v, attach) => {
        v.setProperty(1, 'S', 'A', 'old', PropertyValueType.Label);
        v.deletePropertySet(1, 'S', { globalId: 'g1' });
        attach();
        v.renameProperty([1], { psetName: 'S', propName: 'A' }, { psetName: 'Y', propName: 'B' });
      }],
      ['set S.A, detach g1, rename S->Y', (v, attach) => {
        v.setProperty(1, 'S', 'A', 'old', PropertyValueType.Label);
        v.deletePropertySet(1, 'S', { globalId: 'g1' });
        attach();
        v.renameProperty([1], { psetName: 'S' }, { psetName: 'Y' });
      }],
      ['set S.N (non-file), detach g1, set S.B, rename S->Y', (v, attach) => {
        v.setProperty(1, 'S', 'N', 'old', PropertyValueType.Label);
        v.deletePropertySet(1, 'S', { globalId: 'g1' });
        attach();
        v.setProperty(1, 'S', 'B', 'new', PropertyValueType.Label);
        v.renameProperty([1], { psetName: 'S' }, { psetName: 'Y' });
      }],
      ['set S.N (non-file), detach g1, rename S.N->Y.B', (v, attach) => {
        v.setProperty(1, 'S', 'N', 'old', PropertyValueType.Label);
        v.deletePropertySet(1, 'S', { globalId: 'g1' });
        attach();
        v.renameProperty([1], { psetName: 'S', propName: 'N' }, { psetName: 'Y', propName: 'B' });
      }],
    ];
    for (const attachBeforeRename of [false, true]) {
      for (const [label, run] of cases) {
        const v = new MutablePropertyView(null, 'm');
        run(v, attachBeforeRename ? () => v.setOnDemandExtractor(fileBase) : () => {});
        v.setOnDemandExtractor(fileBase);
        expect(() => v.refuseBlindEdits(1), `${label} (attachBeforeRename=${attachBeforeRename})`).toThrow(/Cannot export/);
      }
    }

    // Undoing the mixed rename + detach lifts the refusal and leaves S with its edited/added member intact.
    const v = new MutablePropertyView(null, 'm');
    v.setProperty(1, 'S', 'N', 'old', PropertyValueType.Label);
    const det = v.deletePropertySet(1, 'S', { globalId: 'g1' });
    v.renameProperty([1], { psetName: 'S', propName: 'N' }, { psetName: 'Y', propName: 'B' });
    const renameRows = v.getMutations().slice(-2);
    v.setOnDemandExtractor(fileBase);
    expect(() => v.refuseBlindEdits(1)).toThrow(/Cannot export/);
    for (const m of [...renameRows].reverse()) replayPropertyMutation(v, m, 'undo', true);
    v.replayRecord(det, 'undo', () => v.restoreSetOverlay(det.setOverlay!.before));
    expect(() => v.refuseBlindEdits(1)).not.toThrow();
    expect(v.getForEntity(1).map(s => [s.name, s.properties.map(p => [p.name, p.value])])).toEqual([
      ['S', [['A', 'a'], ['K', 'k'], ['N', 'old']]],
    ]);
  });

  it('does not falsely refuse reader-attached edits after an unrelated blind edit on the same element (#14977)', () => {
    const file = (): PropertySet[] => [
      {
        name: 'X', globalId: 'gx', properties: [
          { name: 'A', value: 'a', type: PropertyValueType.Label, dataType: 'IFCIDENTIFIER' },
          { name: 'B', value: 'b', type: PropertyValueType.Label },
        ],
      },
      { name: 'O', globalId: 'go', properties: [{ name: 'K', value: 'k', type: PropertyValueType.Label }] },
    ];
    const sequences: Array<[string, (v: MutablePropertyView) => void]> = [
      ['set X.A -> detach X -> set X.A', v => {
        v.setProperty(1, 'X', 'A', 'n', PropertyValueType.Label);
        v.deletePropertySet(1, 'X', { globalId: 'gx' });
        v.setProperty(1, 'X', 'A', 'n', PropertyValueType.Label);
      }],
      ['set X.A -> createPropertySet X -> rename X -> Y', v => {
        v.setProperty(1, 'X', 'A', 'n', PropertyValueType.Label);
        v.createPropertySet(1, 'X', [{ name: 'C', value: 'c', type: PropertyValueType.Label }]);
        v.renameProperty([1], { psetName: 'X' }, { psetName: 'Y' });
      }],
      ['rename O.K -> X.K -> rename X -> O', v => {
        v.renameProperty([1], { psetName: 'O', propName: 'K' }, { psetName: 'X', propName: 'K' });
        v.renameProperty([1], { psetName: 'X' }, { psetName: 'O' });
      }],
    ];
    for (const [label, run] of sequences) {
      const blindFirst = new MutablePropertyView(null, 'm');
      const readerFirst = new MutablePropertyView(null, 'm');
      readerFirst.setOnDemandExtractor(file);
      // One unrelated blind edit on W before attaching the reader.
      blindFirst.setProperty(1, 'W', 'w', '1', PropertyValueType.Label);
      readerFirst.setProperty(1, 'W', 'w', '1', PropertyValueType.Label);
      blindFirst.setOnDemandExtractor(file);
      run(blindFirst);
      run(readerFirst);
      expect(() => blindFirst.refuseBlindEdits(1, file, []), label).not.toThrow();
      const norm = (v: MutablePropertyView) => v.getForEntity(1, file).map(s => [
        s.name,
        s.properties.map(p => [p.name, p.value, p.type, p.dataType ?? null, p.unit ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      expect(norm(blindFirst), label).toEqual(norm(readerFirst));
    }
  });
});
