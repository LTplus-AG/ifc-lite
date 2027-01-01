/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { Camera, type PickOptions, type PickResult, type ReferenceImageHit, type Renderer } from '@ifc-lite/renderer';
import { render, renderCommits, cleanup } from '@/test/render.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { appearanceAssets } from '@/lib/appearance/model-assets.js';
import { emptyPlacementState } from '@/lib/model-placement/state.js';
import { placementFrameKey } from '@/lib/model-placement/persistence.js';
import { handleSelectionClick } from './selectionHandlers.js';
import type { MouseHandlerContext } from './mouseHandlerTypes.js';
import { useTouchControls, type UseTouchControlsParams } from './useTouchControls.js';
import { HOLD_MS } from './touchLongPress.js';
import { captureViewportFrame, registerViewportCapture, noteLiveFrameSubmitted } from '@/lib/viewport-capture';
import { invalidateSelectionPick } from './referenceSelection.js';
import { registerViewportFacePicker } from './appearance/face-mask/viewport-face-picker.js';

const ref = <T,>(current: T) => ({ current });
const owner = { kind: 'source' as const, id: 'reference-selection-fixture' };
afterEach(() => {
  cleanup();
  useViewerStore.setState({ appearanceReferences: new Map(), referenceUndo: [], referenceRedo: [], referenceRevision: 0,
    selectedAppearanceReferenceId: null, modelPlacement: emptyPlacementState(), models: new Map(), activeModelId: null,
    selectedEntityId: null, activeTool: 'select' });
  appearanceAssets.releaseOwner(owner);
  for (const canvas of document.querySelectorAll('canvas')) canvas.remove();
});
async function fixture(modelCount = 1) {
  useViewerStore.setState({ models: new Map(Array.from({ length: modelCount }, (_, index) => [`model-${index}`, fixtureModel(`model-${index}`)])),
    activeTool: 'select' });
  const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64'));
  const asset = await appearanceAssets.add(png, { owner });
  useViewerStore.getState().addAppearanceReference({ id: 'drawing:one', assetId: asset.id, sourceId: 'original',
    cornersIfcWorld: [[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]], frameKey: placementFrameKey(useViewerStore.getState()),
    visible: true, locked: false, opacity: 1 });
  const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 600;
  document.body.appendChild(canvas);
  const camera = new Camera(); camera.setAspect(800 / 600);
  const calls = { reference: 0, ifc: 0, selected: [] as Array<PickResult | null>, toggled: [] as number[], options: [] as PickOptions[] };
  let referencePick: () => Promise<ReferenceImageHit | null> = async () => ({ referenceId: 'drawing:one', point: [0, 0, 0], distance: 1 });
  let ifcPick: PickResult | null = { expressId: 19, modelIndex: modelCount > 1 ? 1 : undefined };
  let exactHit: ReturnType<Renderer['raycastScene']> = null;
  const renderer = {
    getCamera: () => camera, requestRender() {},
    getScene: () => ({ getMeshes: () => [], getBatchedMeshes: () => [], getInstancedEntityCount: () => 0 }),
    raycastScene: () => exactHit,
    getReferenceImages: () => ({ pick: async (_x: number, _y: number, options: PickOptions) => {
      calls.reference++; calls.options.push(options); return referencePick();
    } }),
    pick: async (_x: number, _y: number, options: PickOptions) => { calls.ifc++; calls.options.push(options); return ifcPick; },
  } as unknown as Renderer;
  const tool = ref('select'), options = { isStreaming: false, hiddenIds: new Set([99]), isolatedIds: null as Set<number> | null };
  const handlePickForSelection = (pick: PickResult | null) => { calls.selected.push(pick); useViewerStore.setState({ selectedEntityId: pick?.expressId ?? null }); };
  const ctx = { canvas, renderer, camera, activeToolRef: tool,
    mouseState: { didDrag: false }, getPickOptions: () => options,
    handlePickForSelection, toggleSelection: (id: number) => calls.toggled.push(id),
    lastClickTimeRef: ref(0), lastClickPosRef: ref(null),
  } as unknown as MouseHandlerContext;
  const state = useViewerStore.getState();
  const touch: UseTouchControlsParams = { canvasRef: ref(canvas), rendererRef: ref(renderer), isInitialized: true,
    activeToolRef: tool, hiddenEntitiesRef: ref(options.hiddenIds), isolatedEntitiesRef: ref(options.isolatedIds),
    selectedEntityIdRef: ref(null), selectedModelIndexRef: ref(undefined), clearColorRef: ref([0, 0, 0, 1]),
    sectionPlaneRef: ref(state.sectionPlane), sectionRangeRef: ref(null), geometryRef: ref(null), isInteractingRef: ref(false),
    getPickOptions: () => options, handlePickForSelection, openContextMenu: state.openContextMenu,
    touchStateRef: ref({ touches: [], lastDistance: 0, lastCenter: { x: 0, y: 0 }, tapStartTime: 0,
      tapStartPos: { x: 0, y: 0 }, didMove: false, multiTouch: false, twoFingerGesture: 'none', gestureDistanceAccum: 0, gesturePanAccum: 0 }),
  };
  function Probe() {
    // Viewport passes fresh callbacks on every render, including during a gesture.
    useTouchControls({ ...touch, handlePickForSelection: pick => handlePickForSelection(pick), getPickOptions: () => options });
    return null;
  }
  return { canvas, camera, ctx, calls, tool, options, Probe,
    setReferencePick(value: typeof referencePick) { referencePick = value; }, setIfcPick(value: PickResult | null) { ifcPick = value; },
    setExactHit(value: typeof exactHit) { exactHit = value; } };
}
function clickEvent() { return new window.MouseEvent('click', { clientX: 40, clientY: 30, bubbles: true }); }

for (const count of [1, 2]) test(`desktop Select uses reference strings without IFC callbacks with ${count} model(s) (#4308)`, async () => {
  const f = await fixture(count);
  await handleSelectionClick(f.ctx, clickEvent());
  assert.equal(useViewerStore.getState().selectedAppearanceReferenceId, 'drawing:one');
  assert.equal(f.calls.selected.length, 0); assert.equal(f.calls.ifc, 0);
  assert.equal(f.calls.options[0], f.options, 'existing visibility filters reach reference occlusion');
  f.setReferencePick(async () => null);
  await handleSelectionClick(f.ctx, clickEvent());
  assert.equal(useViewerStore.getState().selectedAppearanceReferenceId, null);
  assert.equal(f.calls.selected.at(-1)?.expressId, 19);
  assert.equal(f.calls.selected.at(-1)?.modelIndex, count > 1 ? 1 : undefined);
  f.ctx.lastClickTimeRef.current = 0;
  useViewerStore.getState().selectAppearanceReference('drawing:one'); f.setIfcPick(null);
  await handleSelectionClick(f.ctx, clickEvent());
  assert.equal(useViewerStore.getState().selectedAppearanceReferenceId, null);
  assert.equal(f.calls.selected.at(-1), null);
});

test('camera, model, reference and newer input invalidate delayed Select results (#4308)', async () => {
  for (const change of ['camera', 'model', 'reference', 'input', 'tool']) {
    const f = await fixture(); let resolve!: (hit: ReferenceImageHit) => void;
    f.setReferencePick(() => new Promise(yes => { resolve = yes; }));
    const job = handleSelectionClick(f.ctx, clickEvent());
    if (change === 'camera') f.camera.orbit(0.1, 0);
    if (change === 'model') useViewerStore.setState({ models: new Map() });
    if (change === 'reference') useViewerStore.getState().updateAppearanceReference('drawing:one', { locked: true });
    if (change === 'input') invalidateSelectionPick(f.canvas);
    if (change === 'tool') f.tool.current = 'pan';
    resolve({ referenceId: 'drawing:one', point: [0, 0, 0], distance: 1 }); await job;
    assert.equal(useViewerStore.getState().selectedAppearanceReferenceId, null, change);
    assert.deepEqual(f.calls.selected, [], change);
    useViewerStore.setState({ appearanceReferences: new Map(), referenceUndo: [], referenceRedo: [] });
  }
});

test('ordinary touch tap selects once and its compatibility click cannot select IFC (#4308)', async () => {
  const f = await fixture(2); render(<f.Probe />);
  const finger = { identifier: 1, target: f.canvas, clientX: 40, clientY: 30 } as unknown as Touch;
  function touchEvent(kind: string, touches: Touch[]) {
    const event = new window.Event(kind, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'touches', { value: touches }); return event;
  }
  await act(async () => {
    f.canvas.dispatchEvent(touchEvent('touchstart', [finger]));
    f.canvas.dispatchEvent(touchEvent('touchend', []));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  assert.equal(useViewerStore.getState().selectedAppearanceReferenceId, 'drawing:one');
  assert.equal(f.calls.reference, 1);
  f.setReferencePick(async () => null);
  await handleSelectionClick(f.ctx, clickEvent());
  assert.equal(f.calls.reference, 1, 'compatibility click is not processed again');
  assert.deepEqual(f.calls.selected, []);
});

for (const stage of ['picking', 'open', 'replaced', 'drag'] as const) {
  test(`a delayed lift after the hold frame preserves the original gesture: ${stage} (#14277)`, async (t) => {
    const f = await fixture();
    const ui = renderCommits(<f.Probe />, () => null);
    t.after(() => useViewerStore.getState().closeContextMenu());
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
    const frames: FrameRequestCallback[] = [];
    t.mock.method(globalThis, 'requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    const dispatch = (kind: string, timeStamp: number) => {
      const event = new window.Event(kind, { bubbles: true, cancelable: true });
      const finger = { identifier: 1, target: f.canvas, clientX: kind === 'touchmove' ? 60 : 40, clientY: 30 };
      Object.defineProperties(event, { timeStamp: { value: timeStamp }, touches: { value: kind === 'touchend' ? [] : [finger] } });
      f.canvas.dispatchEvent(event);
    };
    act(() => {
      dispatch('touchstart', 1_000);
      t.mock.timers.tick(HOLD_MS + 200);
      for (const frame of frames.splice(0)) frame(1_700);
    });
    assert.equal(f.calls.ifc, 1, 'the hold frame started a menu pick');
    if (stage !== 'picking') {
      await new Promise((resolve) => setImmediate(resolve)); // the pick has answered
      assert.equal(useViewerStore.getState().contextMenu.entityId, 19);
      if (stage === 'replaced') useViewerStore.getState().openContextMenu(42, 40, 30);
    }
    ui.rerender(<f.Probe />);
    const before = { ...f.camera.getPosition() };
    await act(async () => {
      if (stage === 'drag') dispatch('touchmove', 1_050);
      dispatch('touchend', stage === 'drag' ? 1_100 : 1_050);
    });
    if (stage === 'drag') assert.notDeepEqual(f.camera.getPosition(), before, 'the drag must orbit');
    assert.equal(f.calls.reference, stage === 'drag' ? 0 : 1);
    assert.equal(useViewerStore.getState().selectedAppearanceReferenceId, stage === 'drag' ? null : 'drawing:one');
    const menu = useViewerStore.getState().contextMenu;
    assert.equal(menu.isOpen, stage === 'replaced');
    assert.equal(menu.entityId, stage === 'replaced' ? 42 : null);
  });
}

test('appearance face touch uses the exact surface hit without ordinary selection (#4555)', async () => {
  const f = await fixture(2); f.tool.current = 'appearance-face';
  f.setExactHit({ intersection: { point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 }, distance: 1,
    meshIndex: 0, triangleIndex: 0, expressId: 1_025, modelIndex: 1, geometryItemId: 1_101,
    sourceTriangleIndex: 9, barycentricCoord: { u: 0.2, v: 0.3, w: 0.5 } } });
  const picked: number[] = [];
  const release = registerViewportFacePicker({ globalId: 1_025, modelIndex: 1, geometryItemIds: new Set([1_101]),
    triangleCount: 12, canPick: () => true, onToggle: value => picked.push(value) });
  render(<f.Probe />);
  const finger = { identifier: 1, target: f.canvas, clientX: 40, clientY: 30 } as unknown as Touch;
  const event = (kind: string, touches: Touch[]) => { const value = new window.Event(kind, { bubbles: true, cancelable: true });
    Object.defineProperty(value, 'touches', { value: touches }); return value; };
  await act(async () => { f.canvas.dispatchEvent(event('touchstart', [finger])); f.canvas.dispatchEvent(event('touchend', [])); });
  assert.deepEqual(picked, [9]);
  await handleSelectionClick(f.ctx, clickEvent());
  assert.deepEqual(picked, [9], 'the compatibility click cannot toggle the face back off');
  assert.deepEqual(f.calls.selected, []); assert.equal(f.calls.ifc, 0);
  release();
});


test('locked references and non-Select tools cannot intercept ordinary IFC selection (#4308)', async () => {
  const f = await fixture();
  useViewerStore.getState().updateAppearanceReference('drawing:one', { locked: true });
  await handleSelectionClick(f.ctx, clickEvent());
  assert.equal(f.calls.reference, 0);
  assert.equal(f.calls.selected.at(-1)?.expressId, 19);
  f.tool.current = 'pan';
  await handleSelectionClick(f.ctx, clickEvent());
  assert.equal(f.calls.reference, 0);
  assert.equal(f.calls.ifc, 1);
});


test('RTC-only frame changes retain normal reference picking (#4308)', async () => {
  const f = await fixture();
  // `placementFrameKey` (`lib/model-placement/persistence.ts`) folds the
  // live RTC anchor into the key as ONE JSON object's trailing `rtc` field
  // (#4936); `realignedFrameKey` here stands in for that full computed value
  // directly, the same shortcut a real pin plus a live RTC anchor would
  // produce together.
  const rest = { crs: { name: 'EPSG:2056' }, conversion: { eastings: 2600000 }, lengthUnitScale: 1, rotation: 0 };
  const original = JSON.stringify({ ...rest, originShift: [10, 0, 0], rtc: [1, 0, 0] });
  useViewerStore.setState(state => ({ modelPlacement: { ...state.modelPlacement, realignedFrameKey: original } }));
  useViewerStore.getState().updateAppearanceReference('drawing:one', { frameKey: original });
  useViewerStore.setState(state => ({ modelPlacement: { ...state.modelPlacement,
    realignedFrameKey: JSON.stringify({ ...rest, originShift: [20, 0, 0], rtc: [2, 0, 0] }) } }));
  await handleSelectionClick(f.ctx, clickEvent());
  assert.equal(useViewerStore.getState().selectedAppearanceReferenceId, 'drawing:one');
  assert.equal(f.calls.reference, 1);
  assert.equal(f.calls.ifc, 0);
});


test('#9232 Select rechecks after reference readback before the IFC pick', async () => {
  const f = await fixture();
  Object.assign(f.ctx.renderer, { renderWithResult: () => true, pendingFrameTables: () => null, getGPUDevice: () => null });
  const unregister = registerViewportCapture(f.ctx.renderer, f.canvas, () => ({}));
  try {
    f.setReferencePick(async () => null);
    await handleSelectionClick(f.ctx, clickEvent());
    f.calls.ifc = 0; f.calls.selected.length = 0;
    let resolve!: (hit: null) => void;
    f.setReferencePick(() => new Promise(yes => { resolve = yes; }));
    const selection = handleSelectionClick(f.ctx, clickEvent());
    await captureViewportFrame(f.ctx.renderer, { read: () => 'pixels' });
    resolve(null); await selection;
    assert.equal(f.calls.ifc, 0, 'readback must not start an IFC pick through a capture');
    assert.equal(f.calls.selected.length, 0);
    // A late refusal must also break a previous click's double-click chain.
    assert.equal(f.ctx.lastClickPosRef.current, null);
    noteLiveFrameSubmitted(f.ctx.renderer);
    f.setReferencePick(async () => null);
    await handleSelectionClick(f.ctx, clickEvent());
    assert.equal(f.calls.selected.at(-1)?.expressId, 19);
  } finally { unregister(); }
});

test('#9232 a refused Select click breaks the double-click chain so Ctrl still toggles', async () => {
  const f = await fixture(); f.setReferencePick(async () => null);
  Object.assign(f.ctx.renderer, { renderWithResult: () => true, pendingFrameTables: () => null, getGPUDevice: () => null });
  const unregister = registerViewportCapture(f.ctx.renderer, f.canvas, () => ({}));
  const dateNow = Date.now;
  Date.now = () => 10000;
  try {
    await handleSelectionClick(f.ctx, clickEvent());
    await captureViewportFrame(f.ctx.renderer, { read: () => 'pixels' });
    await handleSelectionClick(f.ctx, clickEvent());
    noteLiveFrameSubmitted(f.ctx.renderer);
    await handleSelectionClick(f.ctx, new MouseEvent('click', { clientX: 40, clientY: 30, ctrlKey: true }));
    assert.deepEqual(f.calls.toggled, [19], 'a refused middle click must not turn Ctrl-click into a double-click');
  } finally { Date.now = dateNow; unregister(); }
});

test('#12878 non-visual updateModel metadata writes preserve an in-flight Select pick while pick-relevant model changes still invalidate it', async () => {
  for (const kind of ['spatial-index', 'source-hash', 'collapsed'] as const) {
    const f = await fixture();
    f.setReferencePick(async () => null);
    let resolveIfc!: (hit: PickResult | null) => void;
    f.ctx.renderer.pick = (() => new Promise<PickResult | null>((yes) => { resolveIfc = yes; })) as Renderer['pick'];
    const job = handleSelectionClick(f.ctx, clickEvent());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const model = useViewerStore.getState().models.get('model-0')!;
    if (kind === 'spatial-index') useViewerStore.getState().updateModel('model-0', { ifcDataStore: model.ifcDataStore });
    if (kind === 'source-hash') useViewerStore.getState().updateModel('model-0', { sourceContentHash: 'sha256:abc' });
    if (kind === 'collapsed') useViewerStore.getState().updateModel('model-0', { collapsed: !model.collapsed });
    resolveIfc({ expressId: 19, modelIndex: 0 });
    await job;
    assert.equal(f.calls.selected.at(-1)?.expressId, 19, `non-visual model update (${kind}) must not drop in-flight pick`);
    useViewerStore.setState({ appearanceReferences: new Map(), referenceUndo: [], referenceRedo: [], selectedEntityId: null });
  }

  for (const kind of ['visible', 'restore-pending', 'id-offset', 'geometry', 'remove'] as const) {
    const f = await fixture();
    f.setReferencePick(async () => null);
    let resolveIfc!: (hit: PickResult | null) => void;
    f.ctx.renderer.pick = (() => new Promise<PickResult | null>((yes) => { resolveIfc = yes; })) as Renderer['pick'];
    const job = handleSelectionClick(f.ctx, clickEvent());
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (kind === 'visible') useViewerStore.getState().updateModel('model-0', { visible: false });
    if (kind === 'restore-pending') useViewerStore.getState().updateModel('model-0', { geometryRestorePending: true });
    if (kind === 'id-offset') useViewerStore.getState().updateModel('model-0', { idOffset: 100 });
    if (kind === 'geometry') useViewerStore.getState().updateModel('model-0', { geometryResult: { meshes: [], totalTriangles: 0, totalVertices: 0, coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }, shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }, hasLargeCoordinates: false } } });
    if (kind === 'remove') useViewerStore.setState({ models: new Map() });
    resolveIfc({ expressId: 19, modelIndex: 0 });
    await job;
    assert.deepEqual(f.calls.selected, [], `pick-relevant model change (${kind}) must invalidate in-flight pick`);
    useViewerStore.setState({ appearanceReferences: new Map(), referenceUndo: [], referenceRedo: [], selectedEntityId: null });
  }
});
