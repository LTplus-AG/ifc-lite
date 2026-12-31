// SPDX-License-Identifier: MPL-2.0
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView, changeSetToOps, recordsInEffect, restoreOverlay, snapshotOverlay, type OverlaySnapshotV1 } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { composeIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import { BrowserLayerStore } from '@/lib/layers/browser-store.js';
import { buildDeltaNodes, publishViewerDraft } from '@/lib/layers/publish.js';
import { useViewerStore } from '@/store/index.js';

const guid = '0GUID00000000000000020';
/** The choice in effect: that of the class change, or else the named edit. */
const sessionChoice = (view: MutablePropertyView): string | undefined => view.getEntityTypeMutation(20)?.predefinedType
  ?? view.getAttributeMutationsForEntity(20).find(row => row.name === 'PredefinedType')?.value;
const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('history.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#20=IFCSLAB('${guid}',$,'Slab',$,$,$,$,$,.FLOOR.);
ENDSEC;
END-ISO-10303-21;`;

for (const order of ['ATC', 'ACT', 'TAC', 'TCA', 'CAT', 'CTA', 'TF', 'AA', 'legacy TF']) {
  it(`undo and redo keep the session, file and layer aligned for ${order} (#15380)`, async t => {
    const initial = useViewerStore.getState();
    t.after(() => useViewerStore.setState(initial));
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
    let view = new MutablePropertyView(null, 'm');
    const choices: Array<string | undefined> = [undefined];
    for (const edit of order.replace('legacy ', '')) {
      const value = edit === 'A' ? (choices.length === 1 ? 'ROOF' : 'FLOOR')
        : edit === 'T' ? 'BASESLAB' : edit === 'F' ? 'FLOOR' : undefined;
      if (edit === 'A') view.setAttribute(20, 'PredefinedType', value!);
      else view.setEntityType(20, 'IfcSlab', value, 'IfcSlab');
      choices.push(value ?? choices.at(-1));
    }
    if (order.startsWith('legacy')) {
      const options = { sourceContentHash: 'b'.repeat(64) };
      const dto = JSON.parse(snapshotOverlay(view, options));
      for (const row of dto.journal) Reflect.deleteProperty(row, 'predefinedBefore');
      view = new MutablePropertyView(null, 'm');
      restoreOverlay(view, JSON.stringify(dto), options);
    }
    useViewerStore.setState({
      mutationViews: new Map([['m', view]]), undoStacks: new Map([['m', view.getMutations()]]),
      redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), changeSets: new Map(),
      activeChangeSetId: null, collabRoomId: null, editEnabled: true,
    });
    const verify = (at: number) => {
      const expected = choices[at];
      const mutations = recordsInEffect(view.getMutations());
      const { ops } = changeSetToOps({ id: 'c', name: 'edits', createdAt: 0, applied: false, mutations }, { globalIdOf: () => guid });
      const node = buildDeltaNodes(ops, []).find(item => item.path === guid);
      assert.equal(node?.attributes?.['bsi::ifc::prop::PredefinedType'], expected, 'published layer');
      assert.equal(sessionChoice(view), expected, 'session');
      const saved = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      assert.ok(new TextDecoder().decode(saved.content).includes(`#20=IFCSLAB('${guid}',$,'Slab',$,$,$,$,$,.${expected ?? 'FLOOR'}.);`));
      if (at === 0) assert.equal(view.getEntityTypeMutation(20), null);
    };
    verify(choices.length - 1);
    for (let i = choices.length - 2; i >= 0; i--) { useViewerStore.getState().undo('m'); verify(i); }
    for (let i = 1; i < choices.length; i++) { useViewerStore.getState().redo('m'); verify(i); }
  });
}

// A pre-#15380 writer kept a named attribute and the retype in separate rows.
// NOTDEFINED belongs to both classes and differs from the file's FLOOR.
for (const choice of ['PARAPET', null] as const) {
  it(`pre-field session keeps a mixed retype with ${choice ?? 'no explicit choice'} through publish, STEP, undo and reload (#15380)`, async t => {
    const initial = useViewerStore.getState();
    t.after(() => useViewerStore.setState(initial));
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
    const options = { sourceContentHash: 'b'.repeat(64), schema: 'IFC4' };
    const fresh = () => new MutablePropertyView(null, 'm');
    const old: OverlaySnapshotV1 = JSON.parse(snapshotOverlay(fresh(), options));
    const attribute = { attribute: 'PredefinedType', value: 'NOTDEFINED', oldValue: 'FLOOR' };
    old.state.attributes = [[20, 'PredefinedType', attribute]];
    old.state.retypes = [[20, { oldType: 'IfcSlab', newType: 'IfcWall', predefinedType: choice }]];
    const target = { modelId: 'm', entityId: 20, timestamp: 1 };
    old.journal = [
      { ...target, id: 'a', type: 'UPDATE_ATTRIBUTE', attributeName: 'PredefinedType', oldValue: 'FLOOR', newValue: 'NOTDEFINED' },
      { ...target, id: 'b', type: 'UPDATE_ENTITY_TYPE', entityType: 'IfcWall', oldValue: 'IfcSlab', newValue: 'IfcWall', predefinedType: choice },
    ];
    old.history = { undo: ['a', 'b'], redo: [], groups: [], parked: [] };

    function load(json: string) {
      const view = fresh();
      const { history, historyDroppedReason } = restoreOverlay(view, json, options);
      assert.ok(history, historyDroppedReason);
      const rows = new Map(view.getMutations().map(row => [row.id, row]));
      const stack = (ids: string[]) => ids.map(id => rows.get(id)!);
      useViewerStore.setState({
        mutationViews: new Map([['m', view]]), undoStacks: new Map([['m', stack(history.undo)]]),
        redoStacks: new Map([['m', stack(history.redo)]]), mutationBatchTags: new Map(),
        dirtyModels: new Set(), changeSets: new Map(), activeChangeSetId: null, collabRoomId: null, editEnabled: true,
      });
      return view;
    }

    function verify(view: MutablePropertyView, retyped: boolean) {
      const expected = retyped && choice ? choice : 'NOTDEFINED';
      const mutations = recordsInEffect(view.getMutations());
      assert.deepEqual(mutations.map(row => row.id), retyped ? ['a', 'b'] : ['a']);
      assert.equal(view.getEntityTypeMutation(20)?.newType, retyped ? 'IfcWall' : undefined);
      assert.equal(sessionChoice(view), expected);
      const { ops } = changeSetToOps({ id: 'c', name: 'edits', createdAt: 0, applied: false, mutations }, { globalIdOf: () => guid });
      const attrs = buildDeltaNodes(ops, []).find(node => node.path === guid)?.attributes;
      assert.deepEqual(attrs?.['bsi::ifc::class'], retyped ? { code: 'IfcWall' } : undefined);
      assert.equal(attrs?.['bsi::ifc::prop::PredefinedType'], expected);
      const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      const keyword = retyped ? 'IFCWALL' : 'IFCSLAB';
      assert.ok(new TextDecoder().decode(content).includes(`#20=${keyword}('${guid}',$,'Slab',$,$,$,$,$,.${expected}.);`));
    }

    const view = load(JSON.stringify(old));
    verify(view, true);
    useViewerStore.getState().undo('m');
    verify(view, false);
    const { undoStacks, redoStacks } = useViewerStore.getState();
    const undo = undoStacks.get('m')!.map(row => row.id);
    const redo = redoStacks.get('m')!.map(row => row.id);
    const reopened = load(snapshotOverlay(view, { ...options, history: { undo, redo, groups: [], parked: [] } }));
    verify(reopened, false);
    useViewerStore.getState().redo('m');
    verify(reopened, true);
  });
}

it('bound attribute source keeps retype, positional, and named PredefinedType aligned through undo and redo (#15380)', async t => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial));
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'm');
  view.setAttributeSource(store);
  view.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcSlab');
  view.setPositionalAttribute(20, 8, '.ROOF.');
  view.setAttribute(20, 'PredefinedType', 'FLOOR');
  useViewerStore.setState({
    mutationViews: new Map([['m', view]]), undoStacks: new Map([['m', view.getMutations()]]),
    redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), changeSets: new Map(),
    activeChangeSetId: null, collabRoomId: null, editEnabled: true,
  });
  const stepValue = () => {
    const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    return new TextDecoder().decode(content).match(/#20=IFCSLAB\([^;]*,\.([A-Z]+)\.\);/)?.[1];
  };
  assert.equal(stepValue(), 'FLOOR');
  assert.equal(sessionChoice(view), 'FLOOR');
  assert.equal(view.getPositionalMutationsForEntity(20)?.has(8) ?? false, false);
  useViewerStore.getState().undo('m');
  assert.equal(stepValue(), 'ROOF');
  assert.equal(sessionChoice(view), undefined);
  assert.equal(view.getPositionalMutationsForEntity(20)?.get(8), '.ROOF.');
  useViewerStore.getState().undo('m');
  assert.equal(stepValue(), 'BASESLAB');
  assert.equal(sessionChoice(view), 'BASESLAB');
  assert.equal(view.getPositionalMutationsForEntity(20)?.has(8) ?? false, false);
  useViewerStore.getState().undo('m');
  assert.equal(stepValue(), 'FLOOR');
  assert.equal(view.getEntityTypeMutation(20), null);
  useViewerStore.getState().redo('m');
  assert.equal(stepValue(), 'BASESLAB');
  useViewerStore.getState().redo('m');
  assert.equal(stepValue(), 'ROOF');
  assert.equal(sessionChoice(view), undefined);
  useViewerStore.getState().redo('m');
  assert.equal(stepValue(), 'FLOOR');
});

it('bound positional PredefinedType and class choice displace each other across view, layer, STEP and undo (#15380)', async t => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial));
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'm');
  view.setAttributeSource(store);
  view.setPositionalAttribute(20, 8, '.ROOF.');
  view.setEntityType(20, 'IfcSlab', 'BASESLAB', 'IfcSlab');
  view.setPositionalAttribute(20, 8, '.FLOOR.');
  useViewerStore.setState({
    mutationViews: new Map([['m', view]]), undoStacks: new Map([['m', view.getMutations()]]),
    redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), changeSets: new Map(),
    activeChangeSetId: null, collabRoomId: null, editEnabled: true,
  });
  const checkState = (expected: string, hasPositional: boolean) => {
    const mutations = recordsInEffect(view.getMutations());
    const { ops } = changeSetToOps({ id: 'c', name: 'edits', createdAt: 0, applied: false, mutations }, { globalIdOf: () => guid, ifcTypeOf: () => 'IfcSlab' });
    const attrs = buildDeltaNodes(ops, []).find(node => node.path === guid)?.attributes;
    assert.equal(attrs?.['bsi::ifc::prop::PredefinedType'], expected);
    assert.equal(attrs?.['bsi::ifc::prop::@8'], undefined);
    assert.equal(view.getPositionalMutationsForEntity(20)?.has(8) ?? false, hasPositional);
    const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    assert.ok(new TextDecoder().decode(content).includes(`#20=IFCSLAB('${guid}',$,'Slab',$,$,$,$,$,.${expected}.);`));
  };
  checkState('FLOOR', true);
  useViewerStore.getState().undo('m');
  checkState('BASESLAB', false);
  useViewerStore.getState().undo('m');
  checkState('ROOF', true);
  useViewerStore.getState().redo('m');
  checkState('BASESLAB', false);
  useViewerStore.getState().redo('m');
  checkState('FLOOR', true);
});

it('publishViewerDraft clears an invalid base PredefinedType on class-only retype and preserves a valid one (#15380)', async () => {
  const base: IfcxFile = {
    header: { id: 'base', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: '2026-01-01T00:00:00Z' },
    imports: [],
    schemas: {},
    data: [{
      path: guid,
      attributes: {
        'bsi::ifc::class': { code: 'IfcWall', uri: 'u' },
        'bsi::ifc::prop::PredefinedType': 'STANDARD',
      },
    }],
  };
  // Class-only retype to IfcSlab invalidates STANDARD -> delta emits explicit null so composition clears it.
  const slabView = new MutablePropertyView(null, 'm');
  slabView.setEntityType(20, 'IfcSlab', null, 'IfcWall');
  const slabStore = await BrowserLayerStore.open();
  const slabPublished = publishViewerDraft({
    store: slabStore,
    stackFiles: [base],
    mutations: recordsInEffect(slabView.getMutations()),
    pathOf: (id) => (id === 20 ? guid : undefined),
    intent: 'Retype wall to slab',
    authorPrincipal: 'alice',
    refName: 'local',
  });
  assert.equal(slabPublished.skippedCount, 0);
  const slabDelta = slabPublished.file.data.find(node => node.path === guid)?.attributes;
  assert.deepEqual(slabDelta?.['bsi::ifc::class'], { code: 'IfcSlab' });
  assert.equal(slabDelta?.['bsi::ifc::prop::PredefinedType'], null);
  const slabComposed = composeIfcx({ ...base, data: [...base.data, ...slabPublished.file.data] }).get(guid);
  assert.equal(slabComposed?.attributes.has('bsi::ifc::prop::PredefinedType'), false);

  // Class-only retype to IfcWallStandardCase keeps STANDARD valid -> delta omits PredefinedType so base shines through.
  const wallView = new MutablePropertyView(null, 'm');
  wallView.setEntityType(20, 'IfcWallStandardCase', null, 'IfcWall');
  const wallStore = await BrowserLayerStore.open();
  const wallPublished = publishViewerDraft({
    store: wallStore,
    stackFiles: [base],
    mutations: recordsInEffect(wallView.getMutations()),
    pathOf: (id) => (id === 20 ? guid : undefined),
    intent: 'Retype wall to wall standard case',
    authorPrincipal: 'alice',
    refName: 'local',
  });
  assert.equal(wallPublished.skippedCount, 0);
  const wallDelta = wallPublished.file.data.find(node => node.path === guid)?.attributes;
  assert.deepEqual(wallDelta?.['bsi::ifc::class'], { code: 'IfcWallStandardCase' });
  assert.equal(Object.hasOwn(wallDelta ?? {}, 'bsi::ifc::prop::PredefinedType'), false);
  const wallComposed = composeIfcx({ ...base, data: [...base.data, ...wallPublished.file.data] }).get(guid);
  assert.equal(wallComposed?.attributes.get('bsi::ifc::prop::PredefinedType'), 'STANDARD');
});

for (const [name, edit, expected] of [
  ['a named ROOF before the wall becomes a slab', view => { view.setAttribute(20, 'PredefinedType', 'ROOF'); view.setEntityType(20, 'IfcSlab', null, 'IfcWall'); }, { cls: 'IfcSlab', type: 'ROOF', skipped: 0 }],
  ['slab ROOF through a column', view => { view.setEntityType(20, 'IfcSlab', 'ROOF', 'IfcWall'); view.setEntityType(20, 'IfcColumn'); view.setEntityType(20, 'IfcSlab'); }, { cls: 'IfcSlab', type: 'ROOF', skipped: 0 }],
  ['a named ROOF before the wall becomes a column', view => { view.setAttribute(20, 'PredefinedType', 'ROOF'); view.setEntityType(20, 'IfcColumn', null, 'IfcWall'); }, { cls: 'IfcColumn', type: undefined, skipped: 1 }],
  ['a named IFC4X3 value', view => { view.setAttribute(20, 'PredefinedType', 'RETAININGWALL'); }, { cls: 'IfcWall', type: 'RETAININGWALL', skipped: 0 }],
  ['an IFC4X3 value chosen with the class', view => { view.setEntityType(20, 'IfcWall', 'RETAININGWALL', 'IfcWall'); }, { cls: 'IfcWall', type: 'RETAININGWALL', skipped: 0 }],
] satisfies Array<[string, (view: MutablePropertyView) => void, { cls: string; type: string | undefined; skipped: number }]>) {
  it(`publishViewerDraft over an IFC5 stack: ${name} (#15380)`, async () => {
    const base: IfcxFile = {
      header: { id: 'base', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: '2026-01-01T00:00:00Z' },
      imports: [], schemas: {},
      data: [{ path: guid, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::PredefinedType': 'STANDARD' } }],
    };
    const view = new MutablePropertyView(null, 'm');
    edit(view);
    const { file, skippedCount } = publishViewerDraft({
      store: await BrowserLayerStore.open(), stackFiles: [base], mutations: recordsInEffect(view.getMutations()),
      pathOf: id => (id === 20 ? guid : undefined), intent: 'Edit the wall', authorPrincipal: 'alice', refName: 'local',
    });
    const node = composeIfcx({ ...base, data: [...base.data, ...file.data] }).get(guid);
    assert.equal(Reflect.get(Object(node?.attributes.get('bsi::ifc::class')), 'code'), expected.cls);
    assert.equal(node?.attributes.get('bsi::ifc::prop::PredefinedType'), expected.type);
    assert.equal(node?.attributes.has('bsi::ifc::prop::ObjectType'), false);
    assert.equal(skippedCount, expected.skipped);
  });
}

it('undo and redo move a slot edit with the class change, and leave a height edit alone (#15380)', async t => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial));
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'm');
  view.setAttributeSource(store);
  const edits = () => ({
    type: view.getEntityTypeMutation(20)?.newType,
    named: view.getAttributeMutationsForEntity(20).map(({ value }) => value),
    slots: [...view.getPositionalMutationsForEntity(20) ?? []],
  });
  const states = [edits()];
  for (const edit of [
    () => view.setPositionalAttribute(20, 8, '.ROOF.'),
    () => view.setEntityType(20, 'IfcWindow'),
    () => view.setPositionalAttribute(20, 8, 2.5), // OverallHeight
    () => view.setEntityType(20, 'IfcWindow'),
  ]) {
    edit();
    states.push(edits());
  }
  assert.deepEqual(states.at(-1), { type: 'IfcWindow', named: ['ROOF'], slots: [[8, 2.5]] });
  useViewerStore.setState({
    mutationViews: new Map([['m', view]]), undoStacks: new Map([['m', view.getMutations()]]),
    redoStacks: new Map(), mutationBatchTags: new Map(), dirtyModels: new Set(), changeSets: new Map(),
    activeChangeSetId: null, collabRoomId: null, editEnabled: true,
  });
  const verify = (at: number) => {
    assert.deepEqual(edits(), states[at], `session ${at}`);
    assert.equal(recordsInEffect(view.getMutations()).length, at, `journal ${at}`);
  };
  for (let at = states.length - 2; at >= 0; at--) { useViewerStore.getState().undo('m'); verify(at); }
  for (let at = 1; at < states.length; at++) { useViewerStore.getState().redo('m'); verify(at); }
});
