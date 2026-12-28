/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #6232 D4: every edit that enters history is filed in the active change set
 * (`recordHistory`), undo takes it out, redo files it back where it was; the
 * first edit with no active set starts "Unsaved changes". Plus the set
 * actions the Change sets panel uses: rename, delete, import returning an id.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType } from '@ifc-lite/data';
import { ChangeSetManager, MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { createStore } from 'zustand/vanilla';
import { useViewerStore, type ViewerState } from '@/store/index.js';
import { fixtureModel } from '@/test/store-fixture';
import { markCostRelationshipMutation, pushCreateEntityUndo } from './mutation-cost-undo.js';
import { recordHistory } from './mutation-history-record.js';
import { mutationsSince, undoStackLengths } from './mutation-batch-tags.js';
import { createMutationSlice as createColdMutationSlice } from './mutationSlice.lazy.js';

const UNSAVED_CHANGE_SET_NAME = 'Unsaved changes';
const initial = useViewerStore.getState();
const store = () => useViewerStore.getState();
const ids = (id: string) => store().changeSets.get(id)?.mutations.map((m) => m.id) ?? [];

function install(): MutablePropertyView {
  const view = new MutablePropertyView(null, 'A');
  useViewerStore.setState({
    models: new Map([['A', fixtureModel('A')]]), activeModelId: 'A',
    mutationViews: new Map([['A', view]]), undoStacks: new Map(), redoStacks: new Map(),
    mutationBatchTags: new Map(), dirtyModels: new Set(), mutationVersion: 0,
    changeSets: new Map(), activeChangeSetId: null, editEnabled: true, collabRoomId: null,
  });
  return view;
}

/** A change-set action, asserted to exist, so its absence fails as an assertion rather than a TypeError. */
function action<K extends 'renameChangeSet' | 'deleteChangeSet'>(name: K): ViewerState[K] {
  const fn = store()[name];
  assert.equal(typeof fn, 'function', `the slice has ${name}`);
  return fn;
}

function edit(entityId: number, value: string): Mutation {
  const mutation = store().setProperty('A', entityId, 'Pset_Test', 'Code', value, PropertyValueType.Label);
  assert.ok(mutation);
  return mutation;
}

describe('change sets collect the edits that enter history (#6232 D4)', () => {
  beforeEach(install);
  afterEach(() => useViewerStore.setState(initial));

  for (const collection of ['undo stack', 'change set']) {
    it(`#15259 recording successive edits bounds old ${collection} entries copied by spread`, () => {
      const id = store().createChangeSet('Script');
      let state: Parameters<typeof recordHistory>[0] = {
        undoStacks: new Map(), redoStacks: new Map(), dirtyModels: new Set(), mutationVersion: 0,
        changeSets: store().changeSets, activeChangeSetId: id,
      };
      const count = 256;
      const edits = Array.from({ length: count }, (_, i): Mutation => ({
        id: String(i), type: 'UPDATE_ATTRIBUTE', attributeName: 'Name', newValue: String(i),
        modelId: 'A', entityId: i + 1, timestamp: i,
      }));

      // Both old spreads consume the entire iterator. Count just the previous
      // published array, excluding incoming edits and unrelated store work.
      const iterate = Array.prototype[Symbol.iterator];
      let watched: Mutation[] | undefined;
      let visits = 0;
      try {
        Array.prototype[Symbol.iterator] = function (this: unknown[]) {
          if (this === watched) visits += this.length;
          return iterate.call(this);
        };
        for (let i = 0; i < count; i++) {
          watched = collection === 'undo stack' ? state.undoStacks.get('A') : state.changeSets.get(id)?.mutations;
          state = { ...state, ...recordHistory(state, 'A', [edits[i]]) };
        }
      } finally {
        Array.prototype[Symbol.iterator] = iterate;
      }
      assert.ok(visits <= 4 * count, `copied ${visits} old ${collection} entries for ${count} edits`);
      assert.deepEqual(state.undoStacks.get('A')?.map(m => m.id), edits.map(m => m.id));
      assert.deepEqual(state.changeSets.get(id)?.mutations.map(m => m.id), edits.map(m => m.id));
    });
  }

  it('#15259 publishes each suffix immediately and keeps old snapshots across batch, undo, redo and branch', () => {
    const id = store().createChangeSet('Script');
    const mutations = Array.from({ length: 64 }, (_, i) => edit(i + 1, String(i)));
    const before = store();
    const stack = before.undoStacks.get('A')!;
    const set = before.changeSets.get(id)!;
    const updates: ViewerState[] = [];
    const unsubscribe = useViewerStore.subscribe((next, prev) => {
      if (next.undoStacks !== prev.undoStacks) updates.push(next);
    });
    try {
      mutations.push(edit(65, 'next'));
      store().editTogether(() => mutations.push(edit(66, 'a'), edit(67, 'b')));
    } finally {
      unsubscribe();
    }
    assert.equal(updates.length, 2);
    for (const [i, next] of updates.entries()) {
      const previous = i === 0 ? before : updates[0];
      const end = i === 0 ? 65 : 67;
      const added = mutations.slice(i === 0 ? 64 : 65, end);
      assert.deepEqual(mutationsSince(next.undoStacks, undoStackLengths(previous.undoStacks)), added.map(m => m.id));
      assert.notEqual(next.undoStacks.get('A'), previous.undoStacks.get('A'));
      assert.notEqual(next.changeSets, previous.changeSets);
      assert.notEqual(next.changeSets.get(id), previous.changeSets.get(id));
      assert.equal(next.changeSets.get(id)?.mutations.length, end);
      assert.equal(next.undoStacks.get('A')?.at(-1), added.at(-1));
      assert.equal(next.mutationVersion, previous.mutationVersion + 1);
      assert.ok(next.dirtyModels.has('A'));
    }
    const other = store().createChangeSet('Other');
    store().undo('A');
    assert.deepEqual(ids(id), mutations.slice(0, -1).map(m => m.id));
    store().redo('A');
    assert.deepEqual(ids(id), mutations.map(m => m.id));
    assert.deepEqual(ids(other), []);
    store().undo('A');
    const branch = edit(68, 'branch');
    assert.equal(store().canRedo('A'), false);
    assert.deepEqual(ids(other), [branch.id]);
    assert.deepEqual([stack].flat(), mutations.slice(0, 64));
    assert.equal(JSON.stringify(set.mutations), JSON.stringify(mutations.slice(0, 64)));
    assert.deepEqual(Object.keys(set.mutations), mutations.slice(0, 64).map((_, i) => String(i)));
    assert.deepEqual(updates[0].undoStacks.get('A')?.slice(), mutations.slice(0, 65));
    assert.deepEqual(updates[1].changeSets.get(id)?.mutations.map(m => m.id), mutations.map(m => m.id));
  });

  it('the first edit with no active set starts "Unsaved changes" and makes it active', () => {
    const first = edit(1, 'a');
    const [set] = store().changeSets.values();
    assert.equal(set.name, UNSAVED_CHANGE_SET_NAME);
    assert.equal(store().activeChangeSetId, set.id);
    assert.deepEqual(ids(set.id), [first.id]);
    edit(2, 'b');
    assert.equal(store().changeSets.size, 1, 'later edits join the same set');
  });

  it('edits land in whichever set is active', () => {
    const a = store().createChangeSet('A');
    const one = edit(1, 'a');
    const b = store().createChangeSet('B');
    const two = edit(2, 'b');
    store().setActiveChangeSet(a);
    const three = edit(3, 'c');
    assert.deepEqual(ids(a), [one.id, three.id]);
    assert.deepEqual(ids(b), [two.id]);
  });

  it('every recording path files its edit: attributes, psets, quantities, georef, batches, cost creates', () => {
    const id = store().createChangeSet('All');
    store().setAttribute('A', 1, 'Name', 'Wall', 'Old');
    store().createPropertySet('A', 1, 'Pset_New', []);
    store().setQuantity('A', 1, 'Qto_Test', 'Length', 2);
    store().setGeorefFields('A', 'mapConversion', [{ field: 'eastings', value: 10, oldValue: 0 }]);
    const view = store().mutationViews.get('A')!;
    const batch = [view.setProperty(5, 'Pset_Bulk', 'X', '1', PropertyValueType.Label), view.setProperty(6, 'Pset_Bulk', 'X', '1', PropertyValueType.Label)];
    store().recordMutationBatch('A', batch);
    pushCreateEntityUndo(useViewerStore.setState, 'A', 42, 'IFCCOSTITEM');
    const recorded = store().undoStacks.get('A')!.map((m) => m.id);
    assert.equal(recorded.length, 9, 'the georef edit also records its two completed coordinates (northings, orthogonalHeight)');
    assert.deepEqual(ids(id), recorded, 'the set holds exactly what history holds, in order');
  });

  it('undo takes a whole batch out of its set and redo puts it back in order, even after switching sets', () => {
    const origin = store().createChangeSet('Origin');
    const single = edit(1, 'a');
    const view = store().mutationViews.get('A')!;
    const batch = [1, 2, 3].map((n) => view.setProperty(10 + n, 'Pset_Bulk', 'X', `${n}`, PropertyValueType.Label));
    store().recordMutationBatch('A', batch);
    assert.deepEqual(ids(origin), [single.id, ...batch.map((m) => m.id)]);

    store().undo('A');
    assert.deepEqual(ids(origin), [single.id], 'one undo removes the whole batch');
    const other = store().createChangeSet('Other');
    store().redo('A');
    assert.deepEqual(ids(origin), [single.id, ...batch.map((m) => m.id)], 'redo files it back where it came from');
    assert.deepEqual(ids(other), [], 'not into the set that is active now');
  });

  it('redo of an edit whose set was discarded files it in the active set', () => {
    const doomed = store().createChangeSet('Doomed');
    const mutation = edit(1, 'a');
    store().undo('A');
    action('deleteChangeSet')(doomed);
    assert.equal(store().activeChangeSetId, null, 'deleting the active set clears it');
    store().redo('A');
    const [set] = store().changeSets.values();
    assert.equal(set.name, UNSAVED_CHANGE_SET_NAME);
    assert.deepEqual(ids(set.id), [mutation.id]);
  });

  it('a new edit after undo leaves the undone edit out of every set', () => {
    const id = store().createChangeSet('Set');
    edit(1, 'a');
    store().undo('A');
    const kept = edit(2, 'b');
    assert.deepEqual(ids(id), [kept.id]);
  });
});

describe('change set actions (#6232 D4)', () => {
  beforeEach(install);
  afterEach(() => useViewerStore.setState(initial));

  it('rename keeps the set, its edits and the active choice', () => {
    const id = store().createChangeSet('Draft');
    const mutation = edit(1, 'a');
    action('renameChangeSet')(id, 'Final');
    assert.equal(store().changeSets.get(id)?.name, 'Final');
    assert.deepEqual(ids(id), [mutation.id]);
    assert.equal(store().activeChangeSetId, id);
    action('renameChangeSet')('missing', 'x');
    assert.equal(store().changeSets.size, 1);
  });

  it('delete drops the set but not the edits; deleting another set keeps the active one', () => {
    const a = store().createChangeSet('A');
    edit(1, 'a');
    const b = store().createChangeSet('B');
    action('deleteChangeSet')(a);
    assert.equal(store().changeSets.has(a), false);
    assert.equal(store().activeChangeSetId, b);
    assert.equal(store().undoStacks.get('A')?.length, 1, 'history is untouched');
  });

  it('activating an unknown set is ignored', () => {
    const id = store().createChangeSet('A');
    store().setActiveChangeSet('missing');
    assert.equal(store().activeChangeSetId, id);
  });

  it('export then import round-trips the edits into a new, inactive set and returns its id', () => {
    const id = store().createChangeSet('Share');
    edit(1, 'a');
    edit(2, 'b');
    const json = store().exportChangeSet(id);
    assert.ok(json);
    const imported = store().importChangeSet(json);
    assert.ok(imported);
    assert.notEqual(imported, id);
    const copy = store().changeSets.get(imported);
    assert.equal(copy?.name, 'Share');
    assert.deepEqual(copy?.mutations, store().changeSets.get(id)?.mutations);
    assert.equal(store().activeChangeSetId, id);
  });

  it('imports the main export format for a created entity carrying only its IFC class (#10795)', () => {
    const mutation = { id: 'created-wall', type: 'CREATE_ENTITY', timestamp: 10, modelId: 'ifc', entityId: 89, entityType: 'IfcWall' };
    const json = JSON.stringify({
      version: 1,
      changeSet: { id: 'original', name: 'Created entity', createdAt: 10, mutations: [mutation], applied: false },
      exportedAt: 11,
    });
    const imported = store().importChangeSet(json);
    assert.ok(imported);
    assert.deepEqual(store().changeSets.get(imported)?.mutations, [mutation]);
  });

  it('re-imports its own export of a NaN quantity and an empty property name (#10795 review)', () => {
    const quantity = { id: 'nan-volume', type: 'UPDATE_QUANTITY', timestamp: 10, modelId: 'A', entityId: 4, psetName: 'Qto_SpaceBaseQuantities', propName: 'NetVolume', newValue: Number.NaN };
    const unnamed = { id: 'empty-name', type: 'CREATE_PROPERTY', timestamp: 11, modelId: 'A', entityId: 4, psetName: 'Pset_Test', propName: '', newValue: 'x' };
    const qset = { id: 'nan-qset', type: 'CREATE_QUANTITY', timestamp: 12, modelId: 'A', entityId: 4, psetName: 'Qto_Test', newValue: [{ name: 'Area', value: Number.POSITIVE_INFINITY }] };
    const unnamedSet = { id: 'empty-set', type: 'CREATE_PROPERTY_SET', timestamp: 13, modelId: 'A', entityId: 4, psetName: '', newValue: [{ name: '', value: 'y' }] };
    const rows = [quantity, unnamed, qset, unnamedSet];
    useViewerStore.setState({ changeSets: new Map([['source', { id: 'source', name: 'Own export', createdAt: 9, mutations: rows as unknown as Mutation[], applied: false }]]) });
    const imported = store().importChangeSet(store().exportChangeSet('source')!);
    assert.ok(imported);
    assert.deepEqual(store().changeSets.get(imported)?.mutations, rows, 'every number and name survives');
  });

  it('keeps non-finite and finite numbers when an imported set is exported again (#15630)', () => {
    const base = { timestamp: 10, modelId: 'A', entityId: 4, psetName: 'Qto_Test' };
    const mutations: Mutation[] = [
      { ...base, id: 'nan', type: 'UPDATE_QUANTITY', propName: 'Area', oldValue: Number.NEGATIVE_INFINITY, newValue: Number.NaN },
      { ...base, id: 'inf', type: 'UPDATE_QUANTITY', propName: 'Length', oldValue: 5, newValue: Number.POSITIVE_INFINITY },
      { ...base, id: 'neg', type: 'CREATE_QUANTITY', propName: 'Depth', newValue: Number.NEGATIVE_INFINITY },
      { ...base, id: 'five', type: 'CREATE_QUANTITY', propName: 'Count', newValue: 5 },
    ];
    let id = 'source';
    useViewerStore.setState({ changeSets: new Map([[id, { id, name: 'Saved', createdAt: 9, mutations, applied: false }]]) });
    for (let round = 1; round <= 2; round++) {
      const json = store().exportChangeSet(id);
      assert.ok(json);
      const file: { version: number; changeSet: { id: string; name: string; createdAt: number } } = JSON.parse(json);
      assert.deepEqual([file.version, file.changeSet.id, file.changeSet.name, file.changeSet.createdAt], [1, id, 'Saved', 9]);
      const imported = store().importChangeSet(json);
      assert.ok(imported);
      assert.deepEqual(store().changeSets.get(imported)?.mutations, mutations, `round ${round}`);
      id = imported;
    }
    assert.equal(store().exportChangeSet('missing'), null);
  });

  it('refuses to export a set without the authoring runtime rather than lose its numbers (#15630)', () => {
    const cold = createStore<ViewerState>((...args) => ({ ...createColdMutationSlice(...args) } as ViewerState));
    assert.equal(cold.getState().exportChangeSet('missing'), null);
    cold.setState({ changeSets: new Map([['s', { id: 's', name: 'S', createdAt: 1, mutations: [], applied: false }]]) });
    assert.throws(() => cold.getState().exportChangeSet('s'), /not loaded yet \(exportChangeSet\)/);
  });

  it('imports the non-finite numbers of a ChangeSetManager export beside its other edits (#15630)', () => {
    const base = { timestamp: 10, modelId: 'A', entityId: 4, psetName: 'Qto_Test' };
    const mutations: Mutation[] = [
      { ...base, id: 'inf', type: 'UPDATE_QUANTITY', propName: 'Length', oldValue: Number.NaN, newValue: Number.POSITIVE_INFINITY },
      { ...base, id: 'nan', type: 'CREATE_QUANTITY', propName: 'Area', newValue: Number.NaN },
      { ...base, id: 'real', type: 'UPDATE_PROPERTY', propName: 'Load', newValue: Number.NEGATIVE_INFINITY },
      { ...base, id: 'name', type: 'UPDATE_ATTRIBUTE', attributeName: 'Name', newValue: 'Wall' },
    ];
    const manager = new ChangeSetManager();
    const { id } = manager.createChangeSet('Shared');
    for (const mutation of mutations) manager.addMutation(mutation);
    const imported = store().importChangeSet(manager.exportChangeSet(id));
    assert.ok(imported);
    assert.deepEqual(store().changeSets.get(imported)?.mutations, mutations);
  });

  it('still refuses an empty IFC class or entity type on import (#10795 review)', () => {
    const rows = [
      { id: 'c', type: 'CREATE_ENTITY', timestamp: 1, modelId: 'A', entityId: 5, attributeName: '' },
      { id: 't', type: 'UPDATE_ENTITY_TYPE', timestamp: 1, modelId: 'A', entityId: 5, entityType: '' },
    ];
    for (const row of rows) {
      const json = JSON.stringify({ version: 1, changeSet: { id: 'x', name: 'x', createdAt: 1, mutations: [row], applied: false } });
      assert.equal(store().importChangeSet(json), null, row.type);
    }
  });

  it('import returns null for text that is not a change set', () => {
    for (const text of ['not json', '{}', '{"changeSet":{"name":"x"}}', 'null']) {
      assert.equal(store().importChangeSet(text), null, text);
    }
    assert.equal(store().changeSets.size, 0);
  });
});

describe('history removals also leave the change sets (#6232 D4 review)', () => {
  beforeEach(install);
  afterEach(() => useViewerStore.setState(initial));

  /** A set holding edits on A (entities 1, 2) and B (entity 3), and one imported set that history knows nothing of. */
  function seed() {
    useViewerStore.setState({
      models: new Map([['A', fixtureModel('A')], ['B', fixtureModel('B', { idOffset: 1000 })]]),
      mutationViews: new Map([['A', new MutablePropertyView(null, 'A')], ['B', new MutablePropertyView(null, 'B')]]),
    });
    const id = store().createChangeSet('Work');
    const a1 = edit(1, 'a');
    const a2 = edit(2, 'b');
    const b1 = store().setProperty('B', 3, 'Pset_Test', 'Code', 'c', PropertyValueType.Label);
    assert.ok(b1);
    const foreign = store().importChangeSet(store().exportChangeSet(id)!);
    assert.ok(foreign);
    return { id, a1, a2, b1, foreign };
  }

  it('a cost-relationship rewrite (which wipes the model\'s history) empties its edits from the set, leaving other models\'', () => {
    const { id, b1 } = seed();
    markCostRelationshipMutation(useViewerStore.setState, 'A');
    assert.deepEqual(store().undoStacks.get('A'), []);
    assert.deepEqual(ids(id), [b1.id], 'nothing listed that can no longer be undone');
  });

  it('clearMutations drops that model\'s edits from every set, imported ones included only by matching id', () => {
    const { id, b1, foreign } = seed();
    store().clearMutations('A');
    assert.deepEqual(ids(id), [b1.id]);
    assert.deepEqual(ids(foreign), [b1.id], 'the imported copy holds the same edits, so it drops the same ones');
  });

  it('clearAllMutations empties the sets but keeps the sets', () => {
    const { id } = seed();
    store().clearAllMutations();
    assert.deepEqual(ids(id), []);
    assert.equal(store().changeSets.has(id), true);
  });

  it('a peer edit that clears an entity\'s local history takes it out of the set', () => {
    const { id, a2, b1 } = seed();
    store().invalidateHistoryForEntity('A', 1);
    assert.deepEqual(ids(id), [a2.id, b1.id]);
  });

  it('removing a model prunes its edits from the sets', () => {
    const { id, b1 } = seed();
    store().clearMutationView('A');
    assert.deepEqual(ids(id), [b1.id]);
  });
});
