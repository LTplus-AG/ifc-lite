/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The time between a stored scene's first frame and the data behind it (#12980). The scene can lose its
 * renderer there, the viewer can be cleared, or another file can be opened. None of that may end in a
 * finished model that nothing draws, or in ids for a model that is gone.
 *
 * The real loader, reopen, engine and parser. The disk and the GPU are stand-ins.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import { IfcParser } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer/core';
const harness = await import('@/test/blank-ifc-loader-harness.js');
const { resolveEntityRef, useViewerStore } = await import('@/store');
const { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } = await import('@/components/viewer/snapshot-type-index');
const { storedOccurrenceOwners } = await import('@/store/instancedShardQueue');
const { createBimContext } = await import('@ifc-lite/sdk');
const { LocalBackend } = await import('@/sdk/local-backend.js');
const { NativeFlowRunner } = await import('@/lib/flow/native-runner.js');
const { createClashDetection } = await import('@/lib/clash/clash-native-detection');
const { hasActiveDirectSnapshotOwner } = await import('@/components/viewer/sceneSnapshotOwnership');
const { buildShardBytes } = await import('@/test/instanced-shard-fixture.js');
const { waitFor } = await import('@/test/render.js');
const { disk, SnapshotWorker, storedSceneRenderer, storeOnDisk } = await import('@/test/stored-snapshot.js');
const { isGeometryLoadStreaming } = await import('@/lib/pick-gating');
const { FieldLoadTrace } = await import('@/lib/perf/fieldLoadTrace.js');
const { registerOpfsFastReopen } = await import('./opfsReopenBridge.js');
const { tryOpfsFastReopen } = await import('./opfsReopen.js');
const { setGlobalRendererRef } = await import('./useBCF.js');
const { getToasts, dismiss, subscribeToasts } = await import('@/components/ui/toast-store.js');

const options = { skip: harness.skip, timeout: 60_000 };
const state = () => useViewerStore.getState();
const STORED_ONLY = 90_000; // an id only the stored copy draws

/** `padding` past 2 MB: the engine then streams the file and reports its frame, which an add waits for, before the model is registered. */
function ifc(name: string, walls: number, padding = 4096): { file: File; walls: number[] } {
  const creator = new IfcCreator({ Name: name });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  for (let i = 0; i < walls; i++) creator.addIfcWall(level, { Start: [0, i * 5, 0], End: [3 + i, i * 5, 0], Thickness: 0.2, Height: 3 });
  const { content } = creator.toIfc();
  return { file: new File([content + '\n'.repeat(padding)], `${name}.ifc`), walls: [...content.matchAll(/#(\d+)\s*=\s*IFCWALL\(/g)].map((match) => Number(match[1])) };
}

function replace(t: TestContext, target: object, key: PropertyKey, descriptor: PropertyDescriptor): void {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  t.after(() => { if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); });
}

let events: string[], ranges: string[];

beforeEach(() => {
  if (harness.skip) return;
  for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  events = [];
  setGlobalRendererRef({ current: storedSceneRenderer(events).renderer });
  ranges = [];
  const register = federationRegistry.registerModel;
  mock.method(federationRegistry, 'registerModel', (modelId: string, max: number) => { ranges.push(modelId); return register.call(federationRegistry, modelId, max); });
});

afterEach(async () => {
  if (harness.skip) return;
  await act(async () => { state().activeLoadCanceller?.(); });
  setGlobalRendererRef(null);
  registerOpfsFastReopen(null);
});

type Moment = 'before the data is read' | 'while the model is finished';

/**
 * Opens the stored copy of `file` and runs `meanwhile` after its first frame: while the data is still being
 * read, or while the finalizer that got the model waits. `given` runs as the reopen
 * answers, before the loader goes on. Resolves with that outcome.
 */
async function reopen(t: TestContext, file: File, moment: Moment, meanwhile: () => void | Promise<void>, given = () => {}): Promise<string> {
  await storeOnDisk(file, { worldView: false, shards: [buildShardBytes(STORED_ONLY)], maxExpressId: STORED_ONLY });
  let release!: () => void;
  disk.metadata = new Promise<void>((done) => { release = done; });
  replace(t, navigator, 'gpu', { value: {} });
  replace(t, navigator, 'storage', { value: { getDirectory() {} } });
  replace(t, navigator, 'locks', { value: { request: async (_name: string, first: unknown, second?: () => Promise<void>) => ((second ?? first) as () => Promise<void>)() } });
  replace(t, globalThis, 'Worker', { value: SnapshotWorker, writable: true });
  t.after(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));
  let outcome: Awaited<ReturnType<typeof tryOpfsFastReopen>> | 'none' = 'none';
  registerOpfsFastReopen(async (params) => {
    const { trace } = params, { span } = trace;
    const inside = (fn: () => unknown) => async () => { await meanwhile(); return fn(); }; // the finalizer's own wait
    if (moment === 'while the model is finished') trace.span = ((name: string, fn: () => unknown, attrs?: never) =>
      span.call(trace, name, name === 'finalize.identityWait' ? inside(fn) : fn, attrs)) as typeof span;
    outcome = await tryOpfsFastReopen(params);
    Reflect.deleteProperty(globalThis, 'Worker'); // the engine must not find the disk's
    given();
    return outcome;
  });
  await act(async () => {
    const loading = harness.hook!.loadFile(file, { kind: 'primary', modelId: 'first' });
    await waitFor(() => events.includes('drawn'), 'the stored scene is drawn');
    if (moment === 'before the data is read') await meanwhile();
    release();
    await loading;
  });
  return outcome;
}

function assertReadFromFile(modelId: string, walls: number[]): void {
  const model = state().models.get(modelId);
  assert.notEqual(model?.loadState, 'error');
  assert.equal(model?.loadPath, 'wasm', 'the engine read the file');
  assertClicksLeadTo(modelId, walls);
}

function assertClicksLeadTo(modelId: string, walls: number[]): void {
  const picked = (state().models.get(modelId)?.geometryResult?.meshes ?? []).map((mesh) => resolveEntityRef(mesh.expressId));
  assert.deepEqual([...new Set(picked.map((ref) => ref.modelId))], [modelId]);
  assert.deepEqual([...new Set(picked.map((ref) => ref.expressId))].sort((a, b) => a - b), walls, 'everything is drawn again and can be clicked');
}

for (const moment of ['before the data is read', 'while the model is finished'] as const) {
  for (const next of ['a new one', 'none yet'] as const) it(`a stored scene that loses its renderer ${moment} is read from the file (${next})`, options, async (t) => {
    const first = ifc('first', 3);
    const second = storedSceneRenderer([]), given: number[][] = [];
    const outcome = await reopen(t, first.file, moment, () => {
      given.push([...storedOccurrenceOwners('first')]);
      setGlobalRendererRef(null);
      if (next === 'a new one') setGlobalRendererRef({ current: second.renderer });
    });
    assert.equal(outcome, 'miss');
    assertReadFromFile('first', first.walls);
    assert.deepEqual(ranges, ['first'], 'ids are taken once, by the model that is drawn');
    assert.deepEqual([given[0], [...storedOccurrenceOwners('first')]], [[STORED_ONLY], []], 'nothing waits for shapes only the withdrawn scene had');
    assert.deepEqual(disk.purged, [], 'the stored copy is good and stays');
    assert.equal(state().loading, false);
  });

  for (const how of ['reset and cleared', 'only cleared'] as const) it(`a viewer that is ${how} ${moment} stays empty`, options, async (t) => {
    const first = ifc('first', 3), later = ifc('later', 2);
    const outcome = await reopen(t, first.file, moment, () => { if (how === 'reset and cleared') state().resetViewerState(); state().clearAllModels(); });
    assert.equal(outcome, 'stale');
    assert.deepEqual([[...state().models.keys()], ranges, federationRegistry.getModelIds()], [[], [], []], 'no row and no ids for a model that is gone');
    assert.deepEqual([state().geometryResult, state().ifcDataStore, state().loading, state().error], [null, null, false, null]);
    assert.deepEqual([events.at(-1), hasActiveDirectSnapshotOwner(), snapshotTypeIndex()], ['cleared', false, null]);
    assert.deepEqual(disk.purged, [], 'the stored copy is good and stays');
    await act(async () => { await harness.hook!.loadFile(later.file, { kind: 'federated', modelId: 'later' }); });
    assert.equal(state().models.get('later')?.idOffset, 0, 'the next model is the first one');
    assertReadFromFile('later', later.walls);
  });

  for (const readable of [true, false]) it(`an add that is ready first waits for the ids of a scene lost ${moment}, whose file ${readable ? 'is then read' : 'cannot be read either'}`, options, async (t) => {
    const first = ifc('first', 3, 2 * 1024 * 1024), added = ifc('added', 2);
    let adding: Promise<void> | undefined, addReady = false, readAgain = 0;
    const { span } = FieldLoadTrace.prototype;
    mock.method(FieldLoadTrace.prototype, 'span', function (this: InstanceType<typeof FieldLoadTrace>, name: string, fn: () => unknown) {
      if (adding && name === 'load.finalize') addReady = true; // only the add gets there while the first file is held below
      return span.call(this, name, fn);
    });
    const parse = IfcParser.prototype.parseColumnar;
    mock.method(IfcParser.prototype, 'parseColumnar', async function (this: IfcParser, ...args: Parameters<typeof parse>) {
      const bytes = args[0] instanceof Uint8Array ? args[0] : new Uint8Array(args[0] as ArrayBuffer);
      if (adding && new TextDecoder().decode(bytes.slice()).includes("'first'")) {
        readAgain++;
        await waitFor(() => addReady, 'the added file is ready to take its ids');
        await new Promise((done) => setTimeout(done, 100)); // for the few steps from there to its ids, if nothing holds it back
        assert.deepEqual(ranges, [], 'the add waits for the ids of the model drawn first');
        if (!readable) throw new Error('the data model could not be read');
        return parse.apply(this, args);
      }
      return parse.apply(this, args);
    });
    const outcome = await reopen(t, first.file, moment, () => {
      setGlobalRendererRef({ current: storedSceneRenderer([]).renderer });
    }, () => { adding = harness.secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
    await act(async () => { await adding; });
    assert.deepEqual([outcome, readAgain, ranges], ['miss', 1, ['first', 'added']]);
    assert.equal(state().models.get('first')?.loadState, readable ? 'complete' : 'error');
    assertClicksLeadTo('first', first.walls);
    assertClicksLeadTo('added', added.walls);
  });

  it(`another file that is opened ${moment} is the only one left`, options, async (t) => {
    const first = ifc('first', 3), other = ifc('other', 2);
    let opening: Promise<void> | undefined;
    const outcome = await reopen(t, first.file, moment, async () => {
      Reflect.deleteProperty(globalThis, 'Worker');
      opening = harness.hook!.loadFile(other.file, { kind: 'primary', modelId: 'other' });
      await waitFor(() => !state().models.has('first'), 'the other file has taken over');
    });
    await act(async () => { await opening; });
    assert.equal(outcome, 'stale');
    assert.deepEqual([[...state().models.keys()], ranges], [['other'], ['other']]);
    assertReadFromFile('other', other.walls);
    assert.equal(hasActiveDirectSnapshotOwner(), false);
    assert.deepEqual(disk.purged, []);
  });
}

for (const withdrawn of [false, true]) it(`a file with projects in different units is warned about once, ${withdrawn ? 'also when its stored scene is withdrawn and the file is read' : 'when the stored model is published'} (#14566, #14752)`, options, async (t) => {
  const { file } = ifc('merged', 2);
  const second = `#80001=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#80002=IFCUNITASSIGNMENT((#80001));\n#80003=IFCPROJECT('${'3'.repeat(22)}',$,'Second',$,$,$,$,$,#80002);\n`;
  const text = (await file.text()).replace(/ENDSEC;(?=\s*END-ISO)/, `${second}ENDSEC;`);
  assert.match(text, /#80003/);
  const warnings = () => getToasts().filter(({ message }) => /projects in different length units/.test(message));
  t.after(() => { for (const { id } of getToasts()) dismiss(id); });
  const hadData: boolean[] = []; // at each change of the notices that shows the warning: equal ones are merged, so their number alone hides an early one
  t.after(subscribeToasts(() => { if (warnings().length) hadData.push(Boolean(state().models.get('first')?.ifcDataStore)); }));
  const outcome = await reopen(t, new File([text], 'merged.ifc'), 'while the model is finished', () => {
    if (withdrawn) setGlobalRendererRef({ current: storedSceneRenderer([]).renderer });
  });
  const model = state().models.get('first');
  assert.deepEqual([outcome, model?.loadPath, model?.loadState], withdrawn ? ['miss', 'wasm', 'complete'] : ['served', 'cache', 'complete']);
  assert.deepEqual(hadData, [true], 'once, with the published model');
  assert.equal(warnings().length, 1);
  assert.deepEqual(model?.mixedProjectUnits?.map(({ kind, units }) => [kind, units]), [['length', ['m', 'mm']]]);
});

it('a stored copy that turns out damaged is deleted, though its renderer is lost as well', options, async (t) => {
  const first = ifc('first', 3);
  const outcome = await reopen(t, first.file, 'before the data is read', () => {
    disk.files.set('meta.bin', disk.files.get('meta.bin')!.slice(0, 40));
    setGlobalRendererRef({ current: storedSceneRenderer([]).renderer });
  });
  assert.deepEqual([outcome, disk.purged.length], ['miss', 1]);
  assertReadFromFile('first', first.walls);
});

/** What the export commands and dialogs switch on: a data store or a geometry result, of the model or of the viewer. */
const exported = () => [state().ifcDataStore, state().geometryResult, state().models.get('first')?.ifcDataStore, state().models.get('first')?.geometryResult];

/** What a user does between the first frame and the data: `during` runs there, on the drawn scene. */
for (const ending of ['served', 'miss'] as const) it(`what a user does before the data is read is kept or refused, never lost (${ending})`, options, async (t) => {
  const first = ifc('first', 3), [hidden, isolated, edited] = first.walls;
  const outcome = await reopen(t, first.file, 'before the data is read', () => {
    assert.equal(isGeometryLoadStreaming(state()), true, 'a click is not answered yet');
    state().isolateEntities([hidden, isolated]);
    state().hideEntity(hidden);
    state().setSectionPlaneAxis('front');
    state().setSectionPlanePosition(37);
    assert.deepEqual(exported(), [null, null, null, null], 'every export stays switched off');
    state().setEditEnabled(true);
    assert.equal(state().editEnabled, false, 'edit mode does not start');
    assert.equal(state().setProperty('first', edited, 'Pset_Test', 'Name', 'early'), null, 'and an edit is refused, not dropped later');
    assert.deepEqual([state().dirtyModels.size, state().undoStacks.get('first')?.length ?? 0], [0, 0]);
    if (ending === 'miss') setGlobalRendererRef({ current: storedSceneRenderer([]).renderer });
  });
  assert.equal(outcome, ending);
  assert.deepEqual([[...state().hiddenEntities], [...state().isolatedEntities ?? []].sort((a, b) => a - b)], [[hidden], [hidden, isolated]]);
  assert.deepEqual([state().sectionPlane.axis, state().sectionPlane.position], ['front', 37]);
  assert.deepEqual([isGeometryLoadStreaming(state()), state().loading], [false, false]);
  assert.deepEqual(resolveEntityRef(isolated), { modelId: 'first', expressId: isolated }, 'a click leads to the model');
  assert.ok(exported().every(Boolean), 'and exports have what they need');
  state().setEditEnabled(true);
  assert.equal(state().editEnabled, true);
});

for (const kind of ['runAll', 'runDuplicates'] as const) it(`a clash check before the data is read waits for it, and does not answer "no clashes" (#14760, ${kind})`, options, async (t) => {
  const first = ifc('first', 3), early: unknown[] = [];
  const detection = createClashDetection({ runEpochRef: { current: 0 }, runAbortRef: { current: null }, discardSolidPresentation() {} });
  let running: Promise<void> | undefined;
  useViewerStore.setState({ clashResult: null, clashError: null, clashErrorKind: null });
  const outcome = await reopen(t, first.file, 'before the data is read', async () => {
    running = detection[kind]().then(() => { early.push('done'); });
    await new Promise((done) => setTimeout(done, 300)); // longer than a run waits for a frame
    early.push(state().clashResult, state().clashError);
  });
  assert.equal(outcome, 'served');
  await act(async () => { await running; });
  assert.deepEqual(early, [null, null, 'done']);
  // It has read the model by then: this scene is a stand-in without the instanced shapes the copy names.
  assert.deepEqual([state().clashResult, state().clashErrorKind, state().clashRunning], [null, 'unavailable', false]);
  assert.match(state().clashError ?? '', /Some shapes of “first\.ifc” could not be read/);
});

for (const ending of ['served', 'miss'] as const) it(`a connected tool hears of the model once its data is there, and a query before that is refused, not answered empty (#14752, ${ending})`, options, async (t) => {
  const first = ifc('first', 3), backend = new LocalBackend(useViewerStore), heard: unknown[] = [];
  const walls = () => backend.query.entities({ types: ['IfcWall'] }).map(({ ref }) => ref.expressId).sort((a, b) => a - b);
  t.after(backend.subscribe('model:loaded', (data) => {
    const { model } = data as { model: { id: string; entityCount: number } };
    heard.push([model.id, model.entityCount > 0, walls()]);
  }));
  const outcome = await reopen(t, first.file, 'before the data is read', () => {
    assert.deepEqual([heard, [...state().models.keys()]], [[], ['first']]);
    assert.throws(walls, /still being read/);
    if (ending === 'miss') setGlobalRendererRef({ current: storedSceneRenderer([]).renderer });
  });
  assert.equal(outcome, ending);
  assert.deepEqual(heard, [['first', true, first.walls]], 'once, and the tool can ask at that moment');
});

it('a connected tool cannot measure, isolate, hide or select before the data is read, and what needs no data works (#14752)', options, async (t) => {
  const first = ifc('first', 3), backend = new LocalBackend(useViewerStore), files: string[] = [];
  const storey = { modelId: 'first', expressId: Number(/#(\d+)\s*=\s*IFCBUILDINGSTOREY\(/.exec(await first.file.text())?.[1]) }, wall = { modelId: 'first', expressId: first.walls[0] };
  const load = (event: Event) => { files.push((event as CustomEvent<File>).detail.name); };
  window.addEventListener('ifc-lite:load-file', load);
  t.after(() => window.removeEventListener('ifc-lite:load-file', load));
  const outcome = await reopen(t, first.file, 'before the data is read', async () => {
    state().setSelectedEntityIds([wall.expressId]);
    await assert.rejects(async () => backend.model.bounds?.(wall), /still being read/, 'not null, as for an element without a shape');
    const early = { isolate: () => backend.visibility.isolate([storey]), hide: () => backend.visibility.hide([storey]), show: () => backend.visibility.show([storey]),
      'read the selection': () => backend.selection.get(), select: () => backend.selection.set([wall]) };
    for (const [name, call] of Object.entries(early)) assert.throws(call, /still being read/, name);
    assert.deepEqual([state().isolatedEntities, state().hiddenEntities.size, [...state().selectedEntityIds]], [null, 0, [wall.expressId]]);
    assert.deepEqual([backend.model.list().map(({ id }) => id), backend.model.activeId()], [['first'], state().activeModelId]);
    backend.model.loadIfc('ISO-10303-21;', 'next.ifc');
    state().hideEntities([wall.expressId]);
    backend.visibility.reset();
    assert.deepEqual([files, state().hiddenEntities.size], [['next.ifc'], 0]);
  });
  assert.equal(outcome, 'served');
  backend.visibility.isolate([storey]);
  for (const id of first.walls) assert.ok(state().isolatedEntities?.has(id), 'with its data, a storey stands for what it holds');
  backend.visibility.reset();
});

it('a tool that fails when it hears of the model harms neither the load, the stored copy nor the other listeners (#14752)', options, async (t) => {
  const first = ifc('first', 3), backend = new LocalBackend(useViewerStore), heard: string[] = [], failure = new Error('the tool failed');
  t.after(backend.subscribe('model:loaded', () => { heard.push('failing'); throw failure; }));
  t.after(backend.subscribe('model:loaded', () => { heard.push('other'); }));
  const outcome = await reopen(t, first.file, 'before the data is read', () => {});
  assert.deepEqual([outcome, disk.purged, heard], ['served', [], ['failing', 'other']]);
  assert.deepEqual([state().models.get('first')?.loadPath, state().models.get('first')?.loadState, state().loading], ['cache', 'complete', false]);
  const { calls } = (console.error as unknown as ReturnType<typeof mock.fn>).mock;
  assert.equal(calls.filter((call) => call.arguments.includes(failure)).length, 1, 'the error is reported once');
});

it('a flow that is cancelled before the data is read ends at once, and the model goes on loading (#14752)', options, async (t) => {
  const first = ifc('first', 3), before = state().flowDoc;
  t.after(() => useViewerStore.setState({ flowDoc: before }));
  useViewerStore.setState({ flowDoc: { flowVersion: 1, id: 'walls', name: 'Walls', capabilities: ['model.read'], inputs: [], outputs: [],
    nodes: [{ id: 'walls', type: 'model.byType', params: { type: 'IfcWall' } }], edges: [] } as never });
  const runner = new NativeFlowRunner(createBimContext({ backend: new LocalBackend(useViewerStore) }), async () => assert.fail('no other model'));
  const cancel = new AbortController();
  const outcome = await reopen(t, first.file, 'before the data is read', async () => {
    const running = runner.run(undefined, {}, cancel.signal);
    await new Promise((done) => setTimeout(done, 20));
    assert.equal(state().flowRunning, true);
    cancel.abort();
    const ended = await Promise.race([running, new Promise<null>((late) => { setTimeout(late, 1000, null); })]);
    assert.ok(ended, 'it does not wait for the data');
    assert.deepEqual([ended.state, ended.error, state().flowRunning], ['cancelled', 'Workflow cancelled or superseded', false]);
    assert.equal(state().models.get('first')?.ifcDataStore, null, 'the data is still being read');
  });
  assert.equal(outcome, 'served');
  assert.equal((await runner.run()).state, 'completed', 'the next one can start');
});

for (const ending of ['served', 'miss'] as const) it(`a flow started before the data is read ${ending === 'served' ? 'waits for it' : 'fails when the copy is withdrawn'}, and does not count nothing (#14752)`, options, async (t) => {
  const first = ifc('first', 3), before = state().flowDoc;
  t.after(() => useViewerStore.setState({ flowDoc: before }));
  useViewerStore.setState({ flowDoc: { flowVersion: 1, id: 'walls', name: 'Walls', capabilities: ['model.read'], inputs: [], outputs: [],
    nodes: [{ id: 'walls', type: 'model.byType', params: { type: 'IfcWall' } }], edges: [] } as never });
  const runner = new NativeFlowRunner(createBimContext({ backend: new LocalBackend(useViewerStore) }), async () => assert.fail('no other model'));
  let running: ReturnType<typeof runner.run> | undefined;
  const outcome = await reopen(t, first.file, 'before the data is read', async () => {
    running = runner.run();
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(state().flowRunning, true, 'it shows as running, so it can be cancelled');
    if (ending === 'miss') setGlobalRendererRef({ current: storedSceneRenderer([]).renderer });
  });
  assert.equal(outcome, ending);
  const early = await running;
  if (ending === 'miss') {
    assert.equal(early?.state, 'failed');
    assert.match(early?.error ?? '', /The model changed while the result was being prepared/);
  } else assert.equal(early?.state, 'completed', early?.error ?? '');
  const { result } = ending === 'served' ? early! : await runner.run();
  const found = JSON.stringify([...result?.outputs.get('walls')?.values() ?? []]);
  for (const wall of first.walls) assert.ok(found.includes(`"expressId":${wall}`), found);
});
