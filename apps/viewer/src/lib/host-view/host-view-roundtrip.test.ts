/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A saved view round-trips: what "Save view" hands the host, applied again
 * through `ViewerHandle.applyView`, puts the viewer back in the same state.
 * Two discipline models share a GlobalId, so the view must name elements by
 * model as well, or a hide meant for one model would land on the other.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { applyStartView, applyView, captureView, onStartView, onViewSaved, resetHostViewsForTests, saveViewToHost, hostViewSaveAvailable, setHostViewRuntimeLoaderForTests, type HostViewSavedEvent, type StartViewOutcome } from './host-view-bridge';
import { RIBBON_VIEW_SURFACE_COMMANDS } from '@/components/viewer/surface-commands-view-ribbon';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { resolveEnglish } from '@/i18n/registry';
import { applyHostViewAfterLoad, viewpointOf } from './host-view-apply';
import { HostViewError, parseHostSavedView, type HostSavedView } from './host-view';

const SHARED = '3vB2YO$MX4xv5uCqZZG05x';
const ARCH_ONLY = '0K7w7JN4X3Ae9wq8z_zF2v';
/** Local express ids per model; struct's ids are offset by 1000 in the federation. */
const GUIDS: Record<string, Record<string, number>> = {
  arch: { [SHARED]: 5, [ARCH_ONLY]: 6 },
  struct: { [SHARED]: 5 },
};

function model(id: string, idOffset: number): FederatedModel {
  const byGuid = GUIDS[id];
  const byId = new Map(Object.entries(byGuid).map(([guid, local]) => [local, guid]));
  return {
    id, name: `${id}.ifc`, visible: true, idOffset, maxExpressId: 100, loadState: 'complete',
    ifcDataStore: { entities: { getExpressIdByGlobalId: (guid: string) => byGuid[guid], getGlobalId: (local: number) => byId.get(local) ?? null } },
  } as unknown as FederatedModel;
}

let camera: Camera;

beforeEach(() => {
  resetHostViewsForTests();
  camera = new Camera();
  camera.setAspect(16 / 9);
  camera.setPosition(0, 4, 10);
  camera.setTarget(0, 0, 0);
  setGlobalRendererRef({ current: { getCamera: () => camera } as unknown as Renderer });
  useViewerStore.setState({
    models: new Map([['arch', model('arch', 0)], ['struct', model('struct', 1000)]]),
    geometryResult: null, ifcDataStore: null,
    hiddenEntities: new Set(), isolatedEntities: null, ghostExceptEntities: null,
    selectedEntityId: null, selectedEntityIds: new Set(),
    loading: false, geometryStreamingActive: false,
  });
});

afterEach(() => {
  setGlobalRendererRef(null);
  resetHostViewsForTests();
});

function near(actual: readonly number[], expected: readonly number[], label: string): void {
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-6, `${label}[${i}]: ${value} != ${expected[i]}`));
}

describe('host saved views', () => {
  it('captures the camera, the shown models and the hidden elements by model and GlobalId', async () => {
    const state = useViewerStore.getState();
    state.setModelVisibility('struct', false);
    state.setHiddenEntities(new Set([1005])); // struct's copy of the shared GlobalId
    const view = await captureView();
    assert.equal(view.version, 1);
    assert.equal(view.camera.projection, 'perspective');
    // The viewer draws Y-up; a saved view is IFC world, Z-up (as BCF): (x, y, z) -> (x, -z, y).
    near(view.camera.position, [0, -10, 4], 'position');
    assert.deepEqual(view.models, { visible: ['arch'], hidden: ['struct'] });
    assert.deepEqual(view.hidden, [{ model: 'struct', globalId: SHARED }]);
    assert.equal(view.isolated, undefined);
  });

  it('applies a saved view on the model it names, not on another with the same GlobalId', async () => {
    const report = await applyView({
      version: 1,
      camera: { projection: 'perspective', position: [20, -10, 6], direction: [-1, 0.5, -0.2], up: [0, 0, 1], fieldOfView: 50 },
      models: { visible: ['arch', 'struct'] },
      hidden: [{ model: 'struct', globalId: SHARED }],
      isolated: [{ model: 'arch', globalId: SHARED }, { model: 'arch', globalId: ARCH_ONLY }, { model: 'arch', globalId: 'missing00000000000000a' }],
    });
    const state = useViewerStore.getState();
    assert.deepEqual([...state.hiddenEntities], [1005]);
    assert.deepEqual([...(state.isolatedEntities ?? [])].sort((a, b) => a - b), [5, 6]);
    assert.deepEqual(report, {
      applied: { models: ['arch', 'struct'], hidden: 1, isolated: 2 }, missingModels: [], missingElements: 1,
      skippedElements: [{ list: 'isolated', model: 'arch', globalId: 'missing00000000000000a', reason: 'not-in-model' }],
    });
  });

  it('round-trips: saving, changing everything, and applying the saved view gives the same state and the same view', async () => {
    const state = useViewerStore.getState();
    state.setModelVisibility('arch', false);
    state.restoreVisibilityState({ hidden: new Set([1005]), isolated: new Set([5, 6]), ghostExcept: null });
    camera.setPosition(30, 12, -8);
    camera.setTarget(2, 1, 0);
    const saved = await captureView();

    camera.setPosition(-5, 1, 1);
    camera.setTarget(0, 0, 0);
    state.setModelVisibility('arch', true);
    state.restoreVisibilityState({ hidden: new Set(), isolated: null, ghostExcept: null });

    await applyView(saved);
    const after = useViewerStore.getState();
    assert.equal(after.models.get('arch')?.visible, false);
    assert.equal(after.models.get('struct')?.visible, true);
    assert.deepEqual([...after.hiddenEntities], [1005]);
    assert.deepEqual([...(after.isolatedEntities ?? [])].sort((a, b) => a - b), [5, 6]);
    near([camera.getPosition().x, camera.getPosition().y, camera.getPosition().z], [30, 12, -8], 'camera position');
    const again = await captureView();
    assert.deepEqual({ ...again, camera: undefined }, { ...saved, camera: undefined });
    near(again.camera.position, saved.camera.position, 'saved position');
    near(again.camera.direction, saved.camera.direction, 'saved direction');
  });

  it('records a single hidden model, and the view reopens it hidden under its stable id', async () => {
    const id = 'processed:' + 'a'.repeat(64);
    const single = () => ({ ...model('arch', 0), id }) as FederatedModel;
    useViewerStore.setState({ models: new Map([[id, single()]]) });
    useViewerStore.getState().setModelVisibility(id, false);
    const view = await captureView();
    assert.deepEqual(view.models, { visible: [], hidden: [id] });
    useViewerStore.setState({ models: new Map([[id, single()]]) }); // reopened: visible again
    await applyView(view);
    assert.equal(useViewerStore.getState().models.get(id)?.visible, false);
  });

  it('names the model of every saved element, also when one model is open', async () => {
    useViewerStore.setState({ models: new Map([['struct', model('struct', 1000)]]) });
    useViewerStore.getState().setHiddenEntities(new Set([1005]));
    const view = await captureView();
    assert.deepEqual(view.hidden, [{ model: 'struct', globalId: SHARED }]);
    // Reopened with another model that has the same GlobalId: the element lands on struct, not arch.
    useViewerStore.setState({ models: new Map([['arch', model('arch', 0)], ['struct', model('struct', 1000)]]) });
    await applyView(view);
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [1005]);
  });

  it('skips an isolate none of whose elements is loaded (a failed slot) instead of hiding everything', async () => {
    const report = await applyView({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] },
      isolated: [{ model: 'hvac', globalId: SHARED }], hidden: [{ model: 'hvac', globalId: ARCH_ONLY }] });
    assert.equal(useViewerStore.getState().isolatedEntities, null, 'nothing isolated');
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [], 'nothing hidden');
    assert.equal(report.isolationSkipped, true);
    assert.deepEqual(report.applied, { models: [], hidden: 0, isolated: null });
    assert.deepEqual(report.skippedElements.map((e) => [e.list, e.reason]), [['hidden', 'model-not-loaded'], ['isolated', 'model-not-loaded']]);
  });

  it('never resolves an element of a slot that is not loaded on another slot with the same GlobalId', async () => {
    // A federation view; struct failed (not loaded), only arch is open.
    useViewerStore.setState({ models: new Map([['arch', model('arch', 0)]]) });
    const report = await applyView({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] },
      models: { visible: ['arch', 'struct'], hidden: [] }, hidden: [{ model: 'struct', globalId: SHARED }] });
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [], 'arch keeps its copy of the GlobalId');
    assert.deepEqual(report.missingModels, ['struct']);
    assert.deepEqual(report.skippedElements, [{ list: 'hidden', model: 'struct', globalId: SHARED, reason: 'model-not-loaded' }]);
  });

  it('counts each hidden or isolated element once, however often the view names it', async () => {
    const report = await applyView({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] },
      hidden: [{ model: 'struct', globalId: SHARED }, { model: 'struct', globalId: SHARED }],
      isolated: [{ model: 'arch', globalId: ARCH_ONLY }, { model: 'arch', globalId: ARCH_ONLY }] });
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [1005]);
    assert.deepEqual([report.applied.hidden, report.applied.isolated], [1, 1]);
  });

  it('does not guess an unqualified GlobalId (an older view) that two models hold', async () => {
    const report = await applyView({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] },
      hidden: [{ globalId: SHARED }, { globalId: ARCH_ONLY }] });
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [6], 'only the unambiguous one');
    assert.equal(report.missingElements, 1);
  });

  it('leaves a model the view does not name as it is (a slot that was not loaded when it was saved)', async () => {
    useViewerStore.getState().setModelVisibility('struct', false);
    await applyView({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] }, models: { visible: ['arch'], hidden: ['hvac'] } });
    assert.equal(useViewerStore.getState().models.get('struct')?.visible, false, 'untouched');
    assert.equal(useViewerStore.getState().models.get('arch')?.visible, true);
  });

  it('hides every model for an empty models.visible, as a view saved with all models hidden', async () => {
    const report = await applyView({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] }, models: { visible: [] } });
    assert.deepEqual([...useViewerStore.getState().models.values()].map((m) => m.visible), [false, false]);
    assert.deepEqual(report.missingModels, []);
  });

  it('does not apply a start view once another model was opened during the wait', async () => {
    useViewerStore.getState().setHiddenEntities(new Set([6]));
    const view: HostSavedView = { version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] }, hidden: [{ model: 'struct', globalId: SHARED }] };
    assert.equal(await applyHostViewAfterLoad(view, () => false), null);
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [6], 'untouched');
    assert.ok(await applyHostViewAfterLoad(view, () => true));
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [1005]);
  });

  it('reports a start view on a partial federation as partial, never complete, and applies it to the slots that loaded', async () => {
    const outcomes: StartViewOutcome[] = [];
    onStartView((outcome) => { outcomes.push(outcome); });
    const view: HostSavedView = { version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] },
      models: { visible: ['arch', 'struct', 'hvac'] }, hidden: [{ model: 'struct', globalId: SHARED }, { model: 'hvac', globalId: SHARED }] };
    const outcome = await applyStartView(view, () => ({ state: 'partial', missingSlots: ['hvac'] }));
    assert.equal(outcome.state, 'partial');
    assert.ok(outcome.state === 'partial');
    assert.deepEqual([outcome.missingSlots, outcome.missingModels, outcome.missingElements], [['hvac'], ['hvac'], 1]);
    assert.deepEqual(outcomes, [outcome]);
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [1005], 'applied to the slot that loaded');
    assert.deepEqual(await applyStartView(view, () => ({ state: 'none' })), { state: 'dropped' });
  });

  it('waits for a load in progress before applying a host view, so the load cannot replace its camera', async () => {
    useViewerStore.setState({ loading: true });
    let done = false;
    const applying = applyView({ version: 1, camera: { projection: 'perspective', position: [5, 5, 5], direction: [-1, -1, -1], up: [0, 0, 1] }, hidden: [{ model: 'struct', globalId: SHARED }] }).then(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(done, false, 'not applied while loading');
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], []);
    useViewerStore.setState({ loading: false });
    await applying;
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [1005]);
  });

  it('waits again for a load that starts during the frames before the view applies', async () => {
    let done = false;
    const view: HostSavedView = { version: 1, camera: { projection: 'perspective', position: [5, 5, 5], direction: [-1, -1, -1], up: [0, 0, 1] }, hidden: [{ model: 'struct', globalId: SHARED }] };
    // Settled when called, so it goes straight to the frame wait; the load starts inside it.
    const applying = applyHostViewAfterLoad(view).then(() => { done = true; });
    useViewerStore.setState({ loading: true });
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(done, false, 'not applied while the new load runs');
      assert.deepEqual([...useViewerStore.getState().hiddenEntities], []);
    } finally {
      useViewerStore.setState({ loading: false });
    }
    await applying;
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [1005]);
  });

  it('reports a start view as dropped, not failed, when a model opened meanwhile is still loading at the time limit', async () => {
    const view: HostSavedView = { version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] }, hidden: [{ model: 'struct', globalId: SHARED }] };
    let current = true;
    const applying = applyHostViewAfterLoad(view, () => current, 150);
    useViewerStore.setState({ loading: true }); // the user's file, inside the frame wait
    current = false;
    try {
      assert.equal(await applying, null);
    } finally {
      useViewerStore.setState({ loading: false });
    }
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [], 'not applied');
    // Still the request's at the time limit: that is a failure.
    useViewerStore.setState({ loading: true });
    try {
      await assert.rejects(applyHostViewAfterLoad(view, () => true, 50), /did not finish loading in time/);
    } finally {
      useViewerStore.setState({ loading: false });
    }
  });

  it('reports the isolated count after assemblies expand to their parts', async () => {
    // ARCH_ONLY (6) is an assembly of parts 60 and 61: all three are isolated, as every isolate does.
    const cameraCallbacks = useViewerStore.getState().cameraCallbacks;
    useViewerStore.setState({ cameraCallbacks: { ...cameraCallbacks, resolveHighlightIds: (ids: number[]) => ids.flatMap((id) => (id === 6 ? [60, 61] : [id])) } });
    try {
      const report = await applyView({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] },
        isolated: [{ model: 'arch', globalId: ARCH_ONLY }] });
      const isolated = useViewerStore.getState().isolatedEntities;
      assert.deepEqual([...(isolated ?? [])].sort((a, b) => a - b), [6, 60, 61]);
      assert.equal(report.applied.isolated, isolated?.size);
    } finally {
      useViewerStore.setState({ cameraCallbacks });
    }
  });

  it('shows the save-failed toast when the Save view chunk cannot load', async () => {
    const failure = new Error('Failed to fetch dynamically imported module');
    setHostViewRuntimeLoaderForTests(() => Promise.reject(failure));
    const errors: unknown[][] = [];
    const consoleError = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    const before = new Set(getToasts().map((item) => item.id));
    const received: HostViewSavedEvent[] = [];
    const off = onViewSaved((event) => { received.push(event); });
    try {
      const command = RIBBON_VIEW_SURFACE_COMMANDS.find((entry) => entry.id === 'view:save-host-view');
      assert.ok(command);
      command.run({} as Parameters<typeof command.run>[0]); // this command reads no context
      await new Promise((resolve) => setTimeout(resolve, 0));
      const shown = getToasts().filter((item) => !before.has(item.id));
      assert.deepEqual(shown.map((item) => [item.type, item.message]), [['error', resolveEnglish('ribbon.view.saveHostViewFailed', { reason: failure.message })]]);
      assert.equal(errors.length, 1, 'logged once, not left unhandled');
      // The host hears it too: every Save view ends in one view-saved event.
      assert.deepEqual(received.map((event) => [event.ok, !event.ok && event.error.message]), [[false, failure.message]]);
    } finally {
      off();
      console.error = consoleError;
      for (const item of getToasts()) if (!before.has(item.id)) dismiss(item.id);
    }
  });

  it('tells the host how many elements Save view had to leave out', async () => {
    const received: HostViewSavedEvent[] = [];
    const off = onViewSaved((event) => { received.push(event); });
    useViewerStore.getState().setHiddenEntities(new Set([1005, 50])); // 50 has no GlobalId
    await saveViewToHost();
    off();
    assert.ok(received[0].ok);
    assert.equal(received[0].ok && received[0].unnamedElements, 1);
    assert.deepEqual(received[0].ok && received[0].view.hidden, [{ model: 'struct', globalId: SHARED }]);
  });

  it('says the view was handed over, not saved: the host stores it, and may still ask or refuse (#12169)', async () => {
    const before = new Set(getToasts().map((item) => item.id));
    const received: HostViewSavedEvent[] = [];
    const off = onViewSaved((event) => { received.push(event); });
    try {
      const command = RIBBON_VIEW_SURFACE_COMMANDS.find((entry) => entry.id === 'view:save-host-view');
      assert.ok(command);
      command.run({} as Parameters<typeof command.run>[0]);
      for (let i = 0; i < 20 && received.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(received.length === 1 && received[0].ok, true);
      const shown = getToasts().filter((item) => !before.has(item.id));
      assert.deepEqual(shown.map((item) => [item.type, item.message]), [['info', resolveEnglish('ribbon.view.saveHostViewDone')]]);
      assert.equal(resolveEnglish('ribbon.view.saveHostViewDone'), 'View handed over for saving');
    } finally {
      off();
      for (const item of getToasts()) if (!before.has(item.id)) dismiss(item.id);
    }
  });

  it('never hands over as saved a view with more named elements than a saved view holds, and says so in the user\'s words (#12110)', async () => {
    const MAX = 200_000;
    const big = {
      id: 'big', name: 'big.ifc', visible: true, idOffset: 0, maxExpressId: MAX + 10, loadState: 'complete',
      ifcDataStore: { entities: { getExpressIdByGlobalId: () => undefined, getGlobalId: (local: number) => `G${local}` } },
    } as unknown as FederatedModel;
    useViewerStore.setState({ models: new Map([['big', big]]) });
    const ids = new Set<number>();
    for (let id = 1; id <= MAX + 1; id++) ids.add(id);
    const received: HostViewSavedEvent[] = [];
    const off = onViewSaved((event) => { received.push(event); });
    const before = new Set(getToasts().map((item) => item.id));
    const consoleError = console.error;
    console.error = () => {};
    try {
      useViewerStore.getState().setHiddenEntities(ids);
      // captureView() is unchanged: it returns the view as it is.
      assert.equal((await captureView()).hidden?.length, MAX + 1);
      const command = RIBBON_VIEW_SURFACE_COMMANDS.find((entry) => entry.id === 'view:save-host-view');
      assert.ok(command);
      command.run({} as Parameters<typeof command.run>[0]);
      for (let i = 0; i < 200 && received.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.deepEqual(received.map((e) => e.ok), [false]);
      assert.match(!received[0].ok ? received[0].error.message : '', /200001 hidden elements; a saved view holds at most 200000/);
      const shown = getToasts().filter((item) => !before.has(item.id));
      assert.deepEqual(shown.map((item) => [item.type, item.message]), [['error', resolveEnglish('ribbon.view.saveHostViewTooManyHidden', { count: (MAX + 1).toLocaleString(), max: MAX.toLocaleString() })]]);
      // At the limit it is handed over.
      ids.delete(MAX + 1);
      useViewerStore.getState().setHiddenEntities(ids);
      const atLimit = await saveViewToHost();
      assert.equal(atLimit.ok && atLimit.view.hidden?.length, MAX);
    } finally {
      off();
      console.error = consoleError;
      for (const item of getToasts()) if (!before.has(item.id)) dismiss(item.id);
    }
  });

  it('counts a model id or GlobalId in code points, as the published schema does (#12110)', () => {
    const emoji = '\u{1F600}';
    const view = (globalId: string) => ({ version: 1, camera: { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] }, hidden: [{ model: emoji.repeat(128), globalId }] });
    // 128 emoji: 256 UTF-16 code units, 128 code points, the schema's maxLength.
    assert.deepEqual(parseHostSavedView(view(emoji.repeat(128))).hidden, [{ model: emoji.repeat(128), globalId: emoji.repeat(128) }]);
    assert.throws(() => parseHostSavedView(view(emoji.repeat(129))), HostViewError);
  });

  it('rejects a malformed view before touching the viewer', async () => {
    useViewerStore.getState().setHiddenEntities(new Set([5]));
    await assert.rejects(applyView({ version: 1, camera: { projection: 'perspective' } }), /camera\.position/);
    assert.deepEqual([...useViewerStore.getState().hiddenEntities], [5]);
  });

  it('offers "Save view" only while a host listens, and hands every listener the same frozen view', async () => {
    assert.equal(hostViewSaveAvailable(), false);
    const received: HostViewSavedEvent[] = [];
    const off = onViewSaved((event) => { received.push(event); });
    const throwing = onViewSaved(() => { throw new Error('host bug'); });
    assert.equal(hostViewSaveAvailable(), true);
    const event = await saveViewToHost();
    assert.equal(received.length, 1);
    assert.equal(received[0], event);
    assert.ok(event.ok && Object.isFrozen(event));
    off();
    throwing();
    assert.equal(hostViewSaveAvailable(), false);
  });

  it('turns a view into a world-frame BCF viewpoint with its section planes', () => {
    const view: HostSavedView = {
      version: 1,
      camera: { projection: 'orthographic', position: [1, 2, 3], direction: [0, 0, -1], up: [0, 1, 0], viewToWorldScale: 12 },
      section: { planes: [{ location: [0, 0, 2.5], direction: [0, 0, 1] }] },
    };
    const viewpoint = viewpointOf(view);
    assert.deepEqual(viewpoint.orthogonalCamera, { cameraViewPoint: { x: 1, y: 2, z: 3 }, cameraDirection: { x: 0, y: 0, z: -1 }, cameraUpVector: { x: 0, y: 1, z: 0 }, viewToWorldScale: 12 });
    assert.equal(viewpoint.perspectiveCamera, undefined);
    assert.deepEqual(viewpoint.clippingPlanes, [{ location: { x: 0, y: 0, z: 2.5 }, direction: { x: 0, y: 0, z: 1 } }]);
  });
});
