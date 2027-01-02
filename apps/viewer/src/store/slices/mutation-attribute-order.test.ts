/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import * as collab from '@ifc-lite/collab';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { Ifc5Exporter, MergedExporter, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, restoreOverlay, snapshotOverlay, type OverlaySnapshotV1 } from '@ifc-lite/mutations';
import {
  getEntitiesIfc2x3, getEntitiesIfc4Express, getEntitiesIfc4x3, resolveSchemaEntityAttributeNames, schemaEntityAttributeNames,
} from '@ifc-lite/data';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { mergeAttributeMutations } from '@/components/viewer/properties/overlayAttributes';
import { createElementFieldReader } from '@/lib/charts/element-field-reader';
import { applyRemoteAttribute } from '@/lib/collab/mutation-bridge';
import { exportModelStep } from '@/lib/export/model-step-export';
import { effectiveListStringAttribute } from '@/lib/lists/effective-provider-entities';
import { changeOperations } from '@/lib/changes/change-operations';
import { revertChangeOperation } from '@/lib/changes/revert-change-operation';
import { useViewerStore } from '@/store';
import { roomYjs } from '@/test/collab-room-harness';
import { joinRoom, leaveRoom, roomPath } from '@/test/room-viewer-harness';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { applyUndoToView } from './mutation-history-apply';
import { configureMutationView } from '@/utils/configureMutationView';

const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('attribute-order.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
#50=IFCWALL('0Wall00000000000000050',$,'Wall','As drawn',$,$,$,$,$);
#60=IFCMAPCONVERSION(#61,#62,10.,20.,30.,1.,0.,1.5);
#61=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#63,$);
#62=IFCPROJECTEDCRS('EPSG:32632',$,$,$,$,$,$);
#63=IFCAXIS2PLACEMENT3D(#64,$,$);
#64=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;
`;
const saved = (store: IfcDataStore, view: MutablePropertyView) =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
const line = (text: string, id: number) => text.split('\n').find((row) => row.startsWith(`#${id}=`))!;
const slot = (text: string, id: number, index: number) => line(text, id).slice(line(text, id).indexOf('(') + 1, -2).split(',')[index];
const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
const initial = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initial));

for (const { id, name, index, byName, bySlot, original, named, positional } of [
  { id: 50, name: 'Description', index: 3, byName: 'Newer', bySlot: 'Peer', original: "'As drawn'", named: "'Newer'", positional: "'Peer'" },
  { id: 50, name: 'Description', index: 3, byName: 'Re-entered', bySlot: null, original: "'As drawn'", named: "'Re-entered'", positional: '$' },
  { id: 50, name: 'Description', index: 3, byName: '$', bySlot: 'Re-entered', original: "'As drawn'", named: '$', positional: "'Re-entered'" },
  { id: 60, name: 'Scale', index: 7, byName: '2.25', bySlot: 3.5, original: '1.5', named: '2.25', positional: '3.5' },
]) {
  for (const namedLast of [true, false]) {
    it(`last attribute edit wins through replay and STEP, ${name} ${String(byName)}/${String(bySlot)} named ${namedLast ? 'last' : 'first'} (#15337)`, async () => {
      const store = await parse(), view = new MutablePropertyView(null, 'm');
      configureMutationView(view, store);
      useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]),
        undoStacks: new Map(), redoStacks: new Map(), mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true });
      const state = useViewerStore.getState;
      const writeName = () => state().setAttribute('m', id, name, byName);
      const writeSlot = () => state().setPositionalAttribute('m', id, index, bySlot);
      const check = (expected: string, at: string) => {
        assert.equal(slot(saved(store, view), id, index), expected, at);
        const replayed = new MutablePropertyView(null, 'm');
        configureMutationView(replayed, store);
        replayed.importMutations(view.exportMutations());
        assert.equal(slot(saved(store, replayed), id, index), expected, `journal after ${at}`);
      };
      const first = namedLast ? positional : named, second = namedLast ? named : positional;
      assert.ok((namedLast ? writeSlot : writeName)());
      check(first, 'first edit');
      assert.ok((namedLast ? writeName : writeSlot)());
      check(second, 'second edit');
      state().undo('m'); check(first, 'undo');
      state().undo('m'); check(original, 'undo both');
      state().redo('m'); check(first, 'redo');
      state().redo('m'); check(second, 'redo both');
    });
  }
}

it('the newest room attribute is shown and saved by STEP, merged STEP and IFCX (#15337)', async () => {
  const store = await parse(), view = new MutablePropertyView(null, 'm');
  const checkReaders = (text: string) => {
    const attributes = mergeAttributeMutations([{ name: 'Description', value: 'As drawn' }], view, 50, 'IfcWall');
    assert.equal(attributes.find(({ name }) => name === 'Description')?.value, text);
    assert.equal(effectiveListStringAttribute(store, view, 50, 'Description', () => 'As drawn'), text);
    assert.equal(createElementFieldReader(store, view).read(50, { kind: 'attribute', attributeName: 'Description', valueKind: 'category' }), text);
    assert.equal(slot(saved(store, view), 50, 3), `'${text}'`);
  };
  assert.equal(applyRemoteAttribute(view, store, 50, 'bsi::ifc::prop::Description', 'Peer text'), null);
  view.setAttribute(50, 'Description', 'My newer text', 'Peer text');
  checkReaders('My newer text');
  const merged = await new MergedExporter([{ id: 'm', name: 'Room', dataStore: store, mutationView: view }]).exportAsync({ schema: 'IFC4' });
  assert.match(new TextDecoder().decode(merged.content), /IFCWALL\([^\n]*'My newer text'/);
  const ifcx = new Ifc5Exporter(store, undefined, view).export({ includeGeometry: false, applyMutations: true });
  assert.match(ifcx.content, /My newer text/);
  assert.equal(applyRemoteAttribute(view, store, 50, 'Description', 'Peer newest'), null);
  checkReaders('Peer newest');
});

for (const positionalLast of [true, false]) {
  const order = positionalLast ? 'named then positional' : 'positional then named';
  it(`refuses an older ${order} revert of the same slot (#15337)`, async () => {
    const store = await parse(), view = new MutablePropertyView(null, 'm');
    configureMutationView(view, store);
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
      mutationViews: new Map([['m', view]]), undoStacks: new Map(), redoStacks: new Map(),
      mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true, collabRoomId: null,
    });
    const state = useViewerStore.getState();
    const named = () => state.setAttribute('m', 50, 'Description', 'Named', 'As drawn');
    const positional = () => state.setPositionalAttribute('m', 50, 3, 'Raw');
    const older = positionalLast ? named() : positional();
    assert.ok(older);
    assert.ok(positionalLast ? positional() : named());
    const latest = positionalLast ? "'Raw'" : "'Named'";
    assert.equal(slot(saved(store, view), 50, 3), latest);
    const current = useViewerStore.getState();
    const operation = changeOperations(current.undoStacks, current.mutationBatchTags)
      .find(row => row.mutations.some(mutation => mutation.id === older.id));
    assert.ok(operation);
    assert.deepEqual(revertChangeOperation(useViewerStore, operation), { ok: false, reason: 'newer-conflict' });
    assert.equal(slot(saved(store, view), 50, 3), latest);
    const replayed = new MutablePropertyView(null, 'm');
    configureMutationView(replayed, store);
    replayed.importMutations(view.exportMutations());
    assert.equal(slot(saved(store, replayed), 50, 3), latest);
  });

  it(`restores the previous ${order} spelling without history (#15337)`, async () => {
    const store = await parse(), view = new MutablePropertyView(null, 'm');
    configureMutationView(view, store);
    const named = (skipHistory = false) => view.setAttribute(50, 'Description', 'Named', undefined, skipHistory);
    const positional = (skipHistory = false) => view.setPositionalAttribute(50, 3, null, skipHistory);
    const [first, second] = positionalLast ? [named, positional] : [positional, named];
    const latest = positionalLast ? '$' : "'Named'";
    const previous = positionalLast ? "'Named'" : '$';
    const check = (expected: string) => {
      assert.equal(slot(saved(store, view), 50, 3), expected, 'live STEP');
      const replayed = new MutablePropertyView(null, 'm');
      configureMutationView(replayed, store);
      replayed.importMutations(view.exportMutations());
      assert.equal(slot(saved(store, replayed), 50, 3), expected, 'replayed STEP');
    };
    first();
    second();
    check(latest);
    first(true);
    check(previous);
    second(true);
    check(latest);
  });
}

it('shows the positional value of an initially unset numeric attribute in Properties (#15337)', async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source.replace(',0.,1.5);', ',0.,$);')).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  configureMutationView(view, store);
  view.setAttribute(60, 'Scale', '2.25');
  assert.deepEqual(mergeAttributeMutations([], view, 60, 'IfcMapConversion', store.schemaVersion), [{ name: 'Scale', value: '2.25' }]);
  view.setPositionalAttribute(60, 7, 3.5);
  assert.deepEqual(mergeAttributeMutations([], view, 60, 'IfcMapConversion', store.schemaVersion), [{ name: 'Scale', value: 3.5 }]);
  assert.equal(slot(saved(store, view), 60, 7), '3.5');
});

for (const oldValue of ['$', undefined]) {
  it(`room Undo restores a typed dollar when the named prior is ${oldValue === undefined ? 'omitted' : 'flattened'} (#15337)`, async () => {
    const { doc, modelId, late } = await joinRoom(source, { owner: true });
    try {
      const path = roomPath('0Wall00000000000000050');
      const key = 'bsi::ifc::prop::Description';
      const peer = collab.createCollabDoc();
      roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
      collab.setAttribute(peer, path, key, { literal: '$' });
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));
      const state = useViewerStore.getState;
      const store = state().models.get(modelId)!.ifcDataStore!, view = state().getMutationView(modelId)!;
      assert.equal(slot(saved(store, view), 50, 3), "'$'", 'the live owner received literal text');
      assert.ok(state().setAttribute(modelId, 50, 'Description', 'New', oldValue));
      state().undo(modelId);
      assert.equal(slot(saved(store, view), 50, 3), "'$'", 'the owner restored the literal');
      assert.deepEqual(collab.getAttribute(doc, path, key), { literal: '$' }, 'the room restored the literal');
      const joined = await late();
      const { content } = await exportModelStep({ modelId, dataStore: joined, options: { schema: 'IFC4' }, scheduleState: null });
      assert.equal(slot(typeof content === 'string' ? content : new TextDecoder().decode(content), 50, 3), "'$'", 'the portable export kept the quoted text');
    } finally {
      leaveRoom();
    }
  });
}

it('keeps the public IFC5 lookup on IFC4X3 across the bundled tables (#15337)', () => {
  const types = new Set([...getEntitiesIfc2x3(), ...getEntitiesIfc4Express(), ...getEntitiesIfc4x3()].map(row => row.name));
  for (const type of [...types, 'IfcSolidStratum', 'IfcVoidStratum', 'IfcWaterStratum', 'IfcUnknownClass']) {
    assert.deepEqual(schemaEntityAttributeNames('IFC5', type), schemaEntityAttributeNames('IFC4X3', type), type);
    assert.deepEqual(resolveSchemaEntityAttributeNames(type, 'IFC5'), resolveSchemaEntityAttributeNames(type, 'IFC4X3'), type);
  }
  assert.equal(schemaEntityAttributeNames('IFC5', 'IfcDerivedUnit')?.[3], 'Name');
  assert.equal(schemaEntityAttributeNames('IFC5', 'IfcProperty')?.[1], 'Specification');
  assert.deepEqual(resolveSchemaEntityAttributeNames('IfcVertex', 'IFC5'), []);
  assert.equal(resolveSchemaEntityAttributeNames('IfcSolidStratum', 'IFC5'), undefined);
  assert.equal(resolveSchemaEntityAttributeNames('IfcUnknownClass', 'IFC5'), undefined);
});

it('uses the IFC4 Location slot for IfcClassification in an IFC5 room (#15337)', async () => {
  const step = source.replace('ENDSEC;\nEND-ISO', "#70=IFCCLASSIFICATION($,$,$,'Classification',$,'Old',$);\nENDSEC;\nEND-ISO");
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
  store.schemaVersion = 'IFC5';
  const view = new MutablePropertyView(null, 'm');
  configureMutationView(view, store);
  assert.equal(applyRemoteAttribute(view, store, 70, 'bsi::ifc::prop::Location', 'Peer'), null);
  assert.equal(view.getPositionalMutationsForEntity(70)?.get(5), 'Peer');
  view.setAttribute(70, 'Location', 'New');
  assert.equal(view.getPositionalMutationsForEntity(70)?.has(5) ?? false, false, 'the named edit replaced slot 5');
  assert.equal(slot(saved(store, view), 70, 5), "'New'");
});

it('Undo of a positional edit keeps the original Changes value without an extractor (#15337)', async () => {
  const store = await parse(), view = new MutablePropertyView(null, 'm');
  new StoreEditor(store, view);
  view.setAttribute(50, 'Description', 'First', 'As drawn');
  view.setAttribute(50, 'Description', 'Second', 'First');
  const edit = view.setPositionalAttribute(50, 3, 'Third');
  applyUndoToView(useViewerStore.getState, useViewerStore.setState, 'm', view, edit);
  const [change] = view.getEffectiveChanges(50);
  assert.equal(change.previousValue, 'As drawn');
  assert.equal(change.newValue, 'Second');
});

const snapshotSource = { sourceContentHash: 'a'.repeat(64), schema: 'IFC4' };

for (const namedLast of [true, false]) {
  it(`restores the newest ${namedLast ? 'named' : 'positional'} edit from a V1 snapshot containing both overrides (#15337)`, async () => {
    const store = await parse(), from = new MutablePropertyView(null, 'm'), restored = new MutablePropertyView(null, 'm');
    for (const view of [from, restored]) configureMutationView(view, store);
    const named = () => from.setAttribute(50, 'Description', 'Named');
    const positional = () => from.setPositionalAttribute(50, 3, 'Positional');
    (namedLast ? [positional, named] : [named, positional]).forEach(write => write());
    const dto = JSON.parse(snapshotOverlay(from, snapshotSource)) as OverlaySnapshotV1;
    // Older writers retained the independent losing override in addition to the newest.
    delete dto.state.attributeRows;
    if (namedLast) dto.state.positional.push([50, 3, 'Positional']);
    else dto.state.attributes.push([50, 'Description', { attribute: 'Description', value: 'Named' }]);
    restoreOverlay(restored, JSON.stringify(dto), snapshotSource);
    assert.equal(slot(saved(store, restored), 50, 3), namedLast ? "'Named'" : "'Positional'", 'the snapshot and journal choose the same edit');
    assert.equal(restored.getPositionalMutationsForEntity(50)?.has(3) ?? false, !namedLast);
    assert.equal(restored.getAttributeMutationsForEntity(50).length, namedLast ? 1 : 0);
  });
}

it('retains a V1 overlap whose effective edit has no verifiable journal order (#15337)', async () => {
  const store = await parse(), from = new MutablePropertyView(null, 'm'), restored = new MutablePropertyView(null, 'm');
  for (const view of [from, restored]) configureMutationView(view, store);
  from.setPositionalAttribute(50, 3, 'Peer');
  from.setAttribute(50, 'Description', 'New');
  const dto = JSON.parse(snapshotOverlay(from, snapshotSource)) as OverlaySnapshotV1;
  delete dto.state.attributeRows;
  dto.state.positional.push([50, 3, 'Unrecorded']);
  restoreOverlay(restored, JSON.stringify(dto), snapshotSource);
  assert.equal(slot(saved(store, restored), 50, 3), "'Unrecorded'", 'restore retains the effective positional edit');
  assert.equal(restored.getAttributeMutationsForEntity(50).find(({ name }) => name === 'Description')?.value, 'New');
});

it('retains V1 overlaps when the journal write kinds do not match and warns once (#15337)', async t => {
  const store = await parse(), from = new MutablePropertyView(null, 'm'), restored = new MutablePropertyView(null, 'm');
  for (const view of [from, restored]) configureMutationView(view, store);
  const descriptionSlot = from.setPositionalAttribute(50, 3, 'Positional description');
  from.setAttribute(50, 'Description', 'Named description');
  from.setPositionalAttribute(50, 2, 'Positional name');
  const name = from.setAttribute(50, 'Name', 'Named name');

  const dto = JSON.parse(snapshotOverlay(from, snapshotSource)) as OverlaySnapshotV1;
  delete dto.state.attributeRows;
  dto.state.positional.push([50, 3, 'Positional description'], [50, 2, 'Positional name']);
  dto.journal.find(row => row.id === descriptionSlot.id)!.type = 'UPDATE_ATTRIBUTE';
  dto.journal.find(row => row.id === name.id)!.type = 'UPDATE_POSITIONAL_ATTRIBUTE';

  const warn = t.mock.method(console, 'warn', () => undefined);
  restoreOverlay(restored, JSON.stringify(dto), snapshotSource);
  assert.equal(warn.mock.callCount(), 1, 'one warning covers both unverified pairs');
  assert.match(String(warn.mock.calls[0].arguments[0]), /retained legacy attribute rows/);
  const step = saved(store, restored);
  assert.equal(slot(step, 50, 2), "'Positional name'");
  assert.equal(slot(step, 50, 3), "'Positional description'");
  assert.deepEqual(
    restored.getAttributeMutationsForEntity(50).map(({ name: attribute, value }) => [attribute, value]),
    [['Description', 'Named description'], ['Name', 'Named name']],
  );
});

it('validates snapshot Undo against the bound layout before restoring displaced attributes (#15337)', async () => {
  const store = await parse(), from = new MutablePropertyView(null, 'm');
  configureMutationView(from, store);
  from.setPositionalAttribute(50, 3, 'Peer');
  const named = from.setAttribute(50, 'Description', 'New');
  const history = { undo: [named.id], redo: [], groups: [], parked: [] };
  const valid = snapshotOverlay(from, { ...snapshotSource, history });
  const restore = (json: string) => {
    const restored = new MutablePropertyView(null, 'm');
    configureMutationView(restored, store);
    const result = restoreOverlay(restored, json, snapshotSource);
    assert.equal(slot(saved(store, restored), 50, 2), "'Wall'");
    assert.equal(slot(saved(store, restored), 50, 3), "'New'");
    return result;
  };
  assert.deepEqual(restore(valid).history, history, 'a matching positional inverse survives restore');
  for (const displacedAttribute of [
    { index: 2, value: 'Wrong slot' },
    { index: 3, value: { unexpected: true } },
    { name: 'Description', value: 'Wrong spelling' },
  ]) {
    const dto = JSON.parse(valid) as OverlaySnapshotV1;
    Object.assign(dto.journal.find((row) => row.id === named.id)!, { displacedAttribute });
    const result = restore(JSON.stringify(dto));
    assert.equal(result.history, undefined, 'an invalid inverse is not restored');
    assert.match(result.historyDroppedReason ?? '', /displaced attribute/i);
  }
});

for (const oldType of [undefined, 'IfcWall']) {
  it(`snapshot Undo restores the displaced wall slot after undoing a retype (${oldType ?? 'source type'}, #15337)`, async () => {
    const store = await parse(), from = new MutablePropertyView(null, 'm');
    configureMutationView(from, store);
    const positional = from.setPositionalAttribute(50, 8, '.MOVABLE.');
    const named = from.setAttribute(50, 'PredefinedType', 'STANDARD');
    const retype = from.setEntityType(50, 'IfcDoor', null, oldType);
    const history = { undo: [positional.id, named.id, retype.id], redo: [], groups: [], parked: [] };
    const json = snapshotOverlay(from, { ...snapshotSource, history });
    const restored = new MutablePropertyView(null, 'm');
    configureMutationView(restored, store);
    const result = restoreOverlay(restored, json, snapshotSource);
    assert.deepEqual(result.history, history, 'the wall inverse survives the later door retype');
    const rows = new Map(restored.getMutations().map((row) => [row.id, row]));
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
      mutationViews: new Map([['m', restored]]),
      undoStacks: new Map([['m', history.undo.map((id) => rows.get(id)!)]]),
      redoStacks: new Map(), mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true });
    useViewerStore.getState().undo('m');
    assert.match(line(saved(store, restored), 50), /IFCWALL\(/);
    useViewerStore.getState().undo('m');
    assert.equal(slot(saved(store, restored), 50, 8), '.MOVABLE.', 'undo restores the wall’s displaced override');

    const malformed = JSON.parse(json) as OverlaySnapshotV1;
    malformed.journal.find((row) => row.id === named.id)!.displacedAttribute = { index: 10, value: '.MOVABLE.' };
    const rejected = new MutablePropertyView(null, 'm');
    configureMutationView(rejected, store);
    const rejection = restoreOverlay(rejected, JSON.stringify(malformed), snapshotSource);
    assert.equal(rejection.history, undefined, 'the final door layout cannot authorize a wrong wall slot');
    assert.match(rejection.historyDroppedReason ?? '', /invalid displaced attribute/);
    assert.match(line(saved(store, rejected), 50), /IFCDOOR\(/, 'the saved retype is preserved');
  });
}

it('snapshot Undo preserves a retype after clearing the earlier wall edits from the stack (#15337)', async () => {
  const store = await parse(), from = new MutablePropertyView(null, 'm');
  configureMutationView(from, store);
  from.setPositionalAttribute(50, 8, '.MOVABLE.');
  const earlier = from.setAttribute(50, 'PredefinedType', 'STANDARD');
  const retype = from.setEntityType(50, 'IfcDoor', null, 'IfcWall');
  const history = { undo: [retype.id], redo: [], groups: [], parked: [] };
  const snapshot = snapshotOverlay(from, { ...snapshotSource, history });
  const restored = new MutablePropertyView(null, 'm');
  configureMutationView(restored, store);
  const result = restoreOverlay(restored, snapshot, snapshotSource);
  assert.deepEqual(result.history, history, 'off-stack metadata does not discard the remaining retype Undo');
  assert.equal(result.historyDroppedReason, undefined);
  assert.equal(restored.getMutations().find((row) => row.id === earlier.id)?.displacedAttribute, undefined);
  const undo = restored.getMutations().find((row) => row.id === retype.id)!;
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map([['m', restored]]), undoStacks: new Map([['m', [undo]]]),
    redoStacks: new Map(), mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true });
  useViewerStore.getState().undo('m');
  const step = saved(store, restored);
  assert.match(line(step, 50), /IFCWALL\(/);
  assert.equal(slot(step, 50, 8), '.STANDARD.', 'undoing the retype keeps the earlier effective wall edit');
});

for (const [values, undoCount] of [
  [['DOOR'], 0], [['DOOR'], 1], [['DOOR', 'GATE', 'TRAPDOOR'], 2], [['DOOR', 'TRAPDOOR'], 2],
] as const) {
  it(`snapshot preserves independent Door edits after retyping to Wall (${values.length} named, ${undoCount} undo, #15337)`, async () => {
    const store = await parse(), from = new MutablePropertyView(null, 'm');
    configureMutationView(from, store);
    const door = from.setEntityType(50, 'IfcDoor', null, 'IfcWall');
    const height = from.setPositionalAttribute(50, 8, 2100);
    const names = values.map(value => from.setAttribute(50, 'PredefinedType', value, 'GATE'));
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
      mutationViews: new Map([['m', from]]), undoStacks: new Map([['m', [door, height, ...names]]]),
      redoStacks: new Map(), mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true });
    for (let j = 0; j < undoCount; j++) useViewerStore.getState().undo('m');
    const wall = from.setEntityType(50, 'IfcWall', null, 'IfcDoor');
    const keptNames = names.slice(0, names.length - undoCount);
    const history = { undo: [door.id, height.id, ...keptNames.map(({ id }) => id), wall.id], redo: [], groups: [], parked: [] };
    const snapshot = snapshotOverlay(from, { ...snapshotSource, history });
    const restingWall = saved(store, from);
    const restored = new MutablePropertyView(null, 'm');
    configureMutationView(restored, store);
    const result = restoreOverlay(restored, snapshot, snapshotSource);
    assert.deepEqual(result.history, history, 'a retype overlap is not an old colliding write');
    assert.equal(line(saved(store, restored), 50), line(restingWall, 50), 'reopening keeps the same effective STEP row');
    const rows = new Map(restored.getMutations().map((row) => [row.id, row]));
    useViewerStore.setState({ mutationViews: new Map([['m', restored]]), undoStacks: new Map([['m', history.undo.map((id) => rows.get(id)!)]]),
      redoStacks: new Map(), storeEditors: new Map() });
    useViewerStore.getState().undo('m');
    const doorStep = saved(store, restored);
    assert.match(line(doorStep, 50), /IFCDOOR\(/);
    assert.equal(Number(slot(doorStep, 50, 8)), 2100, 'the Door regains its independent height');
    assert.equal(slot(doorStep, 50, 10), values.length > undoCount ? '.DOOR.' : '.GATE.');
  });
}

it('snapshot retains overlaps after undoing a retype that separated the wall and door slots (#15337)', async () => {
  const store = await parse(), view = new MutablePropertyView(null, 'm');
  configureMutationView(view, store);
  const wallType = view.setPositionalAttribute(50, 8, '.MOVABLE.');
  const door = view.setEntityType(50, 'IfcDoor', null, 'IfcWall');
  const named = view.setAttribute(50, 'PredefinedType', 'DOOR', 'GATE');
  const state = useViewerStore.getState;
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
    mutationViews: new Map([['m', view]]), undoStacks: new Map([['m', [wallType, door, named]]]),
    redoStacks: new Map(), mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true });
  state().undo('m');
  state().undo('m');
  const history = { undo: [wallType.id], redo: [named.id, door.id], groups: [], parked: [] };
  const text = snapshotOverlay(view, { ...snapshotSource, history });

  for (const legacy of [false, true]) {
    const dto = JSON.parse(text) as OverlaySnapshotV1;
    if (legacy) delete dto.state.attributeRows;
    const restored = new MutablePropertyView(null, 'm');
    configureMutationView(restored, store);
    const result = restoreOverlay(restored, JSON.stringify(dto), snapshotSource);
    assert.deepEqual(result.history, history, 'both history stacks survive the retype overlap');
    assert.equal(line(saved(store, restored), 50), line(saved(store, view), 50));
    // The wall's type moves to the door's slot with the class, so DOOR replaced MOVABLE and undo gives the wall its own type back.
    assert.equal(restored.getAttributeMutationsForEntity(50).find(({ name }) => name === 'PredefinedType'), undefined);
    assert.equal(restored.getPositionalMutationsForEntity(50)?.get(8), '.MOVABLE.');
  }
});

it('preserves STEP and truncated Undo and Redo in fixed-seed mixed edit sessions (#15337)', async () => {
  let seed = 0x15337;
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 12) % limit;
  };
  const state = useViewerStore.getState;
  const mount = (store: IfcDataStore, view: MutablePropertyView, history?: NonNullable<OverlaySnapshotV1['history']>) => {
    const journal = new Map(view.getMutations().map(row => [row.id, row]));
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }),
      mutationViews: new Map([['m', view]]), undoStacks: new Map([['m', (history?.undo ?? []).map(id => journal.get(id)!)]]),
      redoStacks: new Map([['m', (history?.redo ?? []).map(id => journal.get(id)!)]]),
      mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true });
  };
  const digest = (store: IfcDataStore, view: MutablePropertyView) => ({
    step: line(saved(store, view), 50),
    undo: (state().undoStacks.get('m') ?? []).map(({ id }) => id),
    redo: (state().redoStacks.get('m') ?? []).map(({ id }) => id),
  });
  const trace = (store: IfcDataStore, view: MutablePropertyView, steps: readonly ('undo' | 'redo')[]) => {
    const result = [digest(store, view)];
    for (const step of steps) {
      state()[step]('m');
      result.push(digest(store, view));
    }
    return result;
  };
  for (let trial = 0; trial < 8; trial++) {
    const store = await parse(), view = new MutablePropertyView(null, 'm');
    configureMutationView(view, store);
    mount(store, view);
    for (let op = 0; op < 24; op++) {
      const door = view.getEntityTypeMutation(50)?.newType === 'IfcDoor';
      switch (random(7)) {
        case 0: state().setAttribute('m', 50, 'Description', `Named ${op}`); break;
        case 1: state().setPositionalAttribute('m', 50, 3, `Slot ${op}`); break;
        case 2: state().setAttribute('m', 50, 'PredefinedType', door ? 'GATE' : 'STANDARD'); break;
        case 3: state().setPositionalAttribute('m', 50, 8, door ? 2000 + op : '.MOVABLE.'); break;
        case 4: state().setEntityType('m', 50, door ? 'IfcWall' : 'IfcDoor'); break;
        case 5: state().undo('m'); break;
        case 6: state().redo('m'); break;
      }
    }
    for (let count = 0; count < 2; count++) state().undo('m');
    const before = digest(store, view);
    const history = { undo: before.undo.slice(-3), redo: before.redo.slice(-2), groups: [], parked: [] };
    const text = snapshotOverlay(view, { ...snapshotSource, history });
    const reopened = await parse(), restored = new MutablePropertyView(null, 'm');
    configureMutationView(restored, reopened);
    const result = restoreOverlay(restored, text, snapshotSource);
    assert.deepEqual(result.history, history, `trial ${trial} keeps the truncated stacks`);
    const replay = ['redo', 'undo', 'undo', 'redo'] as const;
    mount(store, view, history);
    const expected = trace(store, view, replay);
    mount(reopened, restored, result.history);
    assert.deepEqual(trace(reopened, restored, replay), expected, `trial ${trial} preserves the STEP and history before and after replay`);
  }
});

for (const [order, expected] of [
  ['PEF', "('C','D')"], ['PEE', "('C','D')"], ['EP', "('A','B')"],
  ['EZ', "('A','B')"], ['PEX', "('C','D')"], ['PCE', '$'],
]) {
  it(`restores the prior list after Changes drawer Revert of ${order}, including on reopen (#15337)`, async () => {
    const data = source.replace('#50=IFCWALL', "#40=IFCPERSON('p','F','G',('A','B'),$,$,$,$);\n#50=IFCWALL");
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(data).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'm');
    configureMutationView(view, store);
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]),
      undoStacks: new Map(), redoStacks: new Map(), mutationVersion: 0, mutationBatchTags: new Map(), storeEditors: new Map(), editEnabled: true });
    const state = useViewerStore.getState;
    for (const op of order) {
      if (op === 'P' || op === 'X' || op === 'Z') {
        assert.ok(state().setPositionalAttribute('m', 40, 3, op === 'Z' ? null : op === 'P' ? ['C', 'D'] : ['X']));
      } else {
        const value = op === 'C' ? '$' : op;
        assert.ok(state().setAttribute('m', 40, 'MiddleNames', value));
        const shown = mergeAttributeMutations([], view, 40, 'IfcPerson', 'IFC4');
        assert.equal(shown.find(a => a.name === 'MiddleNames')?.value, op === 'C' ? '' : value);
      }
    }
    const operation = changeOperations(state().undoStacks, state().mutationBatchTags).find(row => row.isTop);
    assert.ok(operation);
    assert.deepEqual(revertChangeOperation(useViewerStore, operation), { ok: true, mode: 'undo' });
    const reopened = new MutablePropertyView(null, 'm');
    configureMutationView(reopened, store);
    restoreOverlay(reopened, snapshotOverlay(view, snapshotSource), snapshotSource);
    for (const current of [view, reopened]) {
      assert.equal(line(saved(store, current), 40), `#40=IFCPERSON('p','F','G',${expected},$,$,$,$);`);
    }
  });
}
