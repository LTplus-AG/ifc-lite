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

function mountControls(opts: { wallZ?: number; pixelRatio?: number; large?: boolean; streaming?: boolean; tool?: string; firstProbeGate?: Promise<void> } = {}) {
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
    probeSurface: async (x: number, y: number) => {
      const hit = intersectWall(x, y);
      if (probes.length === 0 && opts.firstProbeGate) await opts.firstProbeGate;
      probes.push([x, y]);
      return hit;
    },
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

  it('adopts an async GPU depth probe mid-drag after fast pre-probe mouse/touch pan moves, yet rejects orbit/zoom/end (#13195)', async () => {
    // 1. Fast unprimed mouse drag: moves BEFORE the async GPU probe lands, then upgrades to 1:1 depth without jumping.
    for (const opts of [{ large: true }, { streaming: true }] as const) {
      cleanup();
      const h = mountControls({ wallZ: 14.8, ...opts });
      const startX = 100 + W * 0.5, startY = 50 + H * 0.5;
      h.canvas.dispatchEvent(makePointer('pointerdown', { clientX: startX, clientY: startY, button: 1, buttons: 4 }));
      h.canvas.dispatchEvent(makePointer('pointermove', { clientX: startX + 20, clientY: startY, button: 1, buttons: 4 }));
      const posBeforeResolve = h.camera.getPosition();
      assert.notEqual(posBeforeResolve.x, 0, 'pre-probe move must have panned laterally');
      await frame(); await frame();
      assert.deepEqual(h.camera.getPosition(), posBeforeResolve, 'adopting GPU probe mid-drag must not jump camera');
      const pt = { x: posBeforeResolve.x, y: posBeforeResolve.y, z: 14.8 };
      const sBefore = h.camera.projectToScreen(pt, W, H)!;
      h.canvas.dispatchEvent(makePointer('pointermove', { clientX: startX + 100, clientY: startY - 40, button: 1, buttons: 4 }));
      h.canvas.dispatchEvent(makePointer('pointerup', { clientX: startX + 100, clientY: startY - 40, button: 1, buttons: 0 }));
      const sAfter = h.camera.projectToScreen(pt, W, H)!;
      assert.equal(h.raycasts.length, 0);
      assert.ok(Math.hypot((sAfter.x - sBefore.x) - 80, (sAfter.y - sBefore.y) - (-40)) <= 0.5, 'post-probe moves must track 1:1');
    }

    // 2. Fast unprimed touch 1-finger Pan-tool drag: moves before GPU probe lands, then upgrades to 1:1 depth.
    cleanup();
    const ht = mountControls({ wallZ: 14.8, large: true, tool: 'pan' });
    const tx = 100 + W * 0.5, ty = 50 + H * 0.5;
    ht.canvas.dispatchEvent(makeTouch('touchstart', ht.canvas, [[tx, ty]]));
    ht.canvas.dispatchEvent(makeTouch('touchmove', ht.canvas, [[tx + 20, ty]]));
    const tPosBefore = ht.camera.getPosition();
    assert.notEqual(tPosBefore.x, 0, 'pre-probe touch move must have panned laterally');
    await frame(); await frame();
    assert.deepEqual(ht.camera.getPosition(), tPosBefore, 'adopting GPU probe mid-touch must not jump camera');
    const tPt = { x: tPosBefore.x, y: tPosBefore.y, z: 14.8 };
    const ts0 = ht.camera.projectToScreen(tPt, W, H)!;
    ht.canvas.dispatchEvent(makeTouch('touchmove', ht.canvas, [[tx + 100, ty - 40]]));
    ht.canvas.dispatchEvent(makeTouch('touchend', ht.canvas, []));
    const ts1 = ht.camera.projectToScreen(tPt, W, H)!;
    assert.equal(ht.raycasts.length, 0);
    assert.ok(Math.hypot((ts1.x - ts0.x) - 80, (ts1.y - ts0.y) - (-40)) <= 0.5, 'post-probe touch moves must track 1:1');

    // 3. Non-pan changes (orbit, zoom, pure fastZoom dolly, FOV change, gesture superseded) while probe is in flight must discard it.
    const disruptors: Array<{ name: string; disrupt: (h: ReturnType<typeof mountControls>) => void }> = [
      { name: 'orbit', disrupt: (h) => { h.camera.orbit(15, 0); h.setWallZ(h.camera.getPosition().z - 0.2); } },
      { name: 'zoom', disrupt: (h) => { h.camera.zoom(100); h.setWallZ(h.camera.getPosition().z - 0.2); } },
      { name: 'fastZoom dolly', disrupt: (h) => { h.camera.zoom(100, false, undefined, undefined, undefined, undefined, true); h.setWallZ(h.camera.getPosition().z - 0.2); } },
      { name: 'fov change', disrupt: (h) => { h.camera.setFOV(Math.PI / 3); } },
    ];
    for (const d of disruptors) {
      cleanup();
      const h = mountControls({ wallZ: 14.8, large: true });
      const sx = 100 + W * 0.5, sy = 50 + H * 0.5;
      h.canvas.dispatchEvent(makePointer('pointerdown', { clientX: sx, clientY: sy, button: 1, buttons: 4 }));
      d.disrupt(h);
      await frame(); await frame();
      const p0 = h.camera.getPosition();
      h.canvas.dispatchEvent(makePointer('pointermove', { clientX: sx + 80, clientY: sy, button: 1, buttons: 4 }));
      const p1 = h.camera.getPosition();
      const moved = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
      assert.ok(moved > 0.5, `${d.name}: stale 0.2 m probe must be discarded (moved only ${moved.toFixed(4)} m)`);
    }

    // Gesture end / supersession: drag 1's in-flight probe resolves with a 0.2 m hit AFTER drag 2 begins over empty sky.
    cleanup();
    let releaseProbe1!: () => void;
    const hSup = mountControls({ wallZ: 14.8, large: true, firstProbeGate: new Promise<void>((r) => { releaseProbe1 = r; }) });
    const sx = 100 + W * 0.5, sy = 50 + H * 0.5;
    hSup.canvas.dispatchEvent(makePointer('pointerdown', { clientX: sx, clientY: sy, button: 1, buttons: 4 }));
    await frame(); // rAF starts drag 1's probeSurface while wallZ === 14.8
    hSup.canvas.dispatchEvent(makePointer('pointerup', { clientX: sx, clientY: sy, button: 1, buttons: 0 }));
    hSup.setWallZ(null);
    hSup.canvas.dispatchEvent(makePointer('pointerdown', { clientX: sx + 30, clientY: sy, button: 1, buttons: 4 }));
    releaseProbe1();
    await frame(); await frame();
    const p0 = hSup.camera.getPosition();
    hSup.canvas.dispatchEvent(makePointer('pointermove', { clientX: sx + 110, clientY: sy, button: 1, buttons: 4 }));
    const p1 = hSup.camera.getPosition();
    assert.ok(Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z) > 0.5, 'drag 2 over sky must not inherit ended drag 1 probe');

    // At 900 Mm georeferenced origin, a pure lateral pan adopts the probe while a 0.2 m dolly rejects it (#13195).
    cleanup();
    const hGeoLat = mountControls({ wallZ: 14.8, large: true });
    hGeoLat.camera.setPosition(900_000_000, 0, 15); hGeoLat.camera.setTarget(900_000_000, 0, 0);
    hGeoLat.canvas.dispatchEvent(makePointer('pointerdown', { clientX: sx, clientY: sy, button: 1, buttons: 4 }));
    hGeoLat.canvas.dispatchEvent(makePointer('pointermove', { clientX: sx + 20, clientY: sy, button: 1, buttons: 4 }));
    await frame(); await frame();
    const gLat0 = hGeoLat.camera.getPosition();
    hGeoLat.canvas.dispatchEvent(makePointer('pointermove', { clientX: sx + 100, clientY: sy, button: 1, buttons: 4 }));
    const latDx = Math.abs(hGeoLat.camera.getPosition().x - gLat0.x);
    assert.ok(latDx > 0.005 && latDx < 0.1, `pure lateral pan at 900 Mm must adopt 0.2 m probe (dx=${latDx.toFixed(4)} m)`);
    cleanup();
    const hGeoDolly = mountControls({ wallZ: 14.8, large: true });
    hGeoDolly.camera.setPosition(900_000_000, 0, 15); hGeoDolly.camera.setTarget(900_000_000, 0, 0);
    hGeoDolly.canvas.dispatchEvent(makePointer('pointerdown', { clientX: sx, clientY: sy, button: 1, buttons: 4 }));
    hGeoDolly.camera.setPosition(900_000_000, 0, 15.2); hGeoDolly.camera.setTarget(900_000_000, 0, 0.2); hGeoDolly.setWallZ(15.0);
    await frame(); await frame();
    const g0 = hGeoDolly.camera.getPosition();
    hGeoDolly.canvas.dispatchEvent(makePointer('pointermove', { clientX: sx + 80, clientY: sy, button: 1, buttons: 4 }));
    assert.ok(Math.abs(hGeoDolly.camera.getPosition().x - g0.x) > 0.5, '0.2 m dolly at 900 Mm must reject stale probe');
  });
});
