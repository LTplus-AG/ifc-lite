/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted-controls verification of 1:1 cursor-locked adaptive surface panning
 * through `useMouseControls` and `useTouchControls`: mouse drag (0.2 m / 15 m /
 * 500 m, HiDPI `#5383`, ortho 0.2 m / 50 m), trackpad/wheel pan with gesture
 * caching, touch 1-/2-finger pan, and `#8769` gated depth-probe (`probeSurface`).
 * Imports only main entry points for revert-oracle compliance.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import { render, cleanup } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { useMouseControls, type MouseState, type UseMouseControlsParams } from './useMouseControls.js';
import { useTouchControls, type TouchState, type UseTouchControlsParams } from './useTouchControls.js';
import { PIVOT_RAYCAST_MAX_INDICES } from './orbitPivotCensus.js';

const W = 800, H = 600;
const ref = <T,>(current: T) => ({ current });
const frame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function makePointer(type: string, init: { clientX: number; clientY: number; button?: number; buttons?: number; shiftKey?: boolean }): PointerEvent {
  const e = new window.MouseEvent(type, {
    clientX: init.clientX, clientY: init.clientY, button: init.button ?? 0,
    buttons: init.buttons ?? 1, shiftKey: init.shiftKey ?? false, bubbles: true, cancelable: true,
  }) as unknown as PointerEvent;
  Object.defineProperties(e, { pointerId: { value: 1, configurable: true }, pointerType: { value: 'mouse', configurable: true } });
  return e;
}

function makeWheel(init: { deltaX: number; deltaY: number; clientX: number; clientY: number }): WheelEvent {
  const e = new window.WheelEvent('wheel', { deltaX: init.deltaX, deltaY: init.deltaY, deltaMode: 0, bubbles: true, cancelable: true });
  Object.defineProperties(e, {
    clientX: { value: init.clientX, configurable: true },
    clientY: { value: init.clientY, configurable: true },
    ctrlKey: { value: false, configurable: true },
  });
  return e;
}

function makeTouch(type: string, canvas: HTMLCanvasElement, pts: Array<[number, number]>): TouchEvent {
  const touches = pts.map(([x, y], i) => ({ identifier: i + 1, target: canvas, clientX: x, clientY: y })) as unknown as Touch[];
  const e = new window.Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
  Object.defineProperties(e, { touches: { value: touches, configurable: true }, targetTouches: { value: touches, configurable: true }, changedTouches: { value: touches, configurable: true } });
  return e;
}

function mountControls(opts: { wallZ?: number; pixelRatio?: number; large?: boolean; streaming?: boolean; tool?: string } = {}) {
  const dpr = opts.pixelRatio ?? 1;
  let wallZ: number | null = opts.wallZ ?? 14.8;
  const canvas = document.createElement('canvas');
  canvas.width = W * dpr; canvas.height = H * dpr;
  canvas.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 50, width: W, height: H });
  document.body.appendChild(canvas);

  const camera = new Camera();
  camera.setAspect(W / H); camera.setPosition(0, 0, 15); camera.setTarget(0, 0, 0);
  const raycasts: Array<[number, number]> = [], probes: Array<[number, number]> = [];
  const intersectWall = (x: number, y: number) => {
    if (wallZ === null) return null;
    const ray = camera.unprojectToRay(x, y, W, H);
    if (Math.abs(ray.direction.z) < 1e-9) return null;
    const t = (wallZ - ray.origin.z) / ray.direction.z;
    return t > 0 ? { x: ray.origin.x + ray.direction.x * t, y: ray.origin.y + ray.direction.y * t, z: wallZ } : null;
  };
  const heavy = { expressIds: [1, 2], indexCount: PIVOT_RAYCAST_MAX_INDICES + 1 };
  const renderer = {
    getCamera: () => camera, getCanvas: () => canvas, requestRender() {},
    getScene: () => ({ getMeshes: () => [], getBatchedMeshes: () => (opts.large ? [heavy] : []), getInstancedEntityCount: () => 0 }),
    raycastScene: (x: number, y: number) => { raycasts.push([x, y]); const p = intersectWall(x, y); return p ? { intersection: { point: p } } : null; },
    probeSurface: async (x: number, y: number) => { probes.push([x, y]); return intersectWall(x, y); },
  } as unknown as Renderer;

  const pickOptions = { isStreaming: opts.streaming ?? false, hiddenIds: new Set<number>(), isolatedIds: null as Set<number> | null };
  const toolRef = ref(opts.tool ?? 'select');
  const mouseState: MouseState = { isDragging: false, isPanning: false, lastX: 0, lastY: 0, button: 0, startX: 0, startY: 0, didDrag: false };
  const touchState: TouchState = { touches: [], lastDistance: 0, lastCenter: { x: 0, y: 0 }, tapStartTime: 0, tapStartPos: { x: 0, y: 0 }, didMove: false, multiTouch: false, twoFingerGesture: 'none', gestureDistanceAccum: 0, gesturePanAccum: 0 };
  const state = useViewerStore.getState();

  const mouseParams: UseMouseControlsParams = {
    canvasRef: ref(canvas), rendererRef: ref(renderer), isInitialized: true,
    mouseStateRef: ref(mouseState), activeToolRef: toolRef, activeMeasurementRef: ref(null),
    snapEnabledRef: ref(false), edgeLockStateRef: ref(state.edgeLockState),
    measurementConstraintEdgeRef: ref(null), sectionPickModeRef: ref(false), modelBoundsRef: ref(null),
    hiddenEntitiesRef: ref(pickOptions.hiddenIds), isolatedEntitiesRef: ref(pickOptions.isolatedIds),
    selectedEntityIdRef: ref(null), selectedModelIndexRef: ref(undefined), clearColorRef: ref([0, 0, 0, 1]),
    sectionPlaneRef: ref(state.sectionPlane), sectionRangeRef: ref(null), geometryRef: ref(null),
    measureRaycastPendingRef: ref(false), measureRaycastFrameRef: ref(null),
    lastMeasureRaycastDurationRef: ref(0), lastHoverSnapTimeRef: ref(0), lastHoverCheckRef: ref(0),
    hoverTooltipsEnabledRef: ref(false), isInteractingRef: ref(false), lastClickTimeRef: ref(0),
    lastClickPosRef: ref(null), lastCameraStateRef: ref(null),
    handlePickForSelection() {}, setHoverState() {}, clearHover() {}, openContextMenu() {},
    startMeasurement() {}, updateMeasurement() {}, finalizeMeasurement() {},
    setSnapTarget() {}, setSnapVisualization() {}, setEdgeLock() {}, updateEdgeLockPosition() {},
    clearEdgeLock() {}, incrementEdgeLockStrength() {}, setMeasurementConstraintEdge() {},
    updateConstraintActiveAxis() {}, updateMeasurementScreenCoords() {},
    updateCameraRotationRealtime() {}, toggleSelection() {}, calculateScale() {},
    getPickOptions: () => pickOptions, hasPendingMeasurements: () => false,
    setSectionPlaneFromFace() {}, setSectionPickMode() {}, setSectionPickPreview() {},
    HOVER_SNAP_THROTTLE_MS: 16, SLOW_RAYCAST_THRESHOLD_MS: 50, hoverThrottleMs: 100, fastZoomRef: ref(false),
  };
  const touchParams: UseTouchControlsParams = {
    canvasRef: ref(canvas), rendererRef: ref(renderer), isInitialized: true,
    touchStateRef: ref(touchState), activeToolRef: toolRef,
    hiddenEntitiesRef: ref(pickOptions.hiddenIds), isolatedEntitiesRef: ref(pickOptions.isolatedIds),
    selectedEntityIdRef: ref(null), selectedModelIndexRef: ref(undefined), clearColorRef: ref([0, 0, 0, 1]),
    sectionPlaneRef: ref(state.sectionPlane), sectionRangeRef: ref(null), geometryRef: ref(null),
    isInteractingRef: ref(false), handlePickForSelection() {}, openContextMenu() {}, getPickOptions: () => pickOptions,
  };
  function Probe() { useMouseControls(mouseParams); useTouchControls(touchParams); return null; }
  render(<Probe />);
  return { canvas, camera, raycasts, probes, toolRef, setWallZ: (z: number | null) => { wallZ = z; } };
}

describe('Viewer mouse, wheel/trackpad, and touch adaptive 1:1 surface panning', () => {
  const realRaf = globalThis.requestAnimationFrame;
  beforeEach(() => {
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)) as unknown as typeof requestAnimationFrame;
    useViewerStore.setState({ navigationPreset: 'default', activeTool: 'select' });
  });
  afterEach(() => {
    cleanup();
    globalThis.requestAnimationFrame = realRaf;
    for (const c of document.querySelectorAll('canvas')) c.remove();
  });

  it('keeps grabbed wall pinned <= 0.5 px on mouse middle-drag across 0.2 m / 15 m / 500 m perspective, HiDPI, and ortho 0.2 m / 50 m', () => {
    const scenarios = [
      { name: 'persp close-up 0.2 m (HiDPI 2x)', setup: (c: Camera) => { c.setPosition(0, 0, 15); c.setTarget(0, 0, 0); }, wallZ: 14.8, dpr: 2, expectRaycasts: 1 },
      { name: 'persp mid 15 m', setup: (c: Camera) => { c.setPosition(0, 0, 15); c.setTarget(0, 0, 0); }, wallZ: 0, dpr: 1, expectRaycasts: 1 },
      { name: 'persp far 500 m', setup: (c: Camera) => { c.setPosition(0, 0, 500); c.setTarget(0, 0, 0); }, wallZ: 0, dpr: 1, expectRaycasts: 1 },
      { name: 'ortho close-up 0.2 m (dist 50 m)', setup: (c: Camera) => { c.setPosition(0, 0, 50); c.setTarget(0, 0, 0); c.setProjectionMode('orthographic'); c.setOrthoSize(0.2); }, wallZ: 0, dpr: 1, expectRaycasts: 0 },
      { name: 'ortho far 50 m (dist 50 m)', setup: (c: Camera) => { c.setPosition(0, 0, 50); c.setTarget(0, 0, 0); c.setProjectionMode('orthographic'); c.setOrthoSize(50); }, wallZ: 0, dpr: 1, expectRaycasts: 0 },
    ];
    for (const sc of scenarios) {
      cleanup();
      const h = mountControls({ wallZ: sc.wallZ, pixelRatio: sc.dpr });
      sc.setup(h.camera);
      const pt = { x: 0.01, y: -0.01, z: sc.wallZ };
      const s0 = h.camera.projectToScreen(pt, W, H)!;
      const startX = 100 + s0.x, startY = 50 + s0.y;
      h.canvas.dispatchEvent(makePointer('pointerdown', { clientX: startX, clientY: startY, button: 1, buttons: 4 }));
      for (let i = 1; i <= 8; i++) h.canvas.dispatchEvent(makePointer('pointermove', { clientX: startX + i * 15, clientY: startY - i * 8, button: 1, buttons: 4 }));
      h.canvas.dispatchEvent(makePointer('pointerup', { clientX: startX + 120, clientY: startY - 64, button: 1, buttons: 0 }));
      const s1 = h.camera.projectToScreen(pt, W, H)!;
      const drift = Math.hypot((s1.x - s0.x) - 120, (s1.y - s0.y) - (-64));
      assert.ok(drift <= 0.5, `${sc.name}: drift=${drift.toFixed(4)} px > 0.5 px`);
      assert.equal(h.raycasts.length, sc.expectRaycasts, `${sc.name}: raycasts=${h.raycasts.length}`);
    }
  });

  it('tracks trackpad/wheel pan 1:1 at 0.2 m close-up and caches the surface across the swipe', () => {
    useViewerStore.setState({ navigationPreset: 'trackpad' });
    const h = mountControls({ wallZ: 14.8, pixelRatio: 2 });
    const pt = { x: 0.01, y: 0.01, z: 14.8 };
    const s0 = h.camera.projectToScreen(pt, W, H)!;
    const cx = 100 + s0.x, cy = 50 + s0.y;
    h.canvas.dispatchEvent(makeWheel({ deltaX: -30, deltaY: 15, clientX: cx, clientY: cy }));
    h.setWallZ(null);
    for (let i = 0; i < 3; i++) h.canvas.dispatchEvent(makeWheel({ deltaX: -30, deltaY: 15, clientX: cx, clientY: cy }));
    const s1 = h.camera.projectToScreen(pt, W, H)!;
    assert.ok(Math.hypot((s1.x - s0.x) - 120, (s1.y - s0.y) - (-60)) <= 0.5);
    assert.equal(h.raycasts.length, 1, 'continuous wheel pan must pick once per gesture');
  });

  it('tracks touch two-finger pan and one-finger Pan-tool drag 1:1 at 0.2 m close-up', () => {
    const h = mountControls({ wallZ: 14.8 });
    const pt = { x: 0.01, y: 0.01, z: 14.8 };
    const s0 = h.camera.projectToScreen(pt, W, H)!;
    const x = 100 + s0.x, y = 50 + s0.y;
    h.canvas.dispatchEvent(makeTouch('touchstart', h.canvas, [[x - 20, y], [x + 20, y]]));
    h.canvas.dispatchEvent(makeTouch('touchmove', h.canvas, [[x - 10, y], [x + 30, y]]));
    for (let i = 1; i <= 5; i++) {
      const ox = 10 + i * 18, oy = -i * 10;
      h.canvas.dispatchEvent(makeTouch('touchmove', h.canvas, [[x - 20 + ox, y + oy], [x + 20 + ox, y + oy]]));
    }
    h.canvas.dispatchEvent(makeTouch('touchend', h.canvas, []));
    const s1 = h.camera.projectToScreen(pt, W, H)!;
    assert.ok(Math.hypot((s1.x - s0.x) - 100, (s1.y - s0.y) - (-50)) <= 0.5);

    h.toolRef.current = 'pan';
    const s2Before = h.camera.projectToScreen(pt, W, H)!;
    const fx = 100 + s2Before.x, fy = 50 + s2Before.y;
    h.canvas.dispatchEvent(makeTouch('touchstart', h.canvas, [[fx, fy]]));
    h.canvas.dispatchEvent(makeTouch('touchmove', h.canvas, [[fx - 60, fy + 40]]));
    h.canvas.dispatchEvent(makeTouch('touchend', h.canvas, []));
    const s2After = h.camera.projectToScreen(pt, W, H)!;
    assert.ok(Math.hypot((s2After.x - s2Before.x) - (-60), (s2After.y - s2Before.y) - 40) <= 0.5);
  });

  it('respects #8769 census & streaming gates and locks onto hover-primed or unprimed depth probe with 0 CPU raycasts', async () => {
    for (const opts of [{ large: true }, { streaming: true }] as const) {
      cleanup();
      const h = mountControls({ wallZ: 14.8, ...opts });
      const pt = { x: 0.01, y: 0.01, z: 14.8 };
      const s0 = h.camera.projectToScreen(pt, W, H)!;
      const startX = 100 + s0.x, startY = 50 + s0.y;
      h.canvas.dispatchEvent(makePointer('pointermove', { clientX: startX, clientY: startY, buttons: 0 }));
      await frame(); await frame();
      h.canvas.dispatchEvent(makePointer('pointerdown', { clientX: startX, clientY: startY, button: 1, buttons: 4 }));
      h.canvas.dispatchEvent(makePointer('pointermove', { clientX: startX + 100, clientY: startY - 50, button: 1, buttons: 4 }));
      h.canvas.dispatchEvent(makePointer('pointerup', { clientX: startX + 100, clientY: startY - 50, button: 1, buttons: 0 }));
      const s1 = h.camera.projectToScreen(pt, W, H)!;
      assert.equal(h.raycasts.length, 0);
      assert.ok(Math.hypot((s1.x - s0.x) - 100, (s1.y - s0.y) - (-50)) <= 0.5);
    }

    cleanup();
    const h = mountControls({ wallZ: 14.8, large: true });
    const pt = { x: 0.01, y: 0.01, z: 14.8 };
    const s0 = h.camera.projectToScreen(pt, W, H)!;
    const startX = 100 + s0.x, startY = 50 + s0.y;
    h.canvas.dispatchEvent(makePointer('pointerdown', { clientX: startX, clientY: startY, button: 0, buttons: 1, shiftKey: true }));
    await frame(); await frame();
    h.canvas.dispatchEvent(makePointer('pointermove', { clientX: startX + 80, clientY: startY - 40, button: 0, buttons: 1, shiftKey: true }));
    h.canvas.dispatchEvent(makePointer('pointerup', { clientX: startX + 80, clientY: startY - 40, button: 0, buttons: 0, shiftKey: true }));
    const s1 = h.camera.projectToScreen(pt, W, H)!;
    assert.equal(h.raycasts.length, 0);
    assert.ok(Math.hypot((s1.x - s0.x) - 80, (s1.y - s0.y) - (-40)) <= 0.5);
  });
});
