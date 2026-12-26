/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fixed-seed fuzz tests for blind edits followed by late reader attachment (#14977).
 *
 * Applies random sequences of property/set operations (set, delete, create set,
 * delete set, rename set, rename/move property, retype, snapshot/restore, undo,
 * redo) once with a property reader attached from the start and once starting
 * without a reader (attaching it mid-sequence or only at export).
 *
 * Invariant: either `refuseBlindEdits` throws a clear refusal error, or the
 * effective property sets (set names, member names, values, types, dataTypes,
 * units) match the reader-first view identically — never silently dropping
 * members, losing source types/units, or modifying predefined sets.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, type PropertySet } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayPropertyMutation } from './property-replay.js';
import type { Mutation } from './types.js';

const ENTITY = 8;
const SOURCE_HASH = `sha256:${'0'.repeat(64)}`;
const PREDEFINED_NAMES = ['Lining', 'EmptyPredefined'] as const;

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
    .sort((a, b) => a.name.localeCompare(b.name) || Number(a.predefined) - Number(b.predefined));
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

const ORDINARY_SETS = ['Pset_X', 'Pset_Y', 'Pset_Z', 'Pset_W', 'Pset_Other'] as const;
const ALL_SETS = [...ORDINARY_SETS, 'Lining', 'EmptyPredefined'] as const;
const ORDINARY_PROPS = ['A', 'B', 'B2', 'B3', 'Depth', 'K'] as const;
const ALL_PROPS = [...ORDINARY_PROPS, 'LiningDepth'] as const;
const VALS = ['v1', 'v2', 'new'] as const;

function runFuzz(seed: number, sequences: number, sets: readonly string[], props: readonly string[]) {
  const rand = mulberry32(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

  let totalRefused = 0;
  let totalMatched = 0;
  let totalDiverged = 0;
  const failures: string[] = [];

  for (let seq = 0; seq < sequences; seq++) {
    let blind = new MutablePropertyView(null, 'm');
    let ref = new MutablePropertyView(null, 'm');
    attachReader(ref);

    const steps = 4 + Math.floor(rand() * 7); // 4..10 operations
    // ~25% never attach before export, ~75% attach mid-sequence
    const attachAt = rand() < 0.25 ? steps + 1 : 1 + Math.floor(rand() * (steps - 1));
    let attached = false;
    let refDivergedByRefusal = false;
    const undoStack: Array<{ blindCount: number; refCount: number }> = [];
    const redoStack: Array<{ blindRows: Mutation[]; refRows: Mutation[] }> = [];
    const trace: string[] = [];

    const runOp = (label: string, fn: (v: MutablePropertyView) => boolean | void) => {
      const bBefore = blind.getMutationCount();
      try {
        if (fn(blind) === false) return;
      } catch {
        return;
      }
      const bAdded = blind.getMutationCount() - bBefore;
      trace.push(label);
      const rBefore = ref.getMutationCount();
      let rAdded = 0;
      if (!refDivergedByRefusal) {
        try {
          fn(ref);
          rAdded = ref.getMutationCount() - rBefore;
        } catch {
          refDivergedByRefusal = true;
        }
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
      if (r < 0.26) {
        const set = visible.length && rand() < 0.35 ? pick(visible).name : pick(sets);
        const prop = pick(props);
        const val = pick(VALS);
        runOp(`set(${set}.${prop}=${val})`, v => { v.setProperty(ENTITY, set, prop, val, PropertyValueType.Label); });
      } else if (r < 0.58) {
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
      } else if (r < 0.68) {
        const srcSet = visible.length && rand() < 0.85 ? pick(visible) : undefined;
        const set = srcSet ? srcSet.name : pick(sets);
        const prop = srcSet && srcSet.properties.length ? pick(srcSet.properties).name : pick(props);
        runOp(`delProp(${set}.${prop})`, v => v.deleteProperty(ENTITY, set, prop) !== null);
      } else if (r < 0.75) {
        const set = pick(sets);
        const prop = pick(props);
        const val = pick(VALS);
        runOp(`createSet(${set}[${prop}=${val}])`, v => {
          v.createPropertySet(ENTITY, set, [{ name: prop, value: val, type: PropertyValueType.Label }]);
        });
      } else if (r < 0.82) {
        const set = visible.length && rand() < 0.5 ? pick(visible).name : pick(sets);
        runOp(`delSet(${set})`, v => { v.deletePropertySet(ENTITY, set); });
      } else if (r < 0.89) {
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
        } catch {
          continue;
        }
        let refRows: Mutation[] = [];
        if (!refDivergedByRefusal && frame.refCount > 0) {
          try {
            refRows = undoLastOp(ref, frame.refCount);
          } catch {
            refDivergedByRefusal = true;
          }
        }
        redoStack.push({ blindRows, refRows });
      } else if (r < 0.97) {
        const frame = redoStack.pop();
        if (!frame) continue;
        try {
          redoOp(blind, frame.blindRows);
          trace.push(`redo(${frame.blindRows.length})`);
        } catch {
          continue;
        }
        if (!refDivergedByRefusal && frame.refRows.length > 0) {
          try {
            redoOp(ref, frame.refRows);
          } catch {
            refDivergedByRefusal = true;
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
    const predefinedChange = blind.getEffectiveChanges(ENTITY).find(c => 'psetName' in c && (c.psetName === 'Lining' || c.psetName === 'EmptyPredefined'));
    if (JSON.stringify(lining) !== JSON.stringify(expectedLining) || blindCanon.find(s => s.name === 'EmptyPredefined') !== undefined || predefinedChange !== undefined) {
      if (failures.length < 25) failures.push(`[PREDEFINED] seq=${seq} trace=${trace.join(' -> ')}\n  change=${JSON.stringify(predefinedChange)}\n  blind=${JSON.stringify(blindCanon)}`);
      continue;
    }

    if (refDivergedByRefusal) {
      totalDiverged++;
    } else {
      const refCanon = canonical(ref);
      if (JSON.stringify(blindCanon) !== JSON.stringify(refCanon)) {
        if (failures.length < 25) {
          failures.push(`[MISMATCH] seq=${seq} trace=${trace.join(' -> ')}\n  blind=${JSON.stringify(blindCanon)}\n  ref  =${JSON.stringify(refCanon)}`);
        }
      } else {
        totalMatched++;
      }
    }
  }

  expect(failures, `Found ${failures.length} failures (matched=${totalMatched}, refused=${totalRefused}, diverged=${totalDiverged}):\n${failures.join('\n')}`).toEqual([]);
  expect(totalRefused).toBeGreaterThan(50);
  expect(totalMatched).toBeGreaterThan(50);
}

describe('blind edits + late reader fixed-seed fuzz (#14977)', () => {
  it('never silently drops members or loses types/units across 2,000 ordinary-set sequences', () => {
    runFuzz(0x14977, 2000, ORDINARY_SETS, ORDINARY_PROPS);
  }, 60_000);

  it('never leaks predefined-set edits or silently drops members across 1,000 mixed sequences', () => {
    runFuzz(0x14977b, 1000, ALL_SETS, ALL_PROPS);
  }, 60_000);
});
