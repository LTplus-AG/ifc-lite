/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { EMPTY_SOURCE_BYTES, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { cleanup, render, waitFor } from '@/test/render';
import { SceneOverlayRoot } from '@/components/viewport-ui/scene/SceneOverlayRoot';
import { RendererProjectorSource } from '@/components/viewport-ui/scene/renderer-source';
import { ViewportContainer } from '../ViewportContainer';
import { createViewportCameraCallbacks } from '../viewport/viewport-camera-callbacks';
import { CesiumPlacementGizmo } from './CesiumPlacementGizmo';

const conversion: MapConversion = {
  id: 1,
  sourceCRS: 2,
  targetCRS: 3,
  eastings: 121350,
  northings: 487350,
  orthogonalHeight: 2,
  xAxisAbscissa: 1,
  xAxisOrdinate: 0,
  scale: 1,
};
const projected: ProjectedCRS = { id: 3, name: 'EPSG:28992', mapUnitScale: 1 };
const originalState = useViewerStore.getState();
const originalRaf = globalThis.requestAnimationFrame;
const originalCancelRaf = globalThis.cancelAnimationFrame;
const originalResizeObserver = globalThis.ResizeObserver;

afterEach(() => {
  cleanup();
  useViewerStore.setState(originalState, true);
  setGlobalRendererRef({ current: null });
  globalThis.requestAnimationFrame = originalRaf;
  globalThis.cancelAnimationFrame = originalCancelRaf;
  globalThis.ResizeObserver = originalResizeObserver;
});

function installManualRaf() {
  let nextId = 1;
  const queue = new Map<number, FrameRequestCallback>();
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id: number) => {
    queue.delete(id);
  };
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  return {
    pendingCount: () => queue.size,
    flushOne: () => {
      const entries = [...queue.entries()];
      queue.clear();
      for (const [, cb] of entries) cb(16);
    },
  };
}

function make1000mCoordInfo(): CoordinateInfo {
  return {
    originShift: { x: 0, y: 0, z: 0 },
    wasmRtcOffset: { x: 1000, y: 0, z: 0 },
    hasLargeCoordinates: true,
    originalBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
    shiftedBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  };
}

function makeCameraStub(initialX = 0, initialZ = 0) {
  let camX = initialX;
  let camZ = initialZ;
  let tweening = false;
  let zoomExtentCalls: Array<{ min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number }; duration: number }> = [];
  const camera = {
    getPosition: () => ({ x: camX, y: 40, z: camZ + 40 }),
    getTarget: () => ({ x: camX, y: 0, z: camZ }),
    getUp: () => ({ x: 0, y: 1, z: 0 }),
    getRotation: () => ({ azimuth: 0, elevation: 0.6 }),
    getDistance: () => 56,
    getFOV: () => 45,
    getProjectionMode: () => 'perspective' as const,
    getOrthoSize: () => 10,
    isTweening: () => tweening,
    projectToScreen: (pt: { x: number; y: number; z: number }, w: number, h: number) => ({
      x: w / 2 + (pt.x - camX),
      y: h / 2 + (pt.z - camZ),
    }),
    unprojectToRay: (x: number, y: number, w: number, h: number) => ({
      origin: { x: camX + (x - w / 2), y: 100, z: camZ + (y - h / 2) },
      direction: { x: 0, y: -1, z: 0 },
    }),
    zoomExtent: (min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }, duration = 300) => {
      zoomExtentCalls.push({ min, max, duration });
      camX = (min.x + max.x) / 2;
      camZ = (min.z + max.z) / 2;
    },
    getOrbitAnchorBounds: () => null,
  };
  return {
    camera,
    setCamCenter: (x: number, z: number) => { camX = x; camZ = z; },
    setTweening: (v: boolean) => { tweening = v; },
    getZoomExtentCalls: () => zoomExtentCalls,
    clearZoomExtentCalls: () => { zoomExtentCalls = []; },
  };
}

function makeCanvas(width = 800, height = 600): HTMLCanvasElement {
  const el = document.createElement('canvas');
  Object.defineProperty(el, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: height, configurable: true });
  el.width = width;
  el.height = height;
  el.getBoundingClientRect = () => ({
    left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0, toJSON: () => ({}),
  });
  return el;
}

it('ViewportContainer mounts CesiumPlacementGizmo under SceneOverlayRoot so camera motion updates the live rotate handle', async () => {
  const raf = installManualRaf();
  const coordInfo = make1000mCoordInfo();
  const stub = makeCameraStub(0, 0);
  const webgpuCanvas = makeCanvas(800, 600);
  const renderer = {
    getCamera: () => stub.camera,
    getCanvas: () => webgpuCanvas,
    getModelPlacementBounds: () => null,
    getScene: () => ({
      getMeshes: () => [],
      getBatchedMeshes: () => [],
      getInstancedEntityCount: () => 0,
      getInstancedEntityIds: () => [],
      getInstancedEntityBounds: () => null,
      getDirectSnapshotBounds: () => null,
    }),
    gaussianSplats: { getBounds: () => null },
    requestRender: () => {},
  };
  setGlobalRendererRef({ current: renderer as never });

  const baseModel = fixtureModel('m');
  const model = {
    ...baseModel,
    schemaVersion: 'IFC4' as const,
    ifcDataStore: baseModel.ifcDataStore ? { ...baseModel.ifcDataStore, source: EMPTY_SOURCE_BYTES } : null,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: coordInfo },
  };
  useViewerStore.setState({
    ...fixtureModels(model),
    cesiumPlacementEditMode: true,
    cesiumPlacementDraftModelId: 'm',
    cesiumPlacementDraft: {
      eastings: conversion.eastings,
      northings: conversion.northings,
      orthogonalHeight: conversion.orthogonalHeight,
      xAxisAbscissa: 1,
      xAxisOrdinate: 0,
      rotationPivot: { kind: 'center' },
    },
    georefMutations: new Map([['m', { projectedCRS: projected, mapConversion: conversion }]]),
    mutationViews: new Map([['m', new MutablePropertyView(null, 'm')]]),
    editEnabled: true,
    collabRoomId: null,
  });

  const ui = render(<ViewportContainer />);
  setGlobalRendererRef({ current: renderer as never });
  const viewportEl = ui.querySelector('[data-viewport]');
  assert.ok(viewportEl, 'ViewportContainer mounts [data-viewport]');
  viewportEl.append(webgpuCanvas);

  const handle = () => ui.querySelector<HTMLButtonElement>('[aria-label="Drag to rotate the model"]');
  await waitFor(() => {
    setGlobalRendererRef({ current: renderer as never });
    return Boolean(handle());
  }, 'ViewportContainer renders the lazy CesiumPlacementGizmo rotate handle');
  setGlobalRendererRef({ current: renderer as never });
  act(() => { raf.flushOne(); raf.flushOne(); });

  const beforeLeft = Number.parseFloat(handle()!.style.left);
  stub.setCamCenter(120, 0);
  act(() => {
    webgpuCanvas.dispatchEvent(new Event('wheel', { bubbles: true }));
    raf.flushOne();
  });
  const afterLeft = Number.parseFloat(handle()!.style.left);
  assert.equal(beforeLeft - afterLeft, 120,
    'camera motion on the WebGPU canvas must re-project CesiumPlacementGizmo inside ViewportContainer without any draft change');
});

it('RendererProjectorSource prefers the WebGPU renderer canvas over an earlier Cesium canvas and tracks camera tweens without perpetual polling', () => {
  const viewport = document.createElement('div');
  viewport.setAttribute('data-viewport', '');
  const cesiumCanvas = makeCanvas(800, 600);
  const webgpuCanvas = makeCanvas(800, 600);
  const overlayHost = document.createElement('div');
  viewport.append(cesiumCanvas, webgpuCanvas, overlayHost);
  document.body.append(viewport);

  const stub = makeCameraStub(0, 0);
  const renderer = {
    getCamera: () => stub.camera,
    getCanvas: () => webgpuCanvas,
    requestRender: () => {},
  };
  setGlobalRendererRef({ current: renderer as never });

  const resolved: HTMLCanvasElement[] = [];
  const source = new RendererProjectorSource({ current: overlayHost }, (c) => resolved.push(c));
  assert.equal(source.getCanvasSize()?.width, 800);
  assert.deepEqual(resolved, [webgpuCanvas], 'wake listeners bind to interactive WebGPU canvas, not Cesium canvas');

  // First snapshot is dirty; second identical snapshot goes idle (no perpetual loop).
  assert.equal(source.isDirty(), true);
  assert.equal(source.isDirty(), false);

  // Active tween keeps projector dirty even before first pose change, then settles back to idle.
  stub.setTweening(true);
  assert.equal(source.isDirty(), true);
  stub.setTweening(false);
  assert.equal(source.isDirty(), false);

  viewport.remove();
});

it('updates gizmo handles on camera motion alone and frames the 1000m/90deg IFC-origin orbited draft on Fit all without mutating the draft', async () => {
  const raf = installManualRaf();
  const coordInfo = make1000mCoordInfo();
  const stub = makeCameraStub(0, 0);

  const cesiumCanvas = makeCanvas(800, 600);
  const webgpuCanvas = makeCanvas(800, 600);

  const renderer = {
    getCamera: () => stub.camera,
    getCanvas: () => webgpuCanvas,
    getModelPlacementBounds: () => null,
    getScene: () => ({
      getMeshes: () => [],
      getBatchedMeshes: () => [],
      getInstancedEntityCount: () => 0,
      getInstancedEntityIds: () => [],
      getInstancedEntityBounds: () => null,
      getDirectSnapshotBounds: () => null,
    }),
    gaussianSplats: { getBounds: () => null },
    requestRender: () => {},
  };
  setGlobalRendererRef({ current: renderer as never });

  // 1000m offset model rotated 90 deg around IFC origin (Eastings/Northings unchanged -> model orbits to (-1000, -1000) in camera space).
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('m')),
    cesiumPlacementEditMode: true,
    cesiumPlacementDraftModelId: 'm',
    cesiumPlacementDraft: {
      ...conversion,
      xAxisAbscissa: 0,
      xAxisOrdinate: 1,
      rotationPivot: { kind: 'origin' },
    },
    mutationViews: new Map([['m', new MutablePropertyView(null, 'm')]]),
    georefMutations: new Map(),
    editEnabled: true,
    collabRoomId: null,
  });

  const ui = render(
    <div data-viewport="">
      <SceneOverlayRoot>
        <CesiumPlacementGizmo
          modelId="m"
          mapConversion={{ ...conversion, xAxisAbscissa: 0, xAxisOrdinate: 1 }}
          baseMapConversion={conversion}
          projectedCRS={projected}
          coordinateInfo={coordInfo}
          lengthUnitScale={1}
        />
      </SceneOverlayRoot>
    </div>,
  );
  const viewportHost = ui.querySelector('[data-viewport]')!;
  viewportHost.prepend(cesiumCanvas, webgpuCanvas);

  const handle = () => ui.querySelector<HTMLButtonElement>('[aria-label="Drag to rotate the model"]');
  await waitFor(() => Boolean(handle()), 'rotate handle rendered');
  act(() => { raf.flushOne(); raf.flushOne(); });

  // At 1000m/90deg around IFC origin in camera space (baseMapConversion 0 deg),
  // building center moved from (+1000, 0) to (0, +1000N), i.e., viewer delta (-1000, -1000).
  const initialLeft = Number.parseFloat(handle()!.style.left) + 16;
  const initialTop = Number.parseFloat(handle()!.style.top) + 16;
  assert.ok(initialLeft < 0 && initialTop < 0,
    `orbited 1000m/90deg handle must sit in camera-space NW (-x, -z), got (${initialLeft}, ${initialTop})`);

  // 1. Camera motion alone (wheel event on WebGPU canvas, zero draft mutation) updates handle screen position.
  stub.setCamCenter(-400, -400);
  act(() => {
    webgpuCanvas.dispatchEvent(new Event('wheel', { bubbles: true }));
    raf.flushOne();
  });
  const afterWheelLeft = Number.parseFloat(handle()!.style.left) + 16;
  const afterWheelTop = Number.parseFloat(handle()!.style.top) + 16;
  assert.equal(afterWheelLeft - initialLeft, 400, 'handle X tracks camera pan/wheel live');
  assert.equal(afterWheelTop - initialTop, 400, 'handle Y tracks camera pan/wheel live');

  // Projector goes idle when camera stops moving (no perpetual loop).
  act(() => { raf.flushOne(); });
  assert.equal(raf.pendingCount(), 0, 'projector stops scheduling rAF once camera is idle');

  // 2. Fit all frames the orbited (-1000, -1000) draft + gizmo ring WITHOUT mutating the draft, and wakes the idle projector.
  const draftBeforeFit = useViewerStore.getState().cesiumPlacementDraft;
  const callbacks = createViewportCameraCallbacks({
    canvas: webgpuCanvas,
    canvasRef: { current: webgpuCanvas },
    renderer: renderer as never,
    rendererRef: { current: renderer as never },
    geometryRef: { current: [] },
    typeHiddenRef: { current: undefined },
    geometryBoundsRef: { current: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } } },
    hiddenEntitiesRef: { current: new Set() },
    isolatedEntitiesRef: { current: null },
    ifcDataStoreRef: { current: null },
    coordinateInfoRef: { current: coordInfo },
    selectedEntityIdRef: { current: null },
    selectedEntityIdsRef: { current: new Set() },
    clashHighlightColorsRef: { current: null },
    authoringOverlay: {} as never,
    updateCameraRotationRealtime: () => {},
    calculateScale: () => {},
    getPickOptions: () => ({ isStreaming: false, hiddenIds: new Set(), isolatedIds: null }),
  });

  act(() => {
    callbacks.fitAll?.();
  });
  assert.equal(useViewerStore.getState().cesiumPlacementDraft, draftBeforeFit,
    'Fit all must not mutate the active placement draft');
  assert.equal(stub.getZoomExtentCalls().length, 1);
  const fitBox = stub.getZoomExtentCalls()[0];
  const fitCx = (fitBox.min.x + fitBox.max.x) / 2;
  const fitCz = (fitBox.min.z + fitBox.max.z) / 2;
  assert.ok(Math.abs(fitCx - (-1000)) < 1e-6 && Math.abs(fitCz - (-1000)) < 1e-6,
    `Fit all must center on orbited draft (-1000, -1000), got (${fitCx}, ${fitCz})`);
  assert.ok(raf.pendingCount() > 0, 'Fit all wakes idle SceneProjector for camera tween');

  // Flush projector tick -> rotate handle lands cleanly inside the 800x600 canvas!
  act(() => { raf.flushOne(); });
  const recoveredLeft = Number.parseFloat(handle()!.style.left) + 16;
  const recoveredTop = Number.parseFloat(handle()!.style.top) + 16;
  assert.ok(recoveredLeft >= 0 && recoveredLeft <= 800 && recoveredTop >= 0 && recoveredTop <= 600,
    `recovered rotate handle must be inside canvas, got (${recoveredLeft}, ${recoveredTop})`);

  // 3. Cancel / exit edit mode -> Fit all reverts to ordinary un-transformed bounds (including multi-model).
  stub.clearZoomExtentCalls();
  act(() => {
    useViewerStore.getState().setCesiumPlacementEditMode(false);
  });
  act(() => {
    callbacks.fitAll?.();
  });
  assert.equal(stub.getZoomExtentCalls().length, 1);
  const ordinaryBox = stub.getZoomExtentCalls()[0];
  assert.deepEqual(ordinaryBox.min, { x: -5, y: 0, z: -5 }, 'ordinary Fit all preserved after cancel');
  assert.deepEqual(ordinaryBox.max, { x: 5, y: 10, z: 5 }, 'ordinary Fit all preserved after cancel');

  // 4. Multi-model outside edit mode: Fit all frames union of all visible models unchanged.
  stub.clearZoomExtentCalls();
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('m'), fixtureModel('m2')),
    cesiumPlacementEditMode: false,
    cesiumPlacementDraftModelId: null,
    cesiumPlacementDraft: null,
  });
  const multiCallbacks = createViewportCameraCallbacks({
    canvas: webgpuCanvas,
    canvasRef: { current: webgpuCanvas },
    renderer: renderer as never,
    rendererRef: { current: renderer as never },
    geometryRef: { current: [] },
    typeHiddenRef: { current: undefined },
    geometryBoundsRef: { current: { min: { x: -50, y: 0, z: -25 }, max: { x: 80, y: 15, z: 40 } } },
    hiddenEntitiesRef: { current: new Set() },
    isolatedEntitiesRef: { current: null },
    ifcDataStoreRef: { current: null },
    coordinateInfoRef: { current: coordInfo },
    selectedEntityIdRef: { current: null },
    selectedEntityIdsRef: { current: new Set() },
    clashHighlightColorsRef: { current: null },
    authoringOverlay: {} as never,
    updateCameraRotationRealtime: () => {},
    calculateScale: () => {},
    getPickOptions: () => ({ isStreaming: false, hiddenIds: new Set(), isolatedIds: null }),
  });
  act(() => { multiCallbacks.fitAll?.(); });
  assert.equal(stub.getZoomExtentCalls().length, 1);
  assert.deepEqual(stub.getZoomExtentCalls()[0].min, { x: -50, y: 0, z: -25 }, 'multi-model Fit all unchanged');
  assert.deepEqual(stub.getZoomExtentCalls()[0].max, { x: 80, y: 15, z: 40 }, 'multi-model Fit all unchanged');
});
