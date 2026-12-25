/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A layer published from the full journal, applied to the file, gives the set that the session
 * lists: without the edits that were undone, and with those that a new set kept (#14827).
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { changeSetToOps } from './change-set-to-ops.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayPropertyMutation } from './property-replay.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { Mutation } from './types.js';

const SET = 'P', NAMES = ['A', 'B', 'C', 'D'], { Real } = PropertyValueType, { Count } = QuantityType;
type Members = Record<string, number>;
type View = MutablePropertyView;
type Step = (view: View) => Mutation | null;

const opsOf = (mutations: Mutation[]) => changeSetToOps(
  { id: 'c', name: 't', createdAt: 0, applied: true, mutations }, { globalIdOf: id => `element-${id}` }).ops;

/** The members of the set after the layer is applied to a file that has `file`. */
function published(view: View, file: Members | null): Members {
  let members: Record<string, unknown> = { ...file };
  for (const op of opsOf(view.getMutations())) {
    if (op.op === 'tombstone-component') members = {};
    if (op.op === 'set-component') members = { ...members, ...op.values };
  }
  return Object.fromEntries(Object.entries(members).filter(([, value]) => value !== null)) as Members;
}

describe.each(['property', 'quantity'] as const)('%s sets', kind => {
  const isProperty = kind === 'property';
  function open(file: Members | null): View {
    const view = new MutablePropertyView(null, 'm'), rows = Object.entries(file ?? {});
    view.setOnDemandExtractor(() => file ? [{ name: SET, globalId: 'p', properties: rows.map(([name, value]) => ({ name, value, type: Real })) }] : []);
    view.setQuantityExtractor(() => file ? [{ name: SET, globalId: 'q', quantities: rows.map(([name, value]) => ({ name, value, type: Count })) }] : []);
    return view;
  }
  const set = (name: string, value: number): Step => view => isProperty ? view.setProperty(1, SET, name, value, Real) : view.setQuantity(1, SET, name, value, Count);
  const remove = (name: string): Step => view => isProperty ? view.deleteProperty(1, SET, name) : view.deleteQuantity(1, SET, name);
  const drop: Step = view => isProperty ? view.deletePropertySet(1, SET) : view.deleteQuantitySet(1, SET);
  const create = (members: Members): Step => view => isProperty
    ? view.createPropertySet(1, SET, Object.entries(members).map(([name, value]) => ({ name, value, type: Real })))
    : view.createQuantitySet(1, SET, Object.entries(members).map(([name, value]) => ({ name, value, quantityType: Count })));
  function replay(view: View, record: Mutation, direction: 'undo' | 'redo'): void {
    if (record.setOverlay) view.restoreSetOverlay(record.setOverlay[direction === 'undo' ? 'before' : 'after']);
    else (isProperty ? replayPropertyMutation : replayQuantityMutation)(view, record, direction, true);
  }
  const listed = (view: View): Members => Object.fromEntries(isProperty
    ? view.getForEntity(1).flatMap(s => s.properties.map(p => [p.name, p.value]))
    : view.getQuantitiesForEntity(1).flatMap(s => s.quantities.map(q => [q.name, q.value]))) as Members;

  it('leaves out a member that was written into a deleted set and then undone', () => {
    const file = { A: 0 }, view = open(file);
    drop(view);
    const write = set('D', 3)(view)!;
    replay(view, write, 'undo');
    expect(listed(view)).toEqual({});
    expect(opsOf(view.getMutations())).toEqual([{ op: 'tombstone-component', entity: 'element-1', componentKey: `${isProperty ? 'pset' : 'qset'}:${SET}` }]);
    replay(view, write, 'redo');
    expect(published(view, file)).toEqual({ D: 3 });
  });

  it('leaves out an undone value, removal and new set', () => {
    for (const step of [set('A', 5), set('D', 5), remove('A'), create({ B: 5 })]) {
      const view = open({ A: 0 });
      replay(view, step(view)!, 'undo');
      expect(opsOf(view.getMutations())).toEqual([]);
    }
  });

  it('keeps the edits from before a new set, where the file has the set', () => {
    const file = { A: 0, C: 0 }, view = open(file);
    for (const step of [set('D', 7), remove('A'), create({ C: 9 })]) step(view);
    expect(listed(view)).toEqual({ C: 9, D: 7 });
    expect(published(view, file)).toEqual({ C: 9, D: 7 });
  });

  it('keeps a deleted member of the file deleted after a new set, when writing it again is undone', () => {
    const file = { A: 0, B: 0 }, view = open(file);
    for (const step of [set('B', 5), remove('B'), create({ C: 9 })]) step(view);
    const write = set('B', 7)(view)!;
    const agree = (members: Members) => {
      const reopened = open(file);
      reopened.importMutations(view.exportMutations());
      expect(listed(view)).toEqual(members);
      expect(listed(reopened)).toEqual(members);
      expect(published(view, file)).toEqual(members);
    };
    agree({ A: 0, B: 7, C: 9 });
    replay(view, write, 'undo');
    agree({ A: 0, C: 9 });
    replay(view, write, 'redo');
    agree({ A: 0, B: 7, C: 9 });
  });

  it('drops the edits from before a new set, where the session added or deleted the set', () => {
    const added = open(null), deleted = open({ A: 0 });
    for (const step of [set('D', 7), create({ C: 9 })]) step(added);
    for (const step of [drop, set('D', 7), create({ C: 9 })]) step(deleted);
    for (const [view, file] of [[added, null], [deleted, { A: 0 }]] as const) {
      expect(listed(view)).toEqual({ C: 9 });
      expect(published(view, file)).toEqual({ C: 9 });
    }
  });

  it('agrees with the list in 2000 fixed random sessions with undo and redo', () => {
    let state = 14827;
    const next = (below: number) => { // mulberry32
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % below;
    };
    const FILES: Array<Members | null> = [null, { A: 0 }, { C: 0 }, { A: 0, C: 0 }];
    for (let index = 0; index < 2000; index++) {
      const file = FILES[next(4)], view = open(file), what = [`session ${index}, file ${JSON.stringify(file)}`];
      const done: Mutation[] = [], undone: Mutation[] = [];
      for (let left = 2 + next(6); left > 0; left--) {
        const name = NAMES[next(4)], value = 1 + next(9), at = next(9);
        if (at > 6) {
          const [from, to, direction] = at === 7 ? [done, undone, 'undo'] as const : [undone, done, 'redo'] as const, record = from.pop();
          if (!record) continue;
          what.push(direction);
          replay(view, record, direction);
          to.push(record);
          continue;
        }
        const members = Object.fromEntries(NAMES.filter(() => next(3) === 0).concat(name).map(member => [member, 1 + next(9)]));
        const [text, step] = at < 3 ? [`${name}=${value}`, set(name, value)] : at === 3 ? [`delete ${name}`, remove(name)]
          : at === 4 ? ['drop', drop] : [`create ${JSON.stringify(members)}`, create(members)];
        what.push(text);
        const record = step(view);
        if (record) { done.push(record); undone.length = 0; }
      }
      expect(published(view, file), what.join(', ')).toEqual(listed(view));
    }
  });
});

describe.each(['file', 'session'] as const)('an element of the %s', origin => {
  type Move = 'edit' | 'delete' | 'undo' | 'redo';
  /** A host with an undo stack: undoing a deletion restores the element, redoing it deletes it again. */
  function run(moves: readonly Move[]) {
    const view = new MutablePropertyView(null, 'm'), done: Array<{ undo(): void; redo(): void }> = [], undone: typeof done = [];
    const id = origin === 'file' ? 1 : view.createEntity('IfcWall', []).expressId;
    let name: string | undefined, edits = 0;
    const act = (step: { undo(): void; redo(): void }) => { done.push(step); undone.length = 0; };
    for (const move of moves) {
      if (move === 'edit' && !view.isDeleted(id)) {
        const before = name, after = `name ${++edits}`;
        view.setAttribute(id, 'Name', after, before);
        name = after;
        act({
          undo: () => { name = before; if (before === undefined) view.removeAttributeMutation(id, 'Name'); else view.setAttribute(id, 'Name', before, undefined, true); },
          redo: () => { name = after; view.setAttribute(id, 'Name', after, undefined, true); },
        });
      } else if (move === 'delete' && !view.isDeleted(id)) {
        const added = view.getNewEntity(id);
        view.deleteEntity(id);
        act({ undo: () => { if (added) view.restoreNewEntity(added); else view.restoreFromTombstone(id); }, redo: () => { view.deleteEntity(id); } });
      } else if (move === 'undo' && done.length) { const step = done.pop()!; step.undo(); undone.push(step); }
      else if (move === 'redo' && undone.length) { const step = undone.pop()!; step.redo(); done.push(step); }
    }
    const entity = `element-${id}`, inFile = origin === 'file';
    const expected = view.isDeleted(id) ? (inFile ? [{ op: 'tombstone-entity', entity }] : []) : [
      ...(inFile ? [] : [{ op: 'add-entity', entity, ifcType: undefined }]),
      ...(name === undefined ? [] : [{ op: 'set-component', entity, componentKey: 'attr:core', values: { Name: name } }]),
    ];
    return { ops: opsOf(view.getMutations()), expected, deleted: view.isDeleted(id), name };
  }

  it.each<{ moves: Move[]; deleted: boolean; name?: string }>([
    { moves: ['delete'], deleted: true },
    { moves: ['delete', 'undo'], deleted: false },
    { moves: ['delete', 'undo', 'redo'], deleted: true },
    { moves: ['delete', 'undo', 'edit'], deleted: false, name: 'name 1' },
    { moves: ['delete', 'undo', 'edit', 'undo'], deleted: false },
    { moves: ['delete', 'undo', 'edit', 'undo', 'redo'], deleted: false, name: 'name 1' },
    { moves: ['delete', 'undo', 'delete'], deleted: true },
    { moves: ['delete', 'undo', 'delete', 'undo'], deleted: false },
    { moves: ['delete', 'undo', 'delete', 'undo', 'redo'], deleted: true },
    { moves: ['edit', 'delete', 'undo'], deleted: false, name: 'name 1' },
    { moves: ['edit', 'delete', 'undo', 'edit', 'delete', 'undo'], deleted: false, name: 'name 2' },
  ])('is published as the session has it after $moves', ({ moves, deleted, name }) => {
    const result = run(moves);
    expect(result.deleted).toBe(deleted);
    if (!deleted) expect(result.name).toBe(name);
    expect(result.ops).toEqual(result.expected);
  });

  it('is published as the session has it after every sequence of up to six steps', () => {
    let sequences: Move[][] = [[]];
    for (let length = 1; length <= 6; length++) {
      sequences = sequences.flatMap(moves => (['edit', 'delete', 'undo', 'redo'] as const).map(move => [...moves, move]));
      for (const moves of sequences) {
        const { ops, expected } = run(moves);
        expect(ops, moves.join(', ')).toEqual(expected);
      }
    }
  });
});
