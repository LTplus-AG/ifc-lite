/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { Renderer } from '@ifc-lite/renderer';
import { RenderPanel } from '@/components/viewer/RenderPanel';
import { handleSelectionClick } from '@/components/viewer/selectionHandlers';
import type { MouseHandlerContext } from '@/components/viewer/mouseHandlerTypes';
import { useTouchControls, type UseTouchControlsParams } from '@/components/viewer/useTouchControls';
import { registerAgentViewportHost } from '@/lib/agent-bridge/viewport-host';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { registerPhotorealHost } from './photoreal-host.js';
import { getPhotorealSettings, updatePhotorealSettings } from './photoreal-settings-store.js';

const W = 800, H = 600;

function setup(t: TestContext) {
  const state = useViewerStore.getState(), settings = getPhotorealSettings();
  useViewerStore.setState({ activeTool: 'select', interactionMode: 'all', projectionMode: 'perspective' });
  updatePhotorealSettings({ depthOfField: true, focus: 'target', focusDistance: 25 });
  const canvas = document.createElement('canvas');
  t.mock.method(canvas, 'getBoundingClientRect', () => ({ left: 4, top: 5, width: W, height: H }));
  const renderer = new Renderer(canvas), camera = renderer.getCamera();
  camera.setPosition(0, 0, 10); camera.setTarget(0, 0, 0); camera.setAspect(W / H);
  const hiddenIds = new Set<number>();
  const getPickOptions = () => ({ hiddenIds, isolatedIds: null, isStreaming: false });
  const detachViewport = registerAgentViewportHost({ canvas, renderer, getPickOptions });
  const detachRender = registerPhotorealHost(renderer, () => ({ hiddenIds, isolatedIds: null }));
  t.after(() => {
    cleanup(); detachRender(); detachViewport();
    updatePhotorealSettings(settings);
    useViewerStore.setState(state, true);
  });
  const wall = {
    expressId: 42, positions: Float32Array.of(-5,-5,2, 5,-5,2, 5,5,2, -5,5,2),
    indices: Uint32Array.of(0,1,2, 0,2,3), normals: Float32Array.of(0,0,1, 0,0,1, 0,0,1, 0,0,1),
    color: [1,1,1,1],
  };
  t.mock.method(renderer.getScene(), 'getMeshes', () => [wall]);
  t.mock.method(renderer.getScene(), 'getMeshDataPieces', () => [wall]);
  const ordinary = t.mock.method(renderer, 'pick', async () => ({ expressId: wall.expressId }));
  const selected: number[] = [];
  const ctx = { canvas, renderer, getPickOptions, mouseState: { didDrag: false },
    activeToolRef: { current: 'select' }, lastClickTimeRef: { current: 0 }, lastClickPosRef: { current: null },
    handlePickForSelection: (pick: { expressId: number } | null) => { if (pick) selected.push(pick.expressId); },
    toggleSelection: (id: number) => selected.push(id),
  } as unknown as MouseHandlerContext;
  const ui = render(<RenderPanel />);
  const button = [...ui.querySelectorAll('button')].find((b) => b.textContent === 'Pick focus')!;
  const mouse = async () => {
    const screen = camera.projectToScreen({ x: 3, y: 0, z: 2 }, W, H)!;
    await act(async () => handleSelectionClick(ctx, new MouseEvent('click', { clientX: screen.x + 4, clientY: screen.y + 5 })));
  };
  return { canvas, camera, renderer, ui, button, hiddenIds, ctx, mouse, ordinary, selected };
}

test('Render focus uses an off-axis visible wall hit and preserves drag and Select (#12439)', async t => {
  const s = setup(t);
  click(s.button);
  s.ctx.mouseState.didDrag = true;
  await s.mouse();
  assert.equal(s.button.getAttribute('aria-pressed'), 'true');
  s.ctx.mouseState.didDrag = false;
  s.hiddenIds.add(42);
  await s.mouse();
  assert.match(s.ui.textContent ?? '', /No surface found/);
  assert.equal(getPhotorealSettings().focus, 'target');
  s.hiddenIds.delete(42);
  await s.mouse();
  assert.equal(s.button.getAttribute('aria-pressed'), 'false');
  assert.equal(getPhotorealSettings().focus, 'manual');
  assert.ok(Math.abs(getPhotorealSettings().focusDistance - 8) < 1e-6, 'the focal plane is 8 m deep at x = 3');
  assert.equal(s.ordinary.mock.callCount(), 0);
  await s.mouse();
  assert.deepEqual(s.selected, [42], 'Select resumes on the next click');
});

test('replacing a hosted model in the same slot disarms Render focus (#12439)', t => {
  const s = setup(t);
  const model = fixtureModel('hosted-slot');
  const load = (sha256: string) => act(() => {
    useViewerStore.setState(fixtureModels({ ...model, processedModel: { sha256, bytes: 1 } }));
  });
  load('a'.repeat(64));
  click(s.button);
  assert.equal(s.button.getAttribute('aria-pressed'), 'true');
  load('a'.repeat(64));
  assert.equal(s.button.getAttribute('aria-pressed'), 'true', 'the same processed source keeps the pick armed');
  load('b'.repeat(64));
  assert.equal(s.button.getAttribute('aria-pressed'), 'false', 'a different processed source cancels the pick');
});

test('Escape disarms focus before a large-scene depth read resolves (#12439)', async t => {
  const s = setup(t);
  s.camera.setOrbitAnchorBounds({ min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } });
  let readStarted!: () => void;
  const started = new Promise<void>((resolve) => { readStarted = resolve; });
  let resolveDepth!: (point: { x: number; y: number; z: number }) => void;
  const depth = new Promise<{ x: number; y: number; z: number }>((resolve) => { resolveDepth = resolve; });
  t.mock.method(s.renderer, 'probeSurface', () => { readStarted(); return depth; });
  click(s.button);
  await s.mouse();
  await started;
  const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
  act(() => { document.dispatchEvent(escape); });
  await act(async () => { resolveDepth({ x: 3, y: 0, z: 2 }); await depth; });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(s.button.getAttribute('aria-pressed'), 'false');
  assert.equal(getPhotorealSettings().focus, 'target');
  act(() => { useViewerStore.setState({ projectionMode: 'orthographic' }); });
  assert.equal(s.button.disabled, true);
  assert.match(s.ui.textContent ?? '', /Switch to perspective/);
});

test('touch focus handles a tap once and ignores its compatibility click (#12439)', async t => {
  const s = setup(t);
  const ref = <T,>(current: T) => ({ current });
  const params: UseTouchControlsParams = {
    canvasRef: ref(s.canvas), rendererRef: ref(s.renderer), isInitialized: true,
    activeToolRef: s.ctx.activeToolRef, hiddenEntitiesRef: ref(s.hiddenIds), isolatedEntitiesRef: ref(null),
    selectedEntityIdRef: ref(null), selectedModelIndexRef: ref(undefined), clearColorRef: ref([0, 0, 0, 1]),
    sectionPlaneRef: ref(useViewerStore.getState().sectionPlane), sectionRangeRef: ref(null),
    geometryRef: ref(null), isInteractingRef: ref(false), getPickOptions: () => ({
      isStreaming: false, hiddenIds: s.hiddenIds, isolatedIds: null,
    }), handlePickForSelection: s.ctx.handlePickForSelection, openContextMenu() {},
    touchStateRef: ref({ touches: [], lastDistance: 0, lastCenter: { x: 0, y: 0 }, tapStartTime: 0,
      tapStartPos: { x: 0, y: 0 }, didMove: false, multiTouch: false, twoFingerGesture: 'none',
      gestureDistanceAccum: 0, gesturePanAccum: 0 }),
  };
  function TouchViewport() { useTouchControls(params); return null; }
  render(<TouchViewport />);
  const screen = s.camera.projectToScreen({ x: 3, y: 0, z: 2 }, W, H)!;
  const finger = { identifier: 1, target: s.canvas, clientX: screen.x + 4, clientY: screen.y + 5 };
  const touch = (type: string, touches: readonly typeof finger[]) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'touches', { value: touches });
    s.canvas.dispatchEvent(event);
  };
  click(s.button);
  act(() => { touch('touchstart', [finger]); touch('touchend', []); });
  assert.equal(getPhotorealSettings().focus, 'manual');
  assert.ok(Math.abs(getPhotorealSettings().focusDistance - 8) < 1e-6);
  await s.mouse();
  assert.equal(s.ordinary.mock.callCount(), 0);
});
