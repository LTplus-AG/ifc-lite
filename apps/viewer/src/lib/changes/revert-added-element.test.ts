/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14700: undoing an add removes every record it wrote. Reverting an older add from the changes panel must not take a
 * placement or shape out from under something added since.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records';
import { inverseMutationTargets } from '@/store/slices/mutation-inverse-registry';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { changeOperations } from './change-operations.js';
import { revertChangeOperation } from './revert-change-operation.js';

const MODEL = 'm';
/** `#30` has a placement; `#31` has none, so the first add on it writes one. */
const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('storey.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj000000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#9=IFCUNITASSIGNMENT((#91));',
  '#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey0000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  "#31=IFCBUILDINGSTOREY('0storey0000000000000001',$,'Level 1',$,$,$,$,$,.ELEMENT.,3.);",
  "#40=IFCRELAGGREGATES('0relagg0000000000000000',$,$,$,#1,(#30,#31));",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const state = () => useViewerStore.getState();
const view = () => state().mutationViews.get(MODEL)!;
const rows = () => changeOperations(state().undoStacks, state().mutationBatchTags, inverseMutationTargets(useViewerStore));
let store: IfcDataStore;
/** The saved file, and the ids it names without holding them. */
function save() {
  const text = new TextDecoder().decode(new StepExporter(store, view()).export({ schema: 'IFC4' }).content);
  const data = text.slice(text.indexOf('DATA;')).replace(/'[^']*'/g, "''");
  const held = new Set([...data.matchAll(/^#(\d+)=/gm)].map(m => m[1]));
  return { text, dangling: [...new Set([...data.matchAll(/#(\d+)/g)].map(m => m[1]))].filter(id => !held.has(id)) };
}
function wall(storey: number, Name: string, y = 0): number {
  const result = state().addWall(MODEL, storey, { Name, Start: [0, y, 0], End: [4, y, 0], Thickness: 0.2, Height: 3 });
  assert.ok('expressId' in result, 'error' in result ? result.error : '');
  return result.expressId;
}

/** One more edit on top, so that the add is no longer the newest step. */
function recordHistoryOn(modelId: string, own: MutablePropertyView): void {
  state().recordMutationBatch(modelId, [own.setAttribute(30, 'Description', 'newer')]);
}

let mesher: ReturnType<typeof installScriptedMesher>;
const initial = useViewerStore.getState();
beforeEach(async () => {
  mesher = installScriptedMesher();
  store = await new IfcParser().parseColumnar(new TextEncoder().encode(STEP).slice().buffer as ArrayBuffer, { disableWorkerScan: true });
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore: store }), editEnabled: true, collabRole: null, collabRoomId: null,
    mutationViews: new Map([[MODEL, new MutablePropertyView(store.properties, MODEL)]]), storeEditors: new Map(),
    undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), removedNewEntities: new Map(),
    removedMeshes: new Map(), dirtyModels: new Set(), mutationVersion: 0,
  });
});
afterEach(async () => { await settleRemesh(); mesher.restore(); useViewerStore.setState(initial, true); });

describe('reverting an older add from the changes panel (#14700)', () => {
  it('takes it back whole when nothing newer needs its records', () => {
    const first = wall(30, 'First'), second = wall(30, 'Second', 2);
    assert.deepEqual(revertChangeOperation(useViewerStore, rows()[1]), { ok: true, mode: 'inverse' });
    assert.equal(view().getNewEntity(first), null);
    assert.ok(view().getNewEntity(second));
    assert.deepEqual(save().dangling, []);
    state().undo(MODEL);
    assert.ok(view().getNewEntity(first));
    assert.deepEqual(save().dangling, []);
  });

  it('refuses while a newer wall stands on the placement it gave its storey', () => {
    wall(31, 'First'); wall(31, 'Second', 2);
    const before = view().getNewEntities(), history = state().undoStacks.get(MODEL);
    assert.deepEqual(revertChangeOperation(useViewerStore, rows()[1]), { ok: false, reason: 'newer-conflict' });
    assert.deepEqual(view().getNewEntities(), before);
    assert.equal(state().undoStacks.get(MODEL), history);
    assert.deepEqual(save().dangling, []);
    assert.equal(rows().length, 2);
  });

  it('refuses while a newer copy shares its shape, and allows it once the copy is undone', () => {
    const first = wall(30, 'First');
    const copy = state().duplicateEntity(MODEL, first);
    assert.ok('expressId' in copy, 'error' in copy ? copy.error : '');
    const before = view().getNewEntities(), history = state().undoStacks.get(MODEL);
    assert.deepEqual(revertChangeOperation(useViewerStore, rows()[1]), { ok: false, reason: 'newer-conflict' });
    assert.deepEqual(view().getNewEntities(), before);
    assert.equal(state().undoStacks.get(MODEL), history);
    assert.deepEqual(save().dangling, []);
    state().undo(MODEL);
    assert.deepEqual(revertChangeOperation(useViewerStore, rows()[0]), { ok: true, mode: 'undo' });
    assert.deepEqual(view().getNewEntities(), []);
  });
});

describe('reverting one step in several models (#14700)', () => {
  it('changes none of them when one cannot go back', () => {
    const other = 'n', own = new MutablePropertyView(store.properties, other);
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore: store }, { ...fixtureModel(other), ifcDataStore: store }),
      mutationViews: new Map([[MODEL, view()], [other, own]]),
    });
    recordModellingCommit(useViewerStore, MODEL, (editor) => editor.setPositionalAttribute(30, 2, 'Renamed'), 'both');
    const wall = recordModellingCommit(useViewerStore, other, (editor) => editor.addEntity('IFCWALL', ['0wall00000000000000000', null, 'W']).expressId, 'both');
    // Named by a record whose own step is no longer in the history.
    own.createEntity('IFCRELASSIGNSTOGROUP', ['0relgrp000000000000000', null, null, null, [`#${wall}`], null, '#30']);
    const [row, ...more] = rows(), depths = () => [MODEL, other].map((id) => [state().undoStacks.get(id)?.length, state().redoStacks.get(id)?.length]);
    assert.deepEqual([more.length, row.modelIds], [0, [MODEL, other]]);
    const before = depths();
    assert.deepEqual(revertChangeOperation(useViewerStore, row), { ok: false, reason: 'newer-conflict' });
    assert.equal(view().getPositionalMutationsForEntity(30)?.get(2), 'Renamed');
    assert.ok(own.getNewEntity(wall));
    assert.deepEqual(depths(), before);
  });
});

describe('reverting an element a newer record names (#14700)', () => {
  it('refuses while a newer group holds it, and allows it once the group is gone', () => {
    const first = wall(30, 'First');
    recordModellingCommit(useViewerStore, MODEL, (editor) => {
      const group = editor.addEntity('IFCGROUP', ['0group00000000000000000', null, 'G', null, null]).expressId;
      editor.addEntity('IFCRELASSIGNSTOGROUP', ['0relgrp000000000000000', null, null, null, [`#${first}`], null, `#${group}`]);
    });
    assert.deepEqual(revertChangeOperation(useViewerStore, rows()[1]), { ok: false, reason: 'newer-conflict' });
    assert.ok(view().getNewEntity(first));
    assert.deepEqual(save().dangling, []);
    state().undo(MODEL);
    assert.deepEqual(revertChangeOperation(useViewerStore, rows()[0]), { ok: true, mode: 'undo' });
  });

  for (const legacy of ['default', '__legacy__']) {
    it(`finds the model behind the id ${legacy}`, () => {
      const id = '__legacy__';
      useViewerStore.setState({
        models: new Map(), activeModelId: null, ifcDataStore: store,
        mutationViews: new Map([[id, new MutablePropertyView(store.properties, id)]]), storeEditors: new Map(),
      });
      const column = createStoreAdapter(useViewerStore).addColumn(legacy, 30, { Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 });
      const own = state().mutationViews.get(id)!, body = own.getNewEntity(column.expressId)!.attributes[6];
      createStoreAdapter(useViewerStore).addEntity(legacy, { type: 'IFCPRODUCTDEFINITIONSHAPE', attributes: [null, null, [body]] });
      recordHistoryOn(id, own);
      const before = own.getNewEntities();
      assert.deepEqual(revertChangeOperation(useViewerStore, rows()[1]), { ok: false, reason: 'newer-conflict' });
      assert.deepEqual(own.getNewEntities(), before);
    });
  }
});

describe('undo, redo and save after editing an added wall (#14700)', () => {
  it('walks back and forward through the edits, and saves a whole file at each step', () => {
    // The header holds the time of the save.
    const data = () => {
      const { text, dangling } = save();
      assert.deepEqual(dangling, []);
      return text.slice(text.indexOf('DATA;'));
    };
    const files = [data()];
    const first = wall(31, 'First');
    files.push(data());
    state().setAttribute(MODEL, first, 'Name', 'Renamed');
    files.push(data());
    assert.ok(state().translateEntity(MODEL, first, [1, 0, 0]).ok);
    files.push(data());
    assert.ok('expressId' in state().duplicateEntity(MODEL, first));
    files.push(data());
    assert.equal(new Set(files).size, files.length, 'every edit shows in the file');
    for (let i = files.length - 2; i >= 0; i--) { state().undo(MODEL); assert.equal(data(), files[i], `undo to step ${i}`); }
    for (let i = 1; i < files.length; i++) { state().redo(MODEL); assert.equal(data(), files[i], `redo to step ${i}`); }
  });
});
