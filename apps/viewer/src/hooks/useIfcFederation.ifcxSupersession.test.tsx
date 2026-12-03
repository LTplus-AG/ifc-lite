/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * L7: a federated IFCX composition replaces the scene like a primary load, so
 * it takes part in the same load contract: it publishes a Cancel and an
 * activity row, a newer primary load supersedes it (its layers never land in
 * that load's scene), and Cancel returns to an empty, idle viewer.
 *
 * The composition is real (`parseFederatedIfcx` on a minimal IFCX) and, since
 * #12217, runs inside the real `loadFile` as a primary load. The interleaving is fixed by starting the competing load, or pressing Cancel,
 * from a store subscription the moment the composition reports its parse
 * phase, i.e. while the parse is awaited.
 */

import '@/test/setup-dom.js';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useViewerStore } from '@/store';
import { useActivityJournal } from '@/lib/activity/activity-journal';
import { fixtureModel } from '@/test/store-fixture.js';
import { waitFor } from '@/test/render.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';
import { failPreflightRead, onPreflightRead } from '@/test/preflight-read.js';

/** Parses as IFCX with no entities; composition succeeds and lands one layer. */
function ifcxFile(name: string): File {
  const json = {
    header: { id: 'h', ifcxVersion: 'ifcx-alpha', dataVersion: '1', author: 't', timestamp: '' },
    imports: [],
    schemas: {},
    data: [],
  };
  return new File([new TextEncoder().encode(JSON.stringify(json))], name, { type: 'application/json' });
}

let hookApi: ReturnType<typeof useIfcFederation> | null = null;
let loaderApi: ReturnType<typeof useIfcLoader> | null = null;
function Probe(): null {
  loaderApi = useIfcLoader();
  hookApi = useIfcFederation(loaderApi.loadFile);
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

beforeEach(async () => {
  const state = useViewerStore.getState();
  state.setActiveLoadCanceller(null);
  state.resetViewerState();
  state.clearAllModels();
  state.clearLayerStack();
  useActivityJournal.setState({ jobs: [] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
  assert.ok(hookApi);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
});

const BEFORE_PARSE = (phase: string) => phase === 'Parsing IFCX (client-side)';
const IN_PARSE = (phase: string) => phase.startsWith('IFCX ');

/** Runs `during` once, as soon as the composition reports a phase `at` matches. */
function whileParsing(during: () => void, at: (phase: string) => boolean = BEFORE_PARSE): void {
  let ran = false;
  const stop = useViewerStore.subscribe((state) => {
    if (ran || !state.progress || !at(state.progress.phase)) return;
    ran = true;
    during();
  });
  cleanups.push(stop);
}

function compositionRow() {
  return useActivityJournal.getState().jobs.find((job) => job.subject === 'base.ifcx');
}

it('a composition publishes a Cancel and an activity row, and settles both when it lands', async () => {
  let cancelWhileParsing: (() => void) | null = null;
  let rowWhileParsing: string | undefined;
  whileParsing(() => {
    cancelWhileParsing = useViewerStore.getState().activeLoadCanceller;
    rowWhileParsing = compositionRow()?.outcome;
  });

  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));

  assert.ok(cancelWhileParsing, 'the loading card offers Cancel during the composition');
  assert.equal(rowWhileParsing, 'running');
  const after = useViewerStore.getState();
  assert.equal(after.models.size, 1, 'the composed layer landed');
  assert.equal(after.loading, false);
  assert.equal(after.activeLoadCanceller, null);
  assert.equal(compositionRow()?.outcome, 'completed');
});

for (const [when, at] of [['before', BEFORE_PARSE], ['during', IN_PARSE]] as const) it(`a primary load started ${when} the parse keeps its scene: no layers land in it (L7)`, async () => {
  let newer: Promise<void> | undefined;
  whileParsing(() => { newer = loaderApi!.loadFile(ifcxFile('tower.ifcx')); }, at);

  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  await act(async () => newer);

  const after = useViewerStore.getState();
  assert.ok(newer, 'the newer primary load started while the composition ran');
  assert.deepEqual([...after.models.values()].map((m) => m.name), ['tower.ifcx'], 'only the newer load\'s model is in the scene');
  assert.deepEqual([...after.layerStack], [], 'the superseded composition publishes no layer stack');
  assert.equal(after.loading, false, 'the newer load settled the load UI');
  // The row may read cancelled or completed: a real primary supersedes at its
  // commit, after its own preflight, and a tiny composition can land first.
  // Either way the newer load's reset leaves none of it in the scene.
});

it('Cancel during the composition returns to an empty, idle viewer (L7)', async () => {
  whileParsing(() => useViewerStore.getState().activeLoadCanceller?.());

  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));

  const after = useViewerStore.getState();
  assert.deepEqual([...after.models.keys()], []);
  assert.deepEqual([...after.layerStack], []);
  assert.equal(after.loading, false);
  assert.equal(after.error, null, 'a user cancel is not an error');
  assert.equal(after.activeLoadCanceller, null);
  assert.equal(compositionRow()?.outcome, 'cancelled');
});

it('a composition cancelled before its parse fails reports no error over the viewer (L7)', async () => {
  whileParsing(() => useViewerStore.getState().activeLoadCanceller?.());
  // Detected as IFCX by its leading `{`, but not JSON: the parse rejects.
  const bad = new File(['{ not json'], 'base.ifcx', { type: 'application/json' });

  await act(async () => hookApi!.loadFederatedIfcx([bad]));

  assert.equal(useViewerStore.getState().error, null, 'a cancelled composition owns no error');
  assert.equal(useViewerStore.getState().lastLoadRetry, null);
  assert.equal(compositionRow()?.outcome, 'cancelled');
});

it('a composition that fails on its own reports the error and ends its load UI', async () => {
  const bad = new File(['{ not json'], 'base.ifcx', { type: 'application/json' });

  await act(async () => hookApi!.loadFederatedIfcx([bad]));

  const after = useViewerStore.getState();
  assert.match(after.error ?? '', /not in the expected format/, "loadFile's classified message for an unreadable file");
  assert.ok(after.lastLoadRetry, 'with a Retry');
  assert.equal(after.loading, false, 'no spinner is left behind');
  assert.equal(after.activeLoadCanceller, null, 'and no Cancel');
  assert.equal(after.loadingFileName, null);
  assert.equal(compositionRow()?.outcome, 'failed');
});

/** Holds the read of the file named `name` until `allowRead` resolves. */
async function holdFileRead(t: TestContext, name: string) {
  const { deferred } = await import('@/test/race');
  const entered = deferred(), allowRead = deferred();
  const arrayBuffer = File.prototype.arrayBuffer;
  t.mock.method(File.prototype, 'arrayBuffer', async function (this: File) {
    if (this.name === name) {
      entered.resolve();
      await allowRead.promise;
    }
    return arrayBuffer.call(this);
  });
  return { entered, allowRead };
}

/** An operation context whose commits run inline on the real viewer host. */
async function operationContext() {
  const { viewerHost } = await import('@/test/agent-tools-fixture');
  const { operationArtifacts } = await import('@/lib/agent-tools/operations/artifacts');
  const host = viewerHost();
  const commit = <T,>(write: () => T) => write();
  return { host, commit, commitAsync: commit, ownGeometry: <T,>(work: () => T) => work(), retain() {}, artifacts: operationArtifacts(host, commit) };
}

it('#10591 refuses a stack replacement when IFC edits change during its file read', async (t) => {
  const { coordinationFinalControlOperations } = await import('@/lib/agent-tools/operations/coordination-final-controls');
  const { attachCoordinationComposition } = await import('@/services/coordination-loader');
  cleanups.push(attachCoordinationComposition(hookApi!));

  const model = fixtureModel('keep');
  useViewerStore.getState().addModel(model);
  const { mutationVersion } = useViewerStore.getState();
  const source = await ifcxFile('base.ifcx').text();
  const { entered, allowRead } = await holdFileRead(t, 'held.ifcx');

  const operation = coordinationFinalControlOperations.find(op => op.id === 'layers.loadStack')!;
  const pending = operation.execute({
    files: [{ name: 'held.ifcx', content: source }],
    expected_model_ids: [model.id],
    expected_mutation_version: mutationVersion,
  }, await operationContext());

  await entered.promise;
  useViewerStore.setState({ mutationVersion: mutationVersion + 1 });
  const refused = assert.rejects(pending, /federation or IFC edits changed/);
  await act(async () => { allowRead.resolve(); await refused; });
  assert.equal(useViewerStore.getState().models.get(model.id), model);
  assert.equal(useViewerStore.getState().mutationVersion, mutationVersion + 1);
});

it('#12335 a failed reload of the open local ref is not reported as loaded', async (t) => {
  const { coordinationLayerWorkflowOperations } = await import('@/lib/agent-tools/operations/coordination-layer-workflows');
  const { attachCoordinationComposition } = await import('@/services/coordination-loader');
  const { getBrowserLayerStore } = await import('@/lib/layers/browser-store');
  const { computeLayerId } = await import('@ifc-lite/ifcx');
  cleanups.push(attachCoordinationComposition(hookApi!));
  const layer = JSON.parse(await ifcxFile('base.ifcx').text());
  layer.header.id = computeLayerId(layer);
  const store = await getBrowserLayerStore();
  store.storeLayer(layer);
  const refName = `reload-ref-${crypto.randomUUID()}`;
  store.setRef(refName, { layers: [layer.header.id] });
  const operation = coordinationLayerWorkflowOperations.find(op => op.id === 'layers.loadLocalRef')!;
  const input = { ref_name: refName, expected_ref_json: JSON.stringify(store.getRef(refName)) };
  await act(async () => { await operation.execute(input, await operationContext()); });
  assert.deepEqual(useViewerStore.getState().layerStack.map(entry => entry.file.header.id), [layer.header.id], 'precondition: the ref is open');

  // The reload's preflight read fails before the scene is replaced, so the ref's layers stay open.
  failPreflightRead(t);
  await act(async () => assert.rejects(operation.execute(input, await operationContext()), /did not load every requested layer/));
  assert.ok(useViewerStore.getState().error, 'the card says why');
});

it('#12335 review: a local ref with no layers is refused as input, without a load or its error card', async () => {
  const { coordinationLayerWorkflowOperations } = await import('@/lib/agent-tools/operations/coordination-layer-workflows');
  const { attachCoordinationComposition } = await import('@/services/coordination-loader');
  const { getBrowserLayerStore } = await import('@/lib/layers/browser-store');
  cleanups.push(attachCoordinationComposition(hookApi!));
  const store = await getBrowserLayerStore();
  const refName = `empty-ref-${crypto.randomUUID()}`;
  store.setRef(refName, { layers: [] });
  const operation = coordinationLayerWorkflowOperations.find(op => op.id === 'layers.loadLocalRef')!;
  await act(async () => assert.rejects(operation.execute({ ref_name: refName, expected_ref_json: JSON.stringify(store.getRef(refName)) }, await operationContext()), /has no layers/));
  assert.equal(useViewerStore.getState().error, null);
});

it('follow-up to #11254: refuses a local ref load when IFC edits appear during its file read', async (t) => {
  const { coordinationLayerWorkflowOperations } = await import('@/lib/agent-tools/operations/coordination-layer-workflows');
  const { attachCoordinationComposition } = await import('@/services/coordination-loader');
  const { getBrowserLayerStore } = await import('@/lib/layers/browser-store');
  const { computeLayerId } = await import('@ifc-lite/ifcx');
  cleanups.push(attachCoordinationComposition(hookApi!));

  const model = fixtureModel('keep');
  useViewerStore.getState().addModel(model);
  const layer = JSON.parse(await ifcxFile('base.ifcx').text());
  layer.header.id = computeLayerId(layer);
  const store = await getBrowserLayerStore();
  store.storeLayer(layer);
  const refName = `held-ref-${crypto.randomUUID()}`;
  store.setRef(refName, { layers: [layer.header.id] });
  const { entered, allowRead } = await holdFileRead(t, 'layer-0.ifcx');

  const operation = coordinationLayerWorkflowOperations.find(op => op.id === 'layers.loadLocalRef')!;
  const pending = operation.execute({ ref_name: refName, expected_ref_json: JSON.stringify(store.getRef(refName)) },
    await operationContext());

  await entered.promise;
  const edit = { mapConversion: { eastings: 1, northings: 2, orthogonalHeight: 0 }, projectedCRS: { name: 'EPSG:2056' } };
  useViewerStore.setState({ georefMutations: new Map([[model.id, edit]]) });
  // clearAllModels keeps georef edits on purpose, so beforeEach would not drop this one.
  cleanups.push(() => useViewerStore.setState({ georefMutations: new Map() }));
  const refused = assert.rejects(pending, /export or discard the unexported edits/);
  await act(async () => { allowRead.resolve(); await refused; });
  assert.equal(useViewerStore.getState().models.get(model.id), model);
  assert.equal(useViewerStore.getState().georefMutations.get(model.id), edit);
});

it('#10591 a federated IFCX load keeps its layer stack and path map, with path IDs in the renderer ID range', async () => {
  const previous = fixtureModel('offset-model', { idOffset: 1_000_000 });
  useViewerStore.getState().addModel(previous);
  assert.equal(useViewerStore.getState().models.get(previous.id)?.idOffset, 1_000_000);

  const file = new File([readFileSync(new URL('../../public/samples/hello-wall.ifcx', import.meta.url))],
    'hello-wall.ifcx', { type: 'application/json' });
  await act(async () => hookApi!.loadFederatedIfcx([file]));
  const state = useViewerStore.getState();
  assert.equal(state.models.has(previous.id), false);
  assert.equal(state.layerStack.length, 1, 'the Layers panel keeps the published stack');
  assert.ok(state.ifcDataStore, 'the composed data store stays published');
  const model = [...state.models.values()].find(candidate => candidate.geometryResult?.meshes.length);
  assert.ok(model, 'the actual composed sample contains meshes');
  assert.equal(model.idOffset, 0);
  const mesh = model.geometryResult!.meshes[0];
  const pathEntry = [...(state.layerStackPathToId ?? [])].find(([, id]) => id === mesh.expressId);
  assert.ok(pathEntry, 'the composed map can look up the rendered mesh');
  // As LayerDiffView's selectPath does: select through the path map.
  state.setSelectedEntityIds([pathEntry[1]]);
  const selected = useViewerStore.getState().selectedEntityId;
  assert.equal(selected, mesh.expressId);
  assert.equal(state.resolveGlobalIdFromModels(selected)?.modelId, model.id);
});

it('#12217 a composition during a running workflow is refused with an error card and a rejection, never read as a load', async () => {
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  const composed = [...useViewerStore.getState().models.keys()];
  assert.equal(composed.length, 1, 'precondition: a composed base to overlay');
  const { startWorkflowRun } = await import('@/lib/flow/run-session');
  const run = startWorkflowRun();
  cleanups.push(() => run.release());

  // A stack load offers Retry; an overlay add does not, since its awaiting callers own what follows it.
  for (const [attempt, offersRetry] of [
    [() => hookApi!.loadFederatedIfcx([ifcxFile('other.ifcx')]), true],
    [() => hookApi!.addIfcxOverlays([ifcxFile('overlay.ifcx')]), false],
  ] as const) {
    act(() => useViewerStore.getState().setError(null));
    await act(async () => assert.rejects(attempt(), /workflow is running/, 'an awaiting caller (a draft publish) must not read the refusal as a load'));
    const after = useViewerStore.getState();
    assert.match(after.error ?? '', /workflow is running/);
    assert.equal(after.lastLoadRetry !== null, offersRetry);
    assert.deepEqual([...after.models.keys()], composed, 'the scene is not replaced');
  }
});

it('#12217 the admission guard runs again where loadFile commits, and its refusal rejects the composition', async () => {
  useViewerStore.getState().addModel(fixtureModel('keep'));
  let calls = 0;
  const guard = () => { if (++calls > 1) throw new Error('federation changed before the reset'); };

  await act(async () => assert.rejects(hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')], guard), /federation changed before the reset/));

  assert.equal(calls, 2, 'once before handing off, once at loadFile\'s commit');
  assert.deepEqual([...useViewerStore.getState().models.keys()], ['keep'], 'the refused composition replaced nothing');
  assert.deepEqual([...useViewerStore.getState().layerStack], []);

  // A guard refusal stays refused (the guard latches, or compares a fixed scene), so its card offers
  // no Retry: one could neither bypass the guard nor pass it.
  assert.match(useViewerStore.getState().error ?? '', /federation changed before the reset/);
  assert.equal(useViewerStore.getState().lastLoadRetry, null);
});

it('#12217 a composition whose overlay fails to parse leaves no dead model row', async () => {
  const badOverlay = new File(['{ not json'], 'overlay.ifcx', { type: 'application/json' });
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx'), badOverlay]));

  const after = useViewerStore.getState();
  assert.ok(after.error, 'the failure is reported');
  assert.deepEqual([...after.models.keys()], [], 'the failed placeholder is discarded, as for a single file');
  assert.deepEqual([...after.layerStack], []);
});

it('#12217 Retry of a failed guarded composition re-composes without the caller\'s one-shot guard', async () => {
  let guardCalls = 0;
  const guard = () => { guardCalls += 1; };
  const badOverlay = new File(['{ not json'], 'overlay.ifcx', { type: 'application/json' });
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx'), badOverlay], guard));
  assert.equal(guardCalls, 2);
  const retry = useViewerStore.getState().lastLoadRetry;
  assert.ok(retry, 'the failure offers Retry');

  act(() => useViewerStore.getState().setError(null));
  await act(async () => { retry(); });
  await waitFor(() => useViewerStore.getState().error !== null, 'Retry re-composed and failed again');

  assert.equal(guardCalls, 2, 'the agent guard, written for the replaced scene, does not run on Retry');
  assert.match(useViewerStore.getState().error ?? '', /Federated IFCX loading failed/, 'Retry re-composed the same stack');
});

it('#12217 Retry of a failed overlay add re-composes the same stack, not whatever is loaded then', async () => {
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  const badOverlay = new File(['{ not json'], 'overlay.ifcx', { type: 'application/json' });
  await act(async () => hookApi!.addIfcxOverlays([badOverlay]));
  const failure = useViewerStore.getState().error ?? '';
  assert.match(failure, /Federated IFCX loading failed/);
  const retry = useViewerStore.getState().lastLoadRetry;
  assert.ok(retry);

  act(() => useViewerStore.getState().setError(null));
  await act(async () => { retry(); });
  await waitFor(() => useViewerStore.getState().error !== null, 'the Retry ran');
  assert.match(useViewerStore.getState().error ?? '', /Federated IFCX loading failed/, 'the same recomposition failed again, not "no IFCX model loaded"');
  assert.ok(useViewerStore.getState().lastLoadRetry);
});

it('#12217 a guarded composition refused by a running workflow offers no Retry that would replay a stale guard', async () => {
  const { startWorkflowRun } = await import('@/lib/flow/run-session');
  const run = startWorkflowRun();
  cleanups.push(() => run.release());
  await act(async () => assert.rejects(hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')], () => {}), /workflow is running/));
  assert.match(useViewerStore.getState().error ?? '', /workflow is running/);
  assert.equal(useViewerStore.getState().lastLoadRetry, null, 'the guarded caller decides again');
});

it('#12217 review: a guard refusal before loadFile clears an earlier failure\'s unguarded Retry', async () => {
  await act(async () => hookApi!.loadFederatedIfcx([new File(['{ not json'], 'bad.ifcx', { type: 'application/json' })]));
  assert.ok(useViewerStore.getState().lastLoadRetry, 'precondition: the failed composition offers Retry');

  await act(async () => assert.rejects(hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')], () => { throw new Error('edits changed'); }), /edits changed/));
  assert.equal(useViewerStore.getState().lastLoadRetry, null, 'that Retry would replace the scene the guard just refused to replace');
});

for (const entry of ['loadFederatedIfcx', 'addIfcxOverlays'] as const) it(`#12217 review: ${entry} re-checks the workflow where loadFile commits, after its reads`, async (t) => {
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  const before = [...useViewerStore.getState().models.keys()];
  const { startWorkflowRun } = await import('@/lib/flow/run-session');
  // The hook's own checks run after its reads; loadFile then awaits its preflight head read (a Blob
  // slice) before it resets the scene. A workflow that starts during that read must still stop the reset.
  let started = false;
  onPreflightRead(t, () => { started = true; const run = startWorkflowRun(); cleanups.push(() => run.release()); });

  const call = entry === 'loadFederatedIfcx'
    ? () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')])
    : () => hookApi!.addIfcxOverlays([ifcxFile('overlay.ifcx')]);
  await act(async () => assert.rejects(call(), /workflow is running/));
  assert.ok(started, 'the workflow started during loadFile\'s preflight read');
  assert.deepEqual([...useViewerStore.getState().models.keys()], before, 'the scene was not replaced while the workflow runs');
  assert.equal(useViewerStore.getState().lastLoadRetry, null);
});

it('#12217 review: Retry of a guarded stack that failed before loadFile committed keeps the guard', async (t) => {
  useViewerStore.getState().addModel(fixtureModel('keep'));
  let guardCalls = 0;
  const guard = () => { guardCalls += 1; };
  // loadFile's preflight head read (a Blob slice) fails: the scene is untouched, so the guard still applies.
  let failed = false;
  onPreflightRead(t, () => { failed = true; throw new DOMException('gone', 'NotReadableError'); });
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')], guard));
  assert.ok(failed && useViewerStore.getState().error, 'precondition: the preflight read failed with a card');
  assert.deepEqual([...useViewerStore.getState().models.keys()], ['keep']);
  const before = guardCalls;
  const retry = useViewerStore.getState().lastLoadRetry;
  assert.ok(retry);

  act(() => useViewerStore.getState().setError(null));
  await act(async () => { retry(); });
  await waitFor(() => guardCalls > before, 'the Retry ran the caller\'s guard');
});

it('#12217 review: a workflow refusal at commit during an overlay add\'s Retry offers no further Retry', async (t) => {
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  const badOverlay = new File(['{ not json'], 'overlay.ifcx', { type: 'application/json' });
  await act(async () => hookApi!.addIfcxOverlays([badOverlay]));
  const retry = useViewerStore.getState().lastLoadRetry;
  assert.ok(retry, 'precondition: the failed recomposition offers Retry');
  // The workflow starts during the Retry's preflight read, after loadFile's entry check passed.
  const { startWorkflowRun } = await import('@/lib/flow/run-session');
  let started = false;
  onPreflightRead(t, () => { started = true; const run = startWorkflowRun(); cleanups.push(() => run.release()); });

  act(() => useViewerStore.getState().setError(null));
  await act(async () => { retry(); });
  await waitFor(() => /workflow is running/.test(useViewerStore.getState().error ?? ''), 'the Retry was refused at commit');
  assert.ok(started);
  await waitFor(() => useViewerStore.getState().lastLoadRetry === null, 'a refusal at commit offers no Retry');
});
