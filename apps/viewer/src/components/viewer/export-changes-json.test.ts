/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { configureMutationView } from '@/utils/configureMutationView';
import { changeOperations } from '@/lib/changes/change-operations';
import { revertChangeOperation } from '@/lib/changes/revert-change-operation';
import { inverseMutationTargets } from '@/store/slices/mutation-inverse-registry';
import { activeChangesJsonMutations, changedEntityIds } from './export-changes-json.js';

const initial = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initial));

test('#5902 JSON delta follows top Undo/Redo and excludes a discarded redo branch', () => {
  const view = new MutablePropertyView(null, 'A');
  const model = fixtureModel('A');
  useViewerStore.setState({ models: new Map([['A', model]]), activeModelId: 'A',
    mutationViews: new Map([['A', view]]), undoStacks: new Map(), redoStacks: new Map(),
    mutationBatchTags: new Map(), dirtyModels: new Set(), mutationVersion: 0,
    editEnabled: true, collabRoomId: null });
  const active = () => {
    return activeChangesJsonMutations('A', view.getMutations(), useViewerStore);
  };

  const first = useViewerStore.getState().setProperty('A', 101, 'Pset_Test', 'Status', 'draft', PropertyValueType.Label);
  assert.ok(first);
  assert.deepEqual(active().map(mutation => mutation.id), [first.id]);
  useViewerStore.getState().undo('A');
  assert.deepEqual(active(), [], 'the raw view still records the undone edit, but the delta does not');
  useViewerStore.getState().redo('A');
  assert.deepEqual(active().map(mutation => mutation.id), [first.id]);
  useViewerStore.getState().undo('A');
  const next = useViewerStore.getState().setProperty('A', 101, 'Pset_Test', 'ReviewCode', 'B1', PropertyValueType.Label);
  assert.ok(next);
  assert.deepEqual(active().map(mutation => mutation.id), [next.id], 'discarding Redo cannot revive its stale JSON record');
  const direct = view.setProperty(102, 'Pset_Test', 'Code', 'direct', PropertyValueType.Label);
  assert.deepEqual(active().map(mutation => mutation.id), [next.id, direct.id],
    'a direct view writer without undo bookkeeping remains in the delta');
});

/** The elements both changes-only exports hold: the JSON delta and the IFCX file. */
function exported(view: MutablePropertyView): number[] {
  const json = activeChangesJsonMutations('A', view.getMutations(), useViewerStore).map(mutation => mutation.entityId);
  assert.deepEqual([...changedEntityIds('A', view, useViewerStore)], json, 'JSON holds one record of each element, and IFCX the same elements');
  return json;
}
const state = () => useViewerStore.getState();
const edit = (element: number) => state().setProperty('A', element, 'Pset_Test', 'Code', 'x', PropertyValueType.Label);
const undo = () => state().undo('A');
const redo = () => state().redo('A');
/** A Bulk edit of two elements: one undo step. */
const batch = (view: MutablePropertyView) => state().recordMutationBatch('A',
  [101, 102].map(element => view.setProperty(element, 'Pset_Bulk', 'Code', 'x', PropertyValueType.Label)));
/** The Changes drawer's Revert of the edit of `element`. */
function revert(element: number, mode: 'undo' | 'inverse') {
  const operation = changeOperations(state().undoStacks, state().mutationBatchTags, inverseMutationTargets(useViewerStore))
    .find(({ mutations }) => mutations.some(mutation => mutation.entityId === element));
  assert.deepEqual(revertChangeOperation(useViewerStore, operation!), { ok: true, mode });
}

/** The first element the session adds. The file's own ones are 101 to 103. */
const ADDED = 201, HIGH = 301;
const FILE_IDS = [101, 102, 103];
const fileModel = () => {
  const model = fixtureModel('A');
  Object.assign(model.ifcDataStore!, { source: new Uint8Array(), entityIndex: { byType: new Map(),
    byId: new Map(FILE_IDS.map(expressId => [expressId, { expressId, type: 'IFCWALL' }])) } });
  return model;
};
const add = (view: MutablePropertyView) => state().pushCreateEntityUndo('A', view.createEntity('IFCWALL', []).expressId, 'IFCWALL');
const remove = (view: MutablePropertyView, element = 101) => {
  view.deleteEntity(element);
  state().recordMutationBatch('A', view.getMutations().slice(-1));
};
const removeAdded = (view: MutablePropertyView) => {
  const added = view.getNewEntity(ADDED)!;
  useViewerStore.setState(s => ({ removedNewEntities: new Map(s.removedNewEntities).set(`A:${ADDED}`, added) }));
  remove(view, ADDED);
};

const CASES: [string, (view: MutablePropertyView) => void, number[]][] = [
  ['an undone edit', () => { edit(101); undo(); }, []],
  ['a redone edit', () => { edit(101); undo(); redo(); }, [101]],
  ['an edit undone, redone and undone again', () => { edit(101); undo(); redo(); undo(); }, []],
  ['one of two undone edits redone', () => { edit(101); edit(102); undo(); undo(); redo(); }, [101]],
  ['an undone edit whose redo a new edit discarded', () => { edit(101); undo(); edit(102); }, [102]],
  ['an undone batch', view => { batch(view); undo(); }, []],
  ['a redone batch', view => { batch(view); undo(); redo(); }, [101, 102]],
  ['a reverted newest edit', () => { edit(101); revert(101, 'undo'); }, []],
  ['a reverted newest edit, redone', () => { edit(101); revert(101, 'undo'); redo(); }, [101]],
  ['a reverted older edit', () => { edit(101); edit(102); revert(101, 'inverse'); }, [102]],
  ['a reverted older edit whose Revert was undone', () => { edit(101); edit(102); revert(101, 'inverse'); undo(); }, [101, 102]],
  ['a reverted older edit whose Revert was undone and redone', () => { edit(101); edit(102); revert(101, 'inverse'); undo(); redo(); }, [102]],
  ['a reverted older batch whose Revert was undone', view => { batch(view); edit(103); revert(101, 'inverse'); undo(); }, [101, 102, 103]],
  ['an added element', add, [ADDED]],
  ['an added element, undone', view => { add(view); undo(); }, []],
  ['an added element, deleted again', view => { add(view); removeAdded(view); }, []],
  ['an added element whose deletion was undone', view => { add(view); removeAdded(view); undo(); }, [ADDED]],
  ['a deleted element of the file with an id above the added ones', view => {
    add(view);
    // Edits kept from an earlier session can have been numbered without knowing where the file ends.
    (state().models.get('A')!.ifcDataStore!.entityIndex.byId as unknown as Map<number, object>).set(HIGH, { expressId: HIGH, type: 'IFCWALL' });
    remove(view, HIGH);
  }, [ADDED, HIGH]],
  ['a deleted element, restored', view => { remove(view); undo(); }, []],
  ['a deleted element, redone', view => { remove(view); undo(); redo(); }, [101]],
  ['a deleted element, restored after a redo', view => { remove(view); undo(); redo(); undo(); }, []],
];
for (const [name, act, elements] of CASES) {
  test(`#14717 changes-only exports before and after the history is cleared: ${name}`, () => {
    const view = new MutablePropertyView(null, 'A');
    view.setExpressIdWatermark(ADDED - 1);
    useViewerStore.setState({ models: new Map([['A', fileModel()]]), activeModelId: 'A',
      mutationViews: new Map([['A', view]]), undoStacks: new Map(), redoStacks: new Map(),
      mutationBatchTags: new Map(), dirtyModels: new Set(), mutationVersion: 0, editEnabled: true, collabRoomId: null });
    act(view);
    assert.deepEqual(exported(view), elements);
    // A cost relationship edit clears the undo history; the values stay as they are.
    state().markCostRelationshipMutation('A');
    assert.equal(state().canUndo('A') || state().canRedo('A'), false);
    assert.deepEqual(exported(view), elements);
  });
}

const openA = (view: MutablePropertyView) => useViewerStore.setState({ models: new Map([['A', fileModel()]]), activeModelId: 'A',
  mutationViews: new Map([['A', view]]), undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(),
  dirtyModels: new Set(), mutationVersion: 0, editEnabled: true, collabRoomId: null });

test('#14717 the JSON delta holds the last deletion of an element, after the edit made in between', () => {
  const view = new MutablePropertyView(null, 'A');
  openA(view);
  const records = () => activeChangesJsonMutations('A', view.getMutations(), useViewerStore).map(({ id, type }) => [id, type]);
  remove(view); undo(); redo(); undo();
  const between = edit(101)!;
  remove(view);
  const deletions = view.getMutations().filter(({ type }) => type === 'DELETE_ENTITY');
  assert.equal(deletions.length, 3, 'the view records each deletion');
  const expected = [[between.id, 'CREATE_PROPERTY'], [deletions[2].id, 'DELETE_ENTITY']];
  assert.deepEqual(records(), expected);
  state().markCostRelationshipMutation('A');
  assert.deepEqual(records(), expected);
});

test('#14717 a saved overlay that replaces the edits of a view ends its marks', () => {
  const view = new MutablePropertyView(null, 'A'), source = { sourceContentHash: '0'.repeat(64) };
  openA(view);
  edit(101); edit(102);
  const saved = snapshotOverlay(view, source);
  undo(); undo();
  state().markCostRelationshipMutation('A');
  assert.deepEqual(exported(view), []);
  restoreOverlay(view, saved, { ...source, replace: true });
  assert.deepEqual(exported(view), [101, 102]);
  // Marks made after the restore count again.
  edit(103); undo();
  state().markCostRelationshipMutation('A');
  assert.deepEqual(exported(view), [101, 102]);
});

test('#14717 an undo in one model leaves the same saved edit in another model', () => {
  const [a, b] = ['A', 'B'].map(id => new MutablePropertyView(null, id));
  useViewerStore.setState({ models: new Map(['A', 'B'].map(id => [id, fixtureModel(id)])), activeModelId: 'A',
    mutationViews: new Map([['A', a], ['B', b]]), undoStacks: new Map(), redoStacks: new Map(),
    mutationBatchTags: new Map(), dirtyModels: new Set(), mutationVersion: 0, editEnabled: true, collabRoomId: null });
  edit(101);
  const source = { sourceContentHash: '0'.repeat(64) };
  restoreOverlay(b, snapshotOverlay(a, source), source);
  assert.equal(b.getMutations()[0].id, a.getMutations()[0].id, 'both hold one saved edit');
  undo();
  assert.deepEqual(exported(a), []);
  const elements = (view: MutablePropertyView) => activeChangesJsonMutations('B', view.getMutations(), useViewerStore).map(mutation => mutation.entityId);
  assert.deepEqual(elements(b), [101]);
  assert.deepEqual([...changedEntityIds('B', b, useViewerStore)], [101]);
});

/** A model opened on its own: it is in no `models` entry and goes by several ids. */
const openAlone = (views: Map<string, MutablePropertyView> = new Map()) => useViewerStore.setState({ models: new Map(),
  ifcDataStore: fileModel().ifcDataStore, mutationViews: views, undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(),
  dirtyModels: new Set(), mutationVersion: 0, editEnabled: true, collabRoomId: null });
const bound = (id: string) => {
  const view = new MutablePropertyView(null, id);
  configureMutationView(view, useViewerStore.getState().ifcDataStore!);
  return view;
};
/** What each id of the one model exports. */
const aloneExports = () => ['default', '__legacy__', 'legacy'].map(id => {
  const view = state().getMutationView(id)!;
  const json = activeChangesJsonMutations(id, view.getMutations(), useViewerStore).map(mutation => mutation.entityId);
  assert.deepEqual([...changedEntityIds(id, view, useViewerStore)], json);
  return json;
});

for (const merged of [false, true]) {
  test(`#14717 an edit undone under one id of the only model is in no export under another (views merged ${merged ? 'after the undo' : 'before the edit'})`, () => {
    openAlone();
    const [historical, canonical] = [bound('default'), bound('__legacy__')];
    state().registerMutationView('default', historical);
    if (!merged) state().registerMutationView('__legacy__', canonical);
    const make = (element: number) => state().setProperty('default', element, 'Pset_Test', 'Code', 'x', PropertyValueType.Label);
    make(101); make(102);
    state().undo('default');
    if (merged) state().registerMutationView('__legacy__', canonical);
    assert.equal(state().getMutationView('default'), canonical);
    assert.deepEqual(aloneExports(), [[101], [101], [101]]);
    state().markCostRelationshipMutation('default');
    assert.deepEqual(aloneExports(), [[101], [101], [101]]);
  });
}

test('#14717 a deleted element of the only model stays in the exports, whatever its id', () => {
  openAlone();
  const view = bound('__legacy__');
  state().registerMutationView('__legacy__', view);
  view.setExpressIdWatermark(100);
  assert.equal(view.createEntity('IFCWALL', []).expressId, 101, 'an id the file has as well');
  view.deleteEntity(103);
  for (const ids of aloneExports()) assert.ok(ids.includes(103));
});

for (const way of ['removed', 'cleared', 'all cleared'] as const) {
  test(`#14717 a saved edit that was undone before the model was ${way} is exported once it is loaded again`, () => {
    const view = new MutablePropertyView(null, 'A');
    openA(view);
    edit(101);
    const source = { sourceContentHash: '0'.repeat(64) }, saved = snapshotOverlay(view, source);
    undo();
    assert.deepEqual(exported(view), []);
    if (way === 'removed') state().removeModel('A');
    else if (way === 'cleared') state().clearMutations('A');
    else state().clearAllMutations();
    const again = way === 'removed' ? new MutablePropertyView(null, 'A') : view;
    openA(again);
    restoreOverlay(again, saved, source);
    assert.deepEqual(exported(again), [101]);
  });
}

/** File: 2600000 / 1200000 without a rotation. `values` are what each edit writes, and what the file or the edit before it stated. */
const GEOREF = { hasGeoreference: true, source: 'mapConversion',
  projectedCRS: { id: 1, name: 'EPSG:2056' },
  mapConversion: { id: 2, sourceCRS: 3, targetCRS: 1, eastings: 2600000, northings: 1200000, orthogonalHeight: 400 } };
const move = (value: number, oldValue: number) => state().setGeorefField('A', 'mapConversion', 'eastings', value, oldValue);
const turn = () => state().setGeorefFields('A', 'mapConversion', [
  { field: 'xAxisAbscissa', value: 0, oldValue: undefined }, { field: 'xAxisOrdinate', value: 1, oldValue: undefined }]);
const EASTINGS = 'georef.mapConversion.eastings', ABSCISSA = 'georef.mapConversion.xAxisAbscissa', ORDINATE = 'georef.mapConversion.xAxisOrdinate';
/** The last value the JSON delta gives each georeference field. */
const georefValues = (view: MutablePropertyView) => Object.fromEntries(activeChangesJsonMutations('A', view.getMutations(), useViewerStore)
  .filter(mutation => mutation.attributeName?.startsWith('georef.')).map(mutation => [mutation.attributeName, mutation.newValue]));
const GEOREF_CASES: [string, () => void, Record<string, number | string>][] = [
  ['an edit', () => move(500, 2600000), { [EASTINGS]: 500 }],
  ['an undone edit', () => { move(500, 2600000); undo(); }, {}],
  ['an edit undone and redone', () => { move(500, 2600000); undo(); redo(); }, { [EASTINGS]: 500 }],
  ['the first of two edits, after the second was undone', () => { move(500, 2600000); move(600, 500); undo(); }, { [EASTINGS]: 500 }],
  ['an undone rotation of a file that states none', () => { turn(); undo(); }, {}],
  ['a rotation', turn, { [ABSCISSA]: 0, [ORDINATE]: 1 }],
  ['a reverted older edit', () => {
    move(500, 2600000); edit(101);
    const operation = changeOperations(state().undoStacks, state().mutationBatchTags, inverseMutationTargets(useViewerStore))
      .find(({ mutations }) => mutations.some(mutation => mutation.attributeName === EASTINGS));
    assert.deepEqual(revertChangeOperation(useViewerStore, operation!), { ok: true, mode: 'inverse' });
  }, {}],
  ['a new projected CRS', () => state().setGeorefField('A', 'projectedCRS', 'name', 'EPSG:21781', 'EPSG:2056'), { 'georef.projectedCRS.name': 'EPSG:21781' }],
];
const openGeoref = (georeferencing: unknown = GEOREF) => {
  const view = new MutablePropertyView(null, 'A');
  openA(view);
  Object.assign(state().models.get('A')!.ifcDataStore!, { georeferencing: structuredClone(georeferencing) });
  return view;
};
for (const [name, act, values] of GEOREF_CASES) {
  test(`#14814 the JSON delta holds the georeference before and after the history is cleared: ${name}`, () => {
    const view = openGeoref();
    act();
    assert.deepEqual(georefValues(view), values);
    state().markCostRelationshipMutation('A');
    assert.equal(state().canUndo('A') || state().canRedo('A'), false);
    assert.deepEqual(georefValues(view), values);
  });
}

test('#14814 a georeference edit after the history was cleared leaves one record of each field', () => {
  const view = openGeoref();
  move(500, 2600000);
  state().setGeorefField('A', 'mapConversion', 'northings', 700, 1200000);
  state().markCostRelationshipMutation('A');
  move(600, 500);
  const records = () => activeChangesJsonMutations('A', view.getMutations(), useViewerStore)
    .map(({ type, modelId, entityId, attributeName, oldValue, newValue }) => ({ type, modelId, entityId, attributeName, oldValue, newValue }));
  const record = (attributeName: string, oldValue: number, newValue: number) =>
    ({ type: 'UPDATE_ATTRIBUTE', modelId: 'A', entityId: 0, attributeName, oldValue, newValue });
  const northings = record('georef.mapConversion.northings', 1200000, 700);
  assert.deepEqual(records(), [record(EASTINGS, 500, 600), northings]);
  undo();
  assert.deepEqual(records(), [record(EASTINGS, 2600000, 500), northings], 'the edit from before the history was cleared is in effect again');
});

test('#14814 a position given to a file without one stays in the JSON delta with its completed coordinates', () => {
  const view = openGeoref(null);
  state().setGeorefField('A', 'mapConversion', 'eastings', 500, undefined);
  const values = { [EASTINGS]: 500, 'georef.mapConversion.northings': 0, 'georef.mapConversion.orthogonalHeight': 0 };
  assert.deepEqual(georefValues(view), values);
  state().markCostRelationshipMutation('A');
  assert.deepEqual(georefValues(view), values);
});

for (const [axis, field, value] of [
  [{ xAxisAbscissa: -1 }, 'xAxisOrdinate', 0], [{ xAxisOrdinate: 1 }, 'xAxisAbscissa', 1], [{ xAxisAbscissa: 1 }, 'xAxisOrdinate', 0],
] as const) {
  test(`#14814 ${field} ${value} for a file with only ${JSON.stringify(axis)} is in the JSON delta until it is undone`, () => {
    const view = openGeoref({ ...GEOREF, mapConversion: { ...GEOREF.mapConversion, ...axis } });
    const give = () => state().setGeorefField('A', 'mapConversion', field, value, undefined);
    give(); undo();
    state().markCostRelationshipMutation('A');
    assert.deepEqual(georefValues(view), {});
    give();
    state().markCostRelationshipMutation('A');
    assert.deepEqual(georefValues(view), { [`georef.mapConversion.${field}`]: value });
  });
}

test('#14814 a georeference edit of a model opened on its own is found under each of its ids', () => {
  openAlone();
  const view = bound('__legacy__');
  useViewerStore.setState({ mutationViews: new Map([['__legacy__', view]]) });
  Object.assign(state().ifcDataStore!, { georeferencing: structuredClone(GEOREF) });
  state().setGeorefField('__legacy__', 'mapConversion', 'eastings', 500, 2600000);
  const values = () => ['default', '__legacy__', 'legacy'].map(id => activeChangesJsonMutations(id, view.getMutations(), useViewerStore)
    .filter(({ attributeName }) => attributeName === EASTINGS).map(({ newValue }) => newValue));
  const expected = Array(3).fill([500]);
  assert.deepEqual(values(), expected);
  state().markCostRelationshipMutation('__legacy__');
  assert.deepEqual(values(), expected);
});

const SCALE = 'georef.mapConversion.scale', FACTOR = 'georef.mapConversion.factorX';
const SCALED = { ...GEOREF, mapConversion: { ...GEOREF.mapConversion, scale: 1, factorX: 1 } };
/** Edits of the one model under two of its ids. A cost edit clears the history of `__legacy__` only. */
const under = (id: string, field: 'scale' | 'factorX', value: number) => state().setGeorefField(id, 'mapConversion', field, value, 1);
const clearCost = () => state().markCostRelationshipMutation('__legacy__');
const clearBoth = () => useViewerStore.setState({ undoStacks: new Map(), redoStacks: new Map() });
const openAloneWithGeoref = () => {
  openAlone();
  const view = bound('__legacy__');
  useViewerStore.setState({ mutationViews: new Map([['__legacy__', view]]) });
  Object.assign(state().ifcDataStore!, { georeferencing: structuredClone(SCALED) });
  return view;
};
const TWO_IDS: [string, () => void, [string, number][]][] = [
  ['an edit from before the history was cleared, then a newer one', () => {
    under('__legacy__', 'scale', 5); under('__legacy__', 'factorX', 7); clearCost(); under('default', 'scale', 6);
  }, [[SCALE, 6], [FACTOR, 7]]],
  ['the newer edit undone', () => { under('__legacy__', 'scale', 5); clearCost(); under('default', 'scale', 6); state().undo('default'); }, [[SCALE, 5]]],
  ['the newer edit undone and redone', () => {
    under('__legacy__', 'scale', 5); clearCost(); under('default', 'scale', 6); state().undo('default'); state().redo('default'); clearBoth();
  }, [[SCALE, 6]]],
  ['an older edit undone, then redone after a newer one', () => {
    under('__legacy__', 'scale', 5); state().undo('__legacy__'); under('default', 'scale', 6); state().redo('__legacy__');
  }, [[SCALE, 6], [SCALE, 5]]],
  ['the same without a history', () => {
    under('__legacy__', 'scale', 5); state().undo('__legacy__'); under('default', 'scale', 6); state().redo('__legacy__'); clearBoth();
  }, [[SCALE, 5]]],
  ['two edits redone after a newer one, the second undone again', () => {
    under('__legacy__', 'scale', 4); state().setGeorefField('__legacy__', 'mapConversion', 'scale', 5, 4);
    state().undo('__legacy__'); state().undo('__legacy__'); under('default', 'scale', 6);
    state().redo('__legacy__'); state().redo('__legacy__'); state().undo('__legacy__'); clearBoth();
  }, [[SCALE, 4]]],
  ['only the newer edit without a history', () => { under('default', 'scale', 6); under('__legacy__', 'scale', 5); clearCost(); }, [[SCALE, 6], [SCALE, 5]]],
  ['both edits with their history', () => { under('default', 'scale', 6); under('__legacy__', 'scale', 5); }, [[SCALE, 6], [SCALE, 5]]],
  ['no history at all', () => {
    under('__legacy__', 'scale', 5); under('default', 'scale', 6); under('__legacy__', 'factorX', 7); clearBoth();
  }, [[SCALE, 6], [FACTOR, 7]]],
  ['a field only the other id has', () => { under('__legacy__', 'scale', 5); under('default', 'factorX', 7); clearBoth(); }, [[SCALE, 5], [FACTOR, 7]]],
  ['the value of the file given back', () => { under('__legacy__', 'scale', 5); clearCost(); under('default', 'scale', 1); clearBoth(); }, []],
];
for (const [name, act, expected] of TWO_IDS) {
  test(`#14814 the newest georeference edit of a model opened on its own counts, whichever id it was made under: ${name}`, () => {
    const view = openAloneWithGeoref();
    act();
    for (const id of ['default', '__legacy__', 'legacy']) {
      assert.deepEqual(activeChangesJsonMutations(id, view.getMutations(), useViewerStore)
        .filter(({ attributeName }) => attributeName === SCALE || attributeName === FACTOR)
        .map(({ attributeName, newValue }) => [attributeName, newValue]), expected, id);
    }
  });
}

for (const entity of ['mapConversion', 'projectedCRS'] as const) {
  test(`#14814 a coordinate completed under one id does not replace one entered under another, on an edit of ${entity}`, () => {
    const view = openAloneWithGeoref();
    state().setGeorefField('__legacy__', 'mapConversion', 'northings', 700, 1200000);
    clearCost();
    if (entity === 'mapConversion') under('default', 'scale', 6);
    else state().setGeorefField('default', 'projectedCRS', 'name', 'EPSG:21781', 'EPSG:2056');
    const last = activeChangesJsonMutations('default', view.getMutations(), useViewerStore)
      .filter(({ attributeName }) => attributeName === 'georef.mapConversion.northings').at(-1);
    assert.equal(last?.newValue, 700);
  });
}
