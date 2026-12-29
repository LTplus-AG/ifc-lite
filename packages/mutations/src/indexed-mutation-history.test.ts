// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { cooperativeOverlay } from './cooperative-overlay-access.js';
import {
  finishHistory, forkHistory, historyBefore, historyForEntity, historyRow, indexedHistory, liveHistoryAfter, purgeEntityHistory, replaceHistoryRow, restoreEntityHistory,
} from './indexed-mutation-history.js';
import { replayPropertyMutation } from './property-replay.js';
import type { Mutation } from './types.js';

it('#8452 indexes single-row entity journals without allocating a Set per authored record', () => {
  const view = new MutablePropertyView(null, 'singleton-journal');
  for (let i = 0; i < 35; i++) view.createEntity('IfcCartesianPoint', [[i, 0, 0]]);
  const rows = [...view.getMutations()];
  const OriginalSet = globalThis.Set;
  let allocations = 0;
  let journal: ReturnType<typeof indexedHistory>;
  vi.stubGlobal('Set', new Proxy(OriginalSet, {
    construct(target, args, newTarget) {
      allocations++;
      return Reflect.construct(target, args, newTarget);
    },
  }));
  try { journal = indexedHistory(rows); }
  finally { vi.unstubAllGlobals(); }
  expect(allocations).toBe(0);
  expect([...journal!]).toEqual(rows);
  // Promotion to multiple rows must retain exact entity lookup and removal.
  const first = rows[0]!;
  const second = { ...first, id: first.id + '-second' };
  journal!.push(second);
  expect(historyForEntity(journal!, first.entityId)).toEqual([first, second]);
  expect(purgeEntityHistory(journal!, first.entityId)).toEqual([first, second]);
  expect([...journal!]).toEqual(rows.slice(1));
});

it('#8452 replacing a bounded join profile does not read unrelated journal records', () => {
  const view = new MutablePropertyView(null, 'bounded-delete');
  const profile = view.createEntity('IfcRectangleProfileDef', [null, null, null, 2, 0.3]);
  for (let i = 0; i < 200; i++) view.createEntity('IfcCartesianPoint', [[i, 0, 0]]);
  let reads = 0;
  const journal = view.getMutations();
  for (const row of journal.slice(1)) {
    const id = row.entityId;
    Object.defineProperty(row, 'entityId', { configurable: true, enumerable: true, get() { reads++; return id; } });
  }
  view.runAtomic(draft => { draft.deleteEntity(profile.expressId); });
  expect(reads).toBe(0);
  expect(view.getMutationsForEntity(profile.expressId).map(row => row.type)).toEqual(['DELETE_ENTITY']);
  expect(view.getNewEntityCount()).toBe(200);
});

it('#8452 compound undo restores removed journal rows in exact order with detached nested drafts', () => {
  const view = new MutablePropertyView(null, 'journal-undo');
  const ids = Array.from({ length: 6 }, (_, i) => view.createEntity('IfcCartesianPoint', [[i, 0, 0]]).expressId);
  const before = structuredClone(view.getMutations());
  const entities = structuredClone(view.getNewEntities());
  recordCompoundMutation(view, draft => draft.runAtomic(inner => {
    inner.deleteEntity(ids[3]!); inner.deleteEntity(ids[1]!);
    inner.createEntity('IfcCartesianPoint', [[100, 0, 0]]);
  }));
  const after = structuredClone(view.getMutations());
  expect(after.filter(row => row.type === 'CREATE_ENTITY').map(row => row.entityId)).toEqual([ids[0], ids[2], ids[4], ids[5], 7]);
  expect(undoRecordedMutationOperations(view, 1, () => { throw Error('Expected compound undo'); })).toBeGreaterThan(0);
  expect(view.getMutations()).toEqual(before);
  expect(view.getNewEntities()).toEqual(entities);
  const state = cooperativeOverlay(view).capture();
  expect(JSON.parse(view.exportMutations()).mutations).toEqual(state.mutationHistory);
});

it('#8452 restores an edited journal row whose original successor was removed by the same compound operation', () => {
  const view = new MutablePropertyView(null, 'journal-successor');
  const a = view.createEntity('IfcCartesianPoint', [[1, 0, 0]]).expressId;
  const b = view.createEntity('IfcCartesianPoint', [[2, 0, 0]]).expressId;
  const before = structuredClone(view.getMutations());
  recordCompoundMutation(view, draft => {
    draft.getMutations()[0]!.attributeName = 'changed in draft';
    draft.deleteEntity(b);
  });
  undoRecordedMutationOperations(view, 1, () => { throw Error('Expected compound undo'); });
  expect(view.getMutations()).toEqual(before);
  expect(view.getNewEntities().map(row => row.expressId)).toEqual([a, b]);
});


it('#8452 clones appended journal rows as one detached batch without visiting old history', () => {
  const view = new MutablePropertyView(null, 'journal-batch');
  for (let i = 0; i < 200; i++) view.createEntity('IfcCartesianPoint', [[i, 0, 0]]);
  let retained: ReturnType<MutablePropertyView['getMutations']>[number] | undefined;
  const clones = vi.spyOn(globalThis, 'structuredClone');
  let rowClones = 0, batches = 0;
  try {
    view.runAtomic(draft => {
      for (let i = 0; i < 35; i++) draft.createEntity('IfcCartesianPoint', [[i, 1, 0]]);
      retained = draft.getMutations(234)[0];
    });
    for (const [value] of clones.mock.calls) {
      if (value && typeof value === 'object' && 'type' in value && value.type === 'CREATE_ENTITY') rowClones++;
      if (Array.isArray(value) && value.length === 35 && value.every(row => row.type === 'CREATE_ENTITY')) batches++;
    }
  } finally { clones.mockRestore(); }
  expect(rowClones).toBe(0);
  expect(batches).toBe(1);
  expect(view.getMutationCount()).toBe(235);
  expect(retained).toBeDefined();
  retained!.attributeName = 'changed after publication';
  expect(view.getMutations().at(-1)?.attributeName).not.toBe('changed after publication');
});

describe('the rows of one element in order (#14640)', () => {
  /** Ask for every element's rows before and after each of its rows, and compare with a plain walk over the journal. */
  function expectCurrent(journal: Mutation[], when: string): void {
    const rows = [...journal], ids = (list: Iterable<Mutation>) => Array.from(list, row => row.id);
    for (const [at, row] of rows.entries()) {
      const own = (list: Mutation[]) => list.filter(other => other.entityId === row.entityId);
      expect(ids(historyForEntity(journal, row.entityId)), `rows, ${when}`).toEqual(ids(own(rows)));
      expect(ids(historyBefore(journal, row)), `rows before ${at}, ${when}`).toEqual(ids(own(rows.slice(0, at))).reverse());
      expect(ids(liveHistoryAfter(journal, row)), `live rows after ${at}, ${when}`).toEqual(ids(own(rows.slice(at + 1)).filter(other => !other.undone)));
      expect(historyRow(journal, row.id)).toEqual(row);
    }
  }
  const edit = (id: string, entityId = 1, undone?: true): Mutation => ({ id, type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId: 'm', entityId, attributeName: 'Name', newValue: id, ...(undone && { undone }) });

  it('stay current through every write to the journal', () => {
    const journal = indexedHistory([edit('a'), edit('b'), edit('x', 2), edit('c')]);
    const step = (when: string, write: (rows: Mutation[]) => unknown, rows = journal) => { write(rows); expectCurrent(rows, when); };
    step('at the start', () => {});
    step('a row is added', rows => rows.push(edit('d')));
    step('an undone row is added', rows => rows.push(edit('e', 1, true), edit('y', 2)));
    step('a row in the middle is undone', rows => replaceHistoryRow(rows, edit('b', 1, true)));
    step('it is undone again', rows => replaceHistoryRow(rows, edit('b', 1, true)));
    step('it is redone', rows => replaceHistoryRow(rows, edit('b')));
    step('the last row is redone', rows => replaceHistoryRow(rows, edit('e')));
    step('a row goes to another element', rows => replaceHistoryRow(rows, edit('c', 2)));
    step('a row is deleted', rows => { delete rows[1]; });
    step('a row is replaced by index', rows => { rows[0] = edit('f'); });
    step('rows are spliced', rows => rows.splice(1, 1, edit('g'), edit('h', 2, true)));
    step('a row of another type is added', rows => rows.push({ ...edit('t'), type: 'UPDATE_ENTITY_TYPE' }, edit('u')));
    const draft = forkHistory(journal);
    step('a draft begins', () => {}, draft);
    step('the draft undoes a row', rows => replaceHistoryRow(rows, edit('f', 1, true)), draft);
    step('the draft adds a row', rows => rows.push(edit('i')), draft);
    let taken: Mutation[] = [];
    step('the draft takes the rows of an element out', rows => { taken = purgeEntityHistory(rows, 2); }, draft);
    expect(taken.length).toBeGreaterThan(1);
    expectCurrent(journal, 'the draft is not published');
    step('the draft puts them back', rows => restoreEntityHistory(rows, 2, taken), draft);
    step('the draft takes one row of three out', rows => { taken = purgeEntityHistory(rows, 1, 'UPDATE_ENTITY_TYPE'); }, draft);
    expect(taken.map(row => row.id)).toEqual(['t']);
    step('the draft puts it back', rows => restoreEntityHistory(rows, 1, taken), draft);
    step('the draft takes the other element out', rows => purgeEntityHistory(rows, 1), draft);
    finishHistory(journal, draft)!.publish();
    expectCurrent(journal, 'the draft is published');
    expect(historyForEntity(journal, 1)).toEqual([]);
    step('everything is taken out', rows => rows.splice(0));
    step('rows are added again', rows => rows.push(edit('j'), edit('k')));
  });

  it('stay current through clear, import, transactions and a second model', () => {
    const open = (model: string) => new MutablePropertyView(null, model), first = open('A'), second = open('B');
    const journalOf = (view: MutablePropertyView) => cooperativeOverlay(view).capture().mutationHistory;
    const check = (when: string) => { expectCurrent(journalOf(first), `first model, ${when}`); expectCurrent(journalOf(second), `second model, ${when}`); };
    const write = (view: MutablePropertyView, value: string) => view.setProperty(1, 'Pset_A', 'Note', value, PropertyValueType.Label);
    const undo = (view: MutablePropertyView, row: Mutation) => replayPropertyMutation(view, row, 'undo', true);
    const rows = ['a', 'b', 'c'].map(value => write(first, value));
    write(second, 'x'); write(second, 'y');
    check('after edits');
    undo(first, rows[2]); check('after an undo');
    expect(first.getMutations().map(row => Boolean(row.undone))).toEqual([false, false, true]);
    expect(second.getMutations().some(row => row.undone)).toBe(false);
    const exported = first.exportMutations();
    second.importMutations(exported); check('after an import');
    first.clear(); check('after clear');
    const again = [write(first, 'd'), write(first, 'e')]; check('after edits behind clear');
    undo(first, again[1]); check('after an undo behind clear');
    first.runAtomic(draft => { undo(draft, again[0]); write(draft, 'f'); }); check('after a transaction');
    expect(first.getMutations().map(row => Boolean(row.undone))).toEqual([true, true, false]);
    recordCompoundMutation(first, draft => { write(draft, 'g'); write(draft, 'h'); }); check('after a recorded transaction');
    undoRecordedMutationOperations(first, 1, () => { throw Error('Expected compound undo'); }); check('after its undo');
  });

  const note = (value: string) => [{ name: 'Note', value, type: PropertyValueType.Label }];
  it.each<[string, (view: MutablePropertyView, value: string) => Mutation]>([
    ['one property', (view, value) => view.setProperty(1, 'Pset_A', 'Note', value, PropertyValueType.Label)],
    ['a whole set', (view, value) => view.createPropertySet(1, 'Pset_A', note(value))],
  ])('are not all visited by an undo or redo of %s', (_, write) => {
    /** Steps per undone and redone edit, counted as look-ups in maps, so that a busy machine changes nothing. */
    const stepsPerEdit = (edits: number) => {
      const view = new MutablePropertyView(null, 'm');
      const rows = Array.from({ length: edits }, (_, i) => write(view, `v${i}`));
      const replay = (row: Mutation, direction: 'undo' | 'redo') => {
        if (!row.setOverlay) return replayPropertyMutation(view, row, direction, true);
        const { before, after } = row.setOverlay;
        view.replayRecord(row, direction, () => view.restoreSetOverlay(direction === 'undo' ? before : after));
      };
      const lookUp = vi.spyOn(Map.prototype, 'get');
      try {
        for (const row of [...rows].reverse()) replay(row, 'undo');
        for (const row of rows) replay(row, 'redo');
        return lookUp.mock.calls.length / edits;
      } finally { lookUp.mockRestore(); }
    };
    const few = stepsPerEdit(30);
    expect(few).toBeGreaterThan(1);
    // Finding a row's place takes a few steps more when there are more rows; visiting them all takes ten times as many.
    expect(stepsPerEdit(300)).toBeLessThan(few * 3);
  });
});
