/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #5861: Bulk edit and CSV import write straight to the model's
 * `MutablePropertyView`. Their runs must land on the undo stack as ONE step
 * (one Ctrl+Z reverts the run, one Ctrl+Y re-applies it), mark the model
 * dirty, and a batch must replay without recursing per mutation.
 *
 * Drives the real `BulkQueryEngine` / `CsvConnector` over a real parsed
 * store, then the real viewer store's `recordMutationBatch` / `undo` / `redo`.
 */

import { beforeEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { BulkQueryEngine, CsvConnector, MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { useViewerStore, type ViewerState } from '@/store/index.js';
import { createQueryAdapter } from '@/sdk/adapters/query-adapter.js';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const WALLS = [1, 2, 3, 4, 5].map((n) => 100 + n);

const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('bulk.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
${WALLS.map((id) => `#${id}=IFCWALL('0Wall00000000000000${id}',$,'W${id}',$,$,$,$,'T${id}',$);`).join('\n')}
ENDSEC;
END-ISO-10303-21;
`;

async function parse(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(IFC);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function install(modelIds: readonly string[]): Map<string, MutablePropertyView> {
  const views = new Map(modelIds.map((id) => [id, new MutablePropertyView(null, id)] as const));
  useViewerStore.setState({
    mutationViews: views,
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    dirtyModels: new Set(),
  });
  return views;
}

const value = (view: MutablePropertyView, id: number) => view.getPropertyValue(id, 'Pset_Bulk', 'Code');

it('round-trips an SDK positional attribute clear through viewer history (#11104)', async (t) => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial));
  const ifcDataStore = await parse();
  const model = { ...fixtureModel('m'), ifcDataStore };
  install([]);
  useViewerStore.setState({
    ...fixtureModels(model), changeSets: new Map(), activeChangeSetId: null,
    editEnabled: true, collabRoomId: null,
  });
  const sdk = createStoreAdapter(useViewerStore);
  const query = createQueryAdapter(useViewerStore);
  const ref = { modelId: model.id, expressId: WALLS[0] };
  const name = () => query.entityData(ref)?.name;
  assert.equal(name(), `W${ref.expressId}`);

  sdk.setPositionalAttribute(ref, 2, undefined);
  const state = useViewerStore.getState();
  const view = state.getMutationView(model.id);
  assert.ok(view);
  const mutations = view.getMutations();
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].type, 'UPDATE_POSITIONAL_ATTRIBUTE');
  assert.ok(state.recordMutationBatch(model.id, mutations));

  const recorded = useViewerStore.getState();
  assert.ok(recorded.activeChangeSetId);
  const exported = recorded.exportChangeSet(recorded.activeChangeSetId);
  assert.ok(exported);
  const imported = recorded.importChangeSet(exported);
  assert.ok(imported);
  const rows = useViewerStore.getState().changeSets.get(imported)?.mutations;
  assert.ok(rows);
  assert.equal(rows[0].newValue, null, 'the exported clear retains an explicit STEP unset value');
  assert.deepEqual(rows, mutations);
  assert.equal(name(), '');

  recorded.undo(model.id);
  assert.equal(name(), `W${ref.expressId}`);
  view.applyMutations(rows);
  assert.equal(name(), '', 'the imported history entry clears the original Name again');
});

describe('bulk writers are one undo step (#5861)', () => {
  let store: IfcDataStore;
  beforeEach(async () => { store ??= await parse(); });

  it('a Bulk run over N walls is reverted by one undo and re-applied by one redo', () => {
    const view = install(['m']).get('m')!;
    const engine = new BulkQueryEngine(store.entities, view);
    const ids = engine.select({ entityTypes: [...new Set(WALLS.map((id) => store.entities.getTypeEnum(id)))] });
    assert.deepEqual([...ids].sort(), WALLS);
    const mutations = ids.map((id) => engine.applyAction(id, {
      type: 'SET_PROPERTY', psetName: 'Pset_Bulk', propName: 'Code', value: 'X', valueType: PropertyValueType.Label,
    })).filter((m): m is Mutation => m !== null);

    useViewerStore.getState().recordMutationBatch('m', mutations);
    assert.ok(useViewerStore.getState().dirtyModels.has('m'), 'the run marks the model dirty');

    useViewerStore.getState().undo('m');
    for (const id of WALLS) assert.equal(value(view, id), null, `wall #${id} restored`);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 0);

    useViewerStore.getState().redo('m');
    for (const id of WALLS) assert.equal(value(view, id), 'X', `wall #${id} re-applied`);
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 0);
  });

  it('a CSV import is reverted by one undo', async () => {
    const view = install(['m']).get('m')!;
    const csv = ['Name,Code', ...WALLS.map((id) => `W${id},C${id}`)].join('\n');
    const stats = await new CsvConnector(store.entities, view, store.strings).importAsync(csv, {
      matchStrategy: { type: 'name', column: 'Name' },
      propertyMappings: [{ sourceColumn: 'Code', targetPset: 'Pset_Bulk', targetProperty: 'Code', valueType: PropertyValueType.Label }],
    }, () => {});
    assert.equal(stats.mutations.length, WALLS.length);
    for (const id of WALLS) assert.equal(value(view, id), `C${id}`);

    useViewerStore.getState().recordMutationBatch('m', stats.mutations);
    useViewerStore.getState().undo('m');
    for (const id of WALLS) assert.equal(value(view, id), null, `wall #${id} restored`);
  });

  it('a cancelled run keeps its applied part undoable, and only the batch is undone', () => {
    const view = install(['m']).get('m')!;
    // An earlier, separate edit that must survive the batch undo.
    const before = view.setProperty(WALLS[4], 'Pset_Bulk', 'Code', 'KEEP', PropertyValueType.Label);
    useViewerStore.getState().recordMutationBatch('m', [before]);
    // The run stopped after two of five entities.
    const applied = WALLS.slice(0, 2).map((id) => view.setProperty(id, 'Pset_Bulk', 'Code', 'X', PropertyValueType.Label));
    useViewerStore.getState().recordMutationBatch('m', applied);

    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[0]), null);
    assert.equal(value(view, WALLS[1]), null);
    assert.equal(value(view, WALLS[4]), 'KEEP', 'the undo stops at the batch boundary');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1);
  });

  it('a batch lands on the edited model only (N models)', () => {
    const views = install(['a', 'b']);
    const m = views.get('b')!.setProperty(WALLS[0], 'Pset_Bulk', 'Code', 'X', PropertyValueType.Label);
    useViewerStore.getState().recordMutationBatch('b', [m]);
    assert.equal(useViewerStore.getState().undoStacks.get('a'), undefined);
    assert.equal(useViewerStore.getState().undoStacks.get('b')!.length, 1);
    assert.deepEqual([...useViewerStore.getState().dirtyModels], ['b']);
    useViewerStore.getState().undo('a');
    assert.equal(value(views.get('b')!, WALLS[0]), 'X', 'undo on another model leaves it alone');
    useViewerStore.getState().undo('b');
    assert.equal(value(views.get('b')!, WALLS[0]), null);
  });

  it('a Bulk retype (SET_ENTITY_TYPE) is reverted by one undo and re-applied by one redo (#5958)', () => {
    const view = install(['m']).get('m')!;
    const engine = new BulkQueryEngine(store.entities, view);
    const mutations = WALLS.map((id) => engine.applyAction(id, { type: 'SET_ENTITY_TYPE', entityType: 'IfcColumn' }))
      .filter((m): m is Mutation => m !== null);
    assert.equal(mutations.length, WALLS.length);
    useViewerStore.getState().recordMutationBatch('m', mutations);

    useViewerStore.getState().undo('m');
    for (const id of WALLS) assert.equal(view.getEntityTypeMutation(id), null, `wall #${id} keeps its class`);
    useViewerStore.getState().redo('m');
    for (const id of WALLS) assert.equal(view.getEntityTypeMutation(id)?.newType.toUpperCase(), 'IFCCOLUMN', `wall #${id} retyped again`);
  });

  it('chunks recorded under one batch id are one undo step (#5958)', () => {
    const view = install(['m']).get('m')!;
    const write = (ids: readonly number[]) => ids.map((id) => view.setProperty(id, 'Pset_Bulk', 'Code', 'X', PropertyValueType.Label));
    const batchId = useViewerStore.getState().recordMutationBatch('m', write(WALLS.slice(0, 2)));
    assert.ok(batchId);
    assert.equal(useViewerStore.getState().recordMutationBatch('m', write(WALLS.slice(2)), batchId), batchId);

    useViewerStore.getState().undo('m');
    for (const id of WALLS) assert.equal(value(view, id), null, `wall #${id} restored`);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 0);
  });

  it('a chunk never extends a tag map another writer has replaced since (#5958)', () => {
    const view = install(['m']).get('m')!;
    const write = (ids: readonly number[]) => ids.map((id) => view.setProperty(id, 'Pset_Bulk', 'Code', 'X', PropertyValueType.Label));
    const batchId = useViewerStore.getState().recordMutationBatch('m', write(WALLS.slice(0, 2)))!;
    const before = useViewerStore.getState().mutationBatchTags;
    // Another writer tags something in between: the map is replaced.
    useViewerStore.getState().tagMutationBatch(['elsewhere'], 'other');
    const later = write(WALLS.slice(2));
    useViewerStore.getState().recordMutationBatch('m', later, batchId);
    assert.ok(later.every((m) => !before.has(m.id)), 'the replaced map is left as it was');
    assert.ok(later.every((m) => useViewerStore.getState().mutationBatchTags.get(m.id) === batchId));
    useViewerStore.getState().undo('m');
    for (const id of WALLS) assert.equal(value(view, id), null, `wall #${id} restored by one undo`);
  });

  it('recording a 100,000-mutation run in 500-mutation chunks stays fast (#5958)', () => {
    const view = install(['m']).get('m')!;
    const chunks: Mutation[][] = [];
    for (let c = 0; c < 200; c += 1) {
      chunks.push(Array.from({ length: 500 }, (_, i) => view.setProperty(c * 500 + i + 1, 'Pset_Bulk', 'Code', 'X', PropertyValueType.Label)));
    }
    const t0 = performance.now();
    let batchId: string | undefined;
    for (const chunk of chunks) batchId = useViewerStore.getState().recordMutationBatch('m', chunk, batchId) ?? batchId;
    const elapsed = performance.now() - t0;
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 100_000);
    assert.ok(elapsed < 3_000, `recording took ${elapsed.toFixed(0)} ms`);
    useViewerStore.getState().undo('m');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 0, 'still one undo step');
  });

  it('every chunk of a run ends the placement redo branch, not only the first (#5958)', () => {
    const view = install(['m']).get('m')!;
    const write = (id: number) => [view.setProperty(id, 'Pset_Bulk', 'Code', 'X', PropertyValueType.Label)];
    const batchId = useViewerStore.getState().recordMutationBatch('m', write(WALLS[0]))!;
    // A model move lands mid-run and is undone: it sits on the placement redo branch.
    const move = { timestamp: Date.now() } as ViewerState['modelPlacement']['redo'][number];
    useViewerStore.setState((s) => ({ modelPlacement: { ...s.modelPlacement, undo: [], redo: [move] } }));
    useViewerStore.getState().recordMutationBatch('m', write(WALLS[1]), batchId);
    assert.deepEqual(useViewerStore.getState().modelPlacement.redo, [], 'a new chunk is a new operation');
  });

  it('undoing a 10,000-mutation batch neither overflows the stack nor takes seconds', () => {
    const view = install(['m']).get('m')!;
    const mutations: Mutation[] = [];
    for (let i = 1; i <= 10_000; i += 1) mutations.push(view.setProperty(i, 'Pset_Bulk', 'Code', 'X', PropertyValueType.Label));
    useViewerStore.getState().recordMutationBatch('m', mutations);
    const t0 = performance.now();
    useViewerStore.getState().undo('m');
    const elapsed = performance.now() - t0;
    assert.equal(value(view, 1), null);
    assert.equal(value(view, 10_000), null);
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 10_000);
    assert.ok(elapsed < 2_000, `undo took ${elapsed.toFixed(0)} ms`);
    useViewerStore.getState().redo('m');
    assert.equal(value(view, 10_000), 'X');
  });

  it('preserves explicit property dataType across undo and redo', () => {
    const view = install(['m']).get('m')!;
    const m = view.setProperty(WALLS[0], 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String, undefined, false, 'IfcText');
    assert.equal(m.dataType, 'IfcText');
    useViewerStore.getState().recordMutationBatch('m', [m]);
    useViewerStore.getState().undo('m');
    assert.equal(view.getPropertyMutation(WALLS[0], 'Pset_WallCommon', 'Status'), undefined);
    useViewerStore.getState().redo('m');
    assert.equal(view.getPropertyMutation(WALLS[0], 'Pset_WallCommon', 'Status')?.dataType, 'IfcText');
  });

  it('restores the dataType an undone property update replaced (#12585)', () => {
    const view = install(['m']).get('m')!;
    const status = () => view.getPropertyMutation(WALLS[0], 'Pset_WallCommon', 'Status');
    const edit = (value: string, dataType?: string) => useViewerStore.getState().recordMutationBatch('m', [
      view.setProperty(WALLS[0], 'Pset_WallCommon', 'Status', value, PropertyValueType.String, undefined, false, dataType),
    ]);
    edit('EXISTING', 'IfcText');
    edit('NEW', 'IfcLabel');
    edit('PLANNED');
    useViewerStore.getState().undo('m');
    assert.deepEqual([status()?.value, status()?.dataType], ['NEW', 'IfcLabel']);
    useViewerStore.getState().undo('m');
    assert.deepEqual([status()?.value, status()?.dataType], ['EXISTING', 'IfcText']);
    useViewerStore.getState().redo('m');
    assert.deepEqual([status()?.value, status()?.dataType], ['NEW', 'IfcLabel']);
  });
});

describe('split batch runs and history gaps (#14874)', () => {
  const PLACE = { group: 'property', set: 'Pset_Bulk', name: 'Code' } as const;
  const reset = (t: TestContext, withStore?: IfcDataStore) => {
    const initial = useViewerStore.getState();
    t.after(() => useViewerStore.setState(initial));
    const view = install(['m']).get('m')!;
    useViewerStore.setState({
      ...(withStore ? fixtureModels({ ...fixtureModel('m'), ifcDataStore: withStore }) : {}),
      collabGeometryNotice: null,
      removedNewEntities: new Map(),
      removedMeshes: new Map(),
      editEnabled: true,
      collabRoomId: null,
    });
    return view;
  };
  const setCode = (view: MutablePropertyView, id: number, code: string) =>
    view.setProperty(id, 'Pset_Bulk', 'Code', code, PropertyValueType.Label);

  it('marks a gap beneath an ended batch run even when another run of the same batch stays', (t) => {
    const view = reset(t);
    const batchA = useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[0], 'A1')])!;
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[1], 'B')]);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[2], 'A2')], batchA);

    useViewerStore.getState().invalidateHistoryForEntity('m', WALLS[2], PLACE);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);

    useViewerStore.getState().undo('m');
    assert.match(String(useViewerStore.getState().collabGeometryNotice), /can no longer be undone/);
    assert.equal(value(view, WALLS[1]), 'B', 'interleaved edit stays on the first undo');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);

    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[1]), null);
    assert.equal(value(view, WALLS[0]), 'A1');

    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[0]), null);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 0);
  });

  it('marks a gap beneath an older ended batch run even when a newer run of the same batch stays', (t) => {
    const view = reset(t);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[3], 'X')]);
    const batchA = useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[0], 'A1')])!;
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[1], 'B')]);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[2], 'A2')], batchA);

    useViewerStore.getState().invalidateHistoryForEntity('m', WALLS[0], PLACE);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 3);

    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[2]), null);
    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[1]), null);

    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().undo('m');
    assert.match(String(useViewerStore.getState().collabGeometryNotice), /can no longer be undone/);
    assert.equal(value(view, WALLS[3]), 'X', 'older step stays until the gap is reported');

    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[3]), null);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 0);
  });

  it('does not mark a gap when part of the same contiguous batch run stays', (t) => {
    const view = reset(t);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[3], 'X')]);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[0], 'A1'), setCode(view, WALLS[1], 'A2')]);

    useViewerStore.getState().invalidateHistoryForEntity('m', WALLS[1], PLACE);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);

    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().undo('m');
    assert.equal(useViewerStore.getState().collabGeometryNotice, null);
    assert.equal(value(view, WALLS[0]), null);
    assert.equal(value(view, WALLS[3]), 'X');
  });

  it('stops undo batch replay at a gap between same-tag runs', (t) => {
    const view = reset(t);
    const batchA = useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[0], 'A1')])!;
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[1], 'B')]);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[2], 'A2')], batchA);

    useViewerStore.getState().invalidateHistoryForEntity('m', WALLS[1], PLACE);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);

    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[2]), null, 'top run undone');
    assert.equal(value(view, WALLS[0]), 'A1', 'older run beneath the gap stays');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1);

    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().undo('m');
    assert.match(String(useViewerStore.getState().collabGeometryNotice), /can no longer be undone/);
    assert.equal(value(view, WALLS[0]), 'A1');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1);

    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[0]), null);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 0);
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 2);

    // Round trip: after the one-shot gap notice was consumed, redo still keeps the separated runs apart.
    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().redo('m');
    assert.equal(useViewerStore.getState().collabGeometryNotice, null);
    assert.equal(value(view, WALLS[0]), 'A1', 'first redo replays only the older run');
    assert.equal(value(view, WALLS[2]), null, 'later run stays undone across the durable boundary');
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 1);

    useViewerStore.getState().redo('m');
    assert.equal(useViewerStore.getState().collabGeometryNotice, null);
    assert.equal(value(view, WALLS[0]), 'A1');
    assert.equal(value(view, WALLS[2]), 'A2', 'second redo replays the later run');
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 0);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);

    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[2]), null, 'undo after round trip still stops between runs');
    assert.equal(value(view, WALLS[0]), 'A1');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1);
  });

  it('stops redo batch replay at a gap between same-tag runs', (t) => {
    const view = reset(t);
    const batchA = useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[0], 'A1')])!;
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[1], 'B')]);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[2], 'A2')], batchA);
    useViewerStore.getState().undo('m');
    useViewerStore.getState().undo('m');
    useViewerStore.getState().undo('m');
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 3);

    useViewerStore.getState().invalidateHistoryForEntity('m', WALLS[1], PLACE);
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 2);

    useViewerStore.getState().redo('m');
    assert.equal(value(view, WALLS[0]), 'A1', 'top redo run applied');
    assert.equal(value(view, WALLS[2]), null, 'older redo run beneath the gap stays undone');
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 1);

    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().redo('m');
    assert.match(String(useViewerStore.getState().collabGeometryNotice), /can no longer be redone/);
    assert.equal(value(view, WALLS[2]), null);

    useViewerStore.getState().redo('m');
    assert.equal(value(view, WALLS[2]), 'A2');
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 0);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);

    // Round trip: after the one-shot gap notice was consumed, undo still keeps the separated runs apart.
    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().undo('m');
    assert.equal(useViewerStore.getState().collabGeometryNotice, null);
    assert.equal(value(view, WALLS[2]), null, 'first undo replays only the later run');
    assert.equal(value(view, WALLS[0]), 'A1', 'older run stays applied across the durable boundary');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1);

    useViewerStore.getState().undo('m');
    assert.equal(useViewerStore.getState().collabGeometryNotice, null);
    assert.equal(value(view, WALLS[0]), null, 'second undo replays the older run');
    assert.equal(value(view, WALLS[2]), null);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 0);
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 2);

    useViewerStore.getState().redo('m');
    assert.equal(value(view, WALLS[0]), 'A1', 'redo after round trip still stops between runs');
    assert.equal(value(view, WALLS[2]), null);
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 1);
  });

  it('preserves multi-mutation runs across undo and redo round trips after a consumed gap', (t) => {
    const view = reset(t);
    const batchA = useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[0], 'A1a'), setCode(view, WALLS[1], 'A1b')])!;
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[2], 'B')]);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[3], 'A2a'), setCode(view, WALLS[4], 'A2b')], batchA);

    useViewerStore.getState().invalidateHistoryForEntity('m', WALLS[2], PLACE);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 4);

    useViewerStore.getState().undo('m');
    assert.deepEqual([value(view, WALLS[0]), value(view, WALLS[1]), value(view, WALLS[3]), value(view, WALLS[4])], ['A1a', 'A1b', null, null]);
    useViewerStore.getState().undo('m');
    assert.match(String(useViewerStore.getState().collabGeometryNotice), /can no longer be undone/);
    useViewerStore.getState().undo('m');
    assert.deepEqual([value(view, WALLS[0]), value(view, WALLS[1]), value(view, WALLS[3]), value(view, WALLS[4])], [null, null, null, null]);

    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().redo('m');
    assert.deepEqual([value(view, WALLS[0]), value(view, WALLS[1]), value(view, WALLS[3]), value(view, WALLS[4])], ['A1a', 'A1b', null, null]);
    useViewerStore.getState().redo('m');
    assert.deepEqual([value(view, WALLS[0]), value(view, WALLS[1]), value(view, WALLS[3]), value(view, WALLS[4])], ['A1a', 'A1b', 'A2a', 'A2b']);

    useViewerStore.getState().undo('m');
    assert.deepEqual([value(view, WALLS[0]), value(view, WALLS[1]), value(view, WALLS[3]), value(view, WALLS[4])], ['A1a', 'A1b', null, null]);
    useViewerStore.getState().undo('m');
    assert.deepEqual([value(view, WALLS[0]), value(view, WALLS[1]), value(view, WALLS[3]), value(view, WALLS[4])], [null, null, null, null]);
  });

  it('stops top-step creation scans at a gap so parts referenced beneath the gap stay alive', async (t) => {
    const store = await parse();
    const view = reset(t, store);
    view.setExpressIdWatermark(1000);
    const point = view.createEntity('IfcCartesianPoint', [[0, 0, 0]]);
    const pointMutation = view.getMutations().at(-1)!;
    const placement = view.createEntity('IfcAxis2Placement3D', [`#${point.expressId}`, null, null]);
    const placementMutation = view.getMutations().at(-1)!;
    // Expose both rows and refresh so PartsInUse scans non-created entities using `createdByTop`.
    assert.ok(view.getNewEntity(point.expressId)?.attributes);
    assert.ok(view.getNewEntity(placement.expressId)?.attributes);
    assert.deepEqual([...view.getNewEntitiesReferencing(point.expressId)].map((row) => row.expressId), [placement.expressId]);
    assert.ok(view.getReferenceLookupSize() > view.getNewEntityCount());

    const batchA = useViewerStore.getState().recordMutationBatch('m', [placementMutation])!;
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[0], 'B')]);
    useViewerStore.getState().recordMutationBatch('m', [pointMutation], batchA);

    useViewerStore.getState().invalidateHistoryForEntity('m', WALLS[0], PLACE);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);

    useViewerStore.getState().undo('m');
    assert.equal(view.hasNewEntity(point.expressId), true, 'part referenced beneath the gap stays in the view');
    assert.equal(view.hasNewEntity(placement.expressId), true);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1);

    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().undo('m');
    assert.match(String(useViewerStore.getState().collabGeometryNotice), /can no longer be undone/);
    assert.equal(view.hasNewEntity(placement.expressId), true);

    useViewerStore.getState().undo('m');
    assert.equal(view.hasNewEntity(placement.expressId), false);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 0);
  });

  it('does not redo an already-undone same-tag run when rollback fails before first flush', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    const store = await parse();
    const view = reset(t, store);
    view.setExpressIdWatermark(1000);
    const wall = view.createEntity('IfcWall', ['0AddedWall000000000001', null, 'AddedWall', null, null, null, null, null, null]);
    const wallMutation = view.getMutations().at(-1)!;
    const rel = view.createEntity('IfcRelVoidsElement', ['0RelVoids0000000000001', null, null, null, `#${wall.expressId}`, `#${WALLS[0]}`]);
    const relMutation = view.getMutations().at(-1)!;

    const batchA = useViewerStore.getState().recordMutationBatch('m', [wallMutation])!;
    useViewerStore.getState().recordMutationBatch('m', [relMutation]);
    useViewerStore.getState().recordMutationBatch('m', [setCode(view, WALLS[2], 'A2')], batchA);

    useViewerStore.getState().invalidateHistoryForEntity('m', rel.expressId);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);

    // Undo A2: stops at the gap above A1, leaving A2 on the redo stack.
    useViewerStore.getState().undo('m');
    assert.equal(value(view, WALLS[2]), null, 'A2 undone');
    assert.equal(view.hasNewEntity(wall.expressId), true, 'A1 stays applied beneath the gap');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1);
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 1);

    // Consume the one-shot gap notice for removed B.
    useViewerStore.setState({ collabGeometryNotice: null });
    useViewerStore.getState().undo('m');
    assert.match(String(useViewerStore.getState().collabGeometryNotice), /can no longer be undone/);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1);
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 1);

    // Undo A1 throws ElementInUseError before first flush because live `rel` still references `wall`.
    // Rollback must not restore unrelated already-undone A2 from the redo stack.
    useViewerStore.getState().undo('m');
    assert.equal(log.mock.callCount(), 1, 'A1 undo hit rollback');
    assert.equal(view.hasNewEntity(wall.expressId), true, 'failed A1 undo leaves A1 applied');
    assert.equal(value(view, WALLS[2]), null, 'A2 stays undone after A1 rollback');
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 1, 'A1 stays on undo stack');
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 1, 'A2 stays on redo stack');

    // A2 remains redoable on its own.
    useViewerStore.getState().redo('m');
    assert.equal(value(view, WALLS[2]), 'A2', 'A2 can still be redone');
    assert.equal(useViewerStore.getState().redoStacks.get('m')!.length, 0);
    assert.equal(useViewerStore.getState().undoStacks.get('m')!.length, 2);
  });
});
