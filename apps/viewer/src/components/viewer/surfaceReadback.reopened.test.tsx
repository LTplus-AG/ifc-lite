/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: non-Measure CPU raycast interactions (Section Pick Face hover/click,
 * Annotate pin, Walk-from-point, Appearance face pick, modeling/Space Sketch
 * mesh snap, and Reposition pick-point) read reopened OPFS flat shapes on
 * demand with fresh-load hit identity parity, preserve zero eager reads on
 * reopen, release cached meshes when the tool ends, and refuse corrupt/displaced
 * copies without falling through to geometry behind.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { cleanup, render } from '@/test/render';
import type { MeshData } from '@ifc-lite/geometry';
import { Camera, RaycastEngine, type Renderer } from '@ifc-lite/renderer';
import { beginCommandRuntime, endCommandRuntime } from '@/lib/commands/modeling/runtime';
import type { CommandContext, ModelingCommand, Workplane } from '@/lib/commands/modeling/types';
import { useRef } from 'react';
import { displayedTranslation, emptyPlacementState, type PlacementAnchor } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { storedMeasureFeeder } from '@/lib/geometry-backing/stored-measure-readback';
import type { SnapResult } from '@/lib/snap/types';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore, type SectionPlane } from '@/store';
import { getDefaultEdgeLockState } from '@/store/slices/measurementSlice';
import { disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, wall } from '@/test/reopened-model-fixture';
import { fixtureModel } from '@/test/store-fixture';
import { projectToCssScreen } from '@/utils/projectScreen';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { registerViewportFacePicker } from './appearance/face-mask/viewport-face-picker.js';
import { routeCommandPointer } from './commandPointer.js';
import { createCommandPressController } from './commandPress.js';
import { measureReadbacksIdle } from './measureReadbackGate.js';
import type { MouseHandlerContext } from './mouseHandlerTypes.js';
import { useRepositionPicking, type PickRole } from './reposition/useRepositionPicking.js';
import { createSectionPickHoverController } from './sectionPickHover.js';
import { handleSelectionClick } from './selectionHandlers.js';
import { pickSectionFaceAt, runToolAt } from './toolTap.js';
import { useTouchControls, type TouchState } from './useTouchControls.js';
import { armWalkStartPick, disarmWalkStartPick, takeWalkStart } from './walk/walkStart.js';

function makeCanvas(width = 800, height = 600): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: height });
  canvas.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}),
  });
  return canvas;
}

function wireRaycastRenderer(
  pos: [number, number, number],
  target: [number, number, number],
): { renderer: Renderer; camera: Camera; canvas: HTMLCanvasElement; engine: RaycastEngine } {
  const base = getGlobalRenderer();
  assert.ok(base, 'fixture installed a global renderer');
  const canvas = makeCanvas(800, 600);
  const camera = new Camera();
  camera.setAspect(800 / 600);
  camera.setPosition(pos[0], pos[1], pos[2]);
  camera.setTarget(target[0], target[1], target[2]);
  camera.setUp(0, 1, 0);
  const scene = base.getScene();
  const engine = new RaycastEngine(camera, scene, canvas);
  const renderer: Renderer = Object.assign(base, {
    getCamera: () => camera,
    getCanvas: () => canvas,
    getPickGeometryRevision: () => ('getPickGeometryRevision' in scene && typeof scene.getPickGeometryRevision === 'function' ? scene.getPickGeometryRevision() : 0),
    getPickClipRevision: () => 0,
    raycastScene: (...args: Parameters<RaycastEngine['raycastScene']>) => engine.raycastScene(...args),
    raycastSceneMagnetic: (...args: Parameters<RaycastEngine['raycastSceneMagnetic']>) => engine.raycastSceneMagnetic(...args),
    setReadbackRaycastMeshes: (...args: Parameters<RaycastEngine['setReadbackMeshes']>) => engine.setReadbackMeshes(...args),
    hasActiveClipping: () => false,
  });
  return { renderer, camera, canvas, engine };
}

function makeToolContext(
  renderer: Renderer,
  camera: Camera,
  canvas: HTMLCanvasElement,
  tool: string,
  sectionPickMode = false,
): {
  ctx: MouseHandlerContext;
  sectionPlanes: Array<{ normal: [number, number, number]; point: [number, number, number] }>;
  sectionDisarmed: number[];
  snapped: Array<unknown>;
} {
  const sectionPlanes: Array<{ normal: [number, number, number]; point: [number, number, number] }> = [];
  const sectionDisarmed: number[] = [];
  const snapped: Array<unknown> = [];
  const hiddenIds = new Set<number>();
  const ctx = {
    canvas,
    renderer,
    camera,
    activeToolRef: { current: tool },
    sectionPickModeRef: { current: sectionPickMode },
    snapEnabledRef: { current: true },
    edgeLockStateRef: { current: getDefaultEdgeLockState() },
    hiddenEntitiesRef: { current: hiddenIds },
    isolatedEntitiesRef: { current: null },
    lastClickTimeRef: { current: 0 },
    lastClickPosRef: { current: null },
    lastHoverSnapTimeRef: { current: 0 },
    lastCameraStateRef: { current: null },
    measureRaycastFrameRef: { current: null },
    measureRaycastPendingRef: { current: false },
    HOVER_SNAP_THROTTLE_MS: 0,
    getPickOptions: () => ({ hiddenIds, isolatedIds: undefined }),
    setSnapTarget: (target: unknown) => { snapped.push(target); },
    setSnapVisualization: () => {},
    setEdgeLock: () => {},
    clearEdgeLock: () => {},
    setSectionPlaneFromFace: (normal: [number, number, number], point: [number, number, number]) => {
      sectionPlanes.push({ normal, point });
      useViewerStore.setState({ sectionPickMode: false });
      ctx.sectionPickModeRef!.current = false;
    },
    setSectionPickMode: (enabled: boolean) => {
      if (!enabled) sectionDisarmed.push(1);
      useViewerStore.setState({ sectionPickMode: enabled });
      ctx.sectionPickModeRef!.current = enabled;
    },
    mouseState: { isDragging: false, didDrag: false, startX: 0, startY: 0 },
  } as unknown as MouseHandlerContext;
  return { ctx, sectionPlanes, sectionDisarmed, snapped };
}

async function settleReadback(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  await measureReadbacksIdle();
}

async function waitFor<T>(read: () => T | null | undefined, timeoutMs = 1000): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value != null) return value;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  return read() ?? null;
}

function spyOpfsMeshReads(): { count: () => number } {
  const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
  assert.ok(store, 'reopened model has dataStore');
  const backing = getOpfsAnalysisBacking(store);
  assert.ok(backing, 'reopened model has OPFS backing');
  let reads = 0;
  setOpfsAnalysisBacking(store, {
    ...backing,
    async readMeshes() {
      reads++;
      return backing.readMeshes();
    },
  });
  return { count: () => reads };
}

function wallInFrontOf(expressId: number, x: number, zOffset: number): MeshData {
  const base = wall(expressId, x, [1, 0.5, 0, 1]);
  const positions = base.positions.slice();
  for (let i = 2; i < positions.length; i += 3) positions[i] += zOffset;
  return {
    ...base,
    positions,
    geometryAabb: { min: [x, 0, zOffset], max: [x + 1, 1, 1 + zOffset] },
  };
}

function verticalSectionWorkplane(): Workplane {
  return {
    modelId: MODEL,
    spec: { kind: 'section', planeId: 'space-envelope' },
    plane: { origin: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
    localToRender: ([u, v, depth]) => [u, v, 1 + depth],
    renderToLocal: ([x, y, z]) => [x, y, z - 1],
    intersectRay(ray) {
      if (Math.abs(ray.direction[2]) < 1e-9) return null;
      const t = (1 - ray.origin[2]) / ray.direction[2];
      if (t < 0 || !Number.isFinite(t)) return null;
      const render: [number, number, number] = [
        ray.origin[0] + ray.direction[0] * t,
        ray.origin[1] + ray.direction[1] * t,
        1,
      ];
      return { render, local: [render[0], render[1]] };
    },
  };
}

function makeSpaceSketchCommand(onMove: (snap: SnapResult) => void, onDown: (snap: SnapResult) => void): ModelingCommand<unknown> {
  return {
    id: 'space.envelope',
    labelKey: 'modelingCommand.closeAria',
    hud: {},
    workplane: () => verticalSectionWorkplane(),
    snap: { radiusPx: 12, tiers: [['endpoint', 'vertex'], ['midpoint', 'intersection'], ['edge'], ['face']], sources: ['mesh'], hysteresisPx: 3 },
    init: () => 0,
    pointerMove(g: unknown, s: SnapResult) { onMove(s); return Number(g) + 1; },
    pointerDown(g: unknown, s: SnapResult) { onDown(s); return Number(g) + 1; },
    validate: () => ({ ok: true }),
    commit: () => ({ modelId: MODEL, created: [], deleted: [], remesh: [] }),
    cancel: () => 'exit',
  };
}

describe('#14770 non-Measure CPU raycast on reopened flat shapes', () => {
  before(() => { installBrowser(); });
  after(() => { restoreBrowser(); });

  beforeEach(() => {
    disarmWalkStartPick();
    endCommandRuntime();
    useViewerStore.setState({
      workspaceMode: 'view',
      session: null,
      editEnabled: false,
      activeTool: 'select',
      sectionPickMode: false,
      sectionPickPreview: null,
      repositionPicking: false,
      draft: null,
      modelPlacement: emptyPlacementState(),
    });
  });

  afterEach(() => {
    cleanup();
    disarmWalkStartPick();
    endCommandRuntime();
  });

  it('#14770 preserves zero eager OPFS reads on reopen and matches fresh-load hit identity for Section face-pick, Annotate pin, and Walk-from-point', async () => {
    const captureFresh = async () => {
      await firstOpening([]);
      const { renderer, camera, canvas } = wireRaycastRenderer([0.5, 0.5, 5], [0.5, 0.5, 0.5]);
      const screen = projectToCssScreen(camera, canvas, { x: 0.5, y: 0.5, z: 1 });
      assert.ok(screen, 'Wall 1 front face projects on screen');

      // 1. Section Pick Face hover + click
      useViewerStore.setState({ activeTool: 'section', sectionPickMode: true });
      const previews: Array<{ normal: [number, number, number]; point: [number, number, number]; faceKey: string } | null> = [];
      const hoverCtrl = createSectionPickHoverController({
        renderer,
        hiddenEntitiesRef: { current: new Set() },
        isolatedEntitiesRef: { current: null },
        setSectionPickPreview: (p) => { previews.push(p); },
      });
      hoverCtrl.handleHover({ clientX: screen.x, clientY: screen.y } as MouseEvent, screen.x, screen.y);
      await new Promise((r) => setTimeout(r, 240));
      hoverCtrl.dispose();
      const hoverPreview = previews.find((p) => p !== null) ?? null;

      const sec = makeToolContext(renderer, camera, canvas, 'section', true);
      pickSectionFaceAt(sec.ctx, screen.x, screen.y);

      // 2. Annotate pin
      useViewerStore.setState({ activeTool: 'annotate', draft: null });
      const ann = makeToolContext(renderer, camera, canvas, 'annotate');
      runToolAt(ann.ctx, 'annotate', screen.x, screen.y, () => {});
      const draft = useViewerStore.getState().draft;

      // 3. Walk-from-point
      armWalkStartPick();
      const walkCtx = makeToolContext(renderer, camera, canvas, 'select');
      runToolAt(walkCtx.ctx, 'select', screen.x, screen.y, () => {});
      const walkStart = takeWalkStart();

      return { hoverPreview, sectionPlane: sec.sectionPlanes[0] ?? null, draft, walkStart };
    };

    const fresh = await captureFresh();
    assert.ok(fresh.hoverPreview, 'fresh section hover hits Wall 1');
    assert.ok(fresh.hoverPreview.faceKey.startsWith('1:'), 'fresh section hover hits Wall 1');
    assert.ok(fresh.sectionPlane, 'fresh section face-pick places plane on Wall 1');
    assert.ok(fresh.draft, 'fresh annotate pin creates draft');
    assert.equal(fresh.draft.entityExpressId, 1, 'fresh annotate pin anchors to Wall 1');
    assert.equal(fresh.draft.modelId, MODEL);
    assert.ok(fresh.walkStart, 'fresh walk-from-point resolves on Wall 1');

    // Reopen from OPFS — must do ZERO eager OPFS flat-mesh reads.
    await reopen();
    const readSpy = spyOpfsMeshReads();
    assert.equal(readSpy.count(), 0, 'reopen performs zero eager OPFS flat-mesh reads');
    assert.equal(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.length, 0);

    const { renderer, camera, canvas } = wireRaycastRenderer([0.5, 0.5, 5], [0.5, 0.5, 0.5]);
    const screen = projectToCssScreen(camera, canvas, { x: 0.5, y: 0.5, z: 1 });
    assert.ok(screen);
    assert.equal(readSpy.count(), 0, 'Select mode before any raycast tool triggers zero OPFS reads');

    // 1. Section Pick Face hover + click on reopened model
    useViewerStore.setState({ activeTool: 'section', sectionPickMode: true });
    const previews: Array<{ normal: [number, number, number]; point: [number, number, number]; faceKey: string } | null> = [];
    const hoverCtrl = createSectionPickHoverController({
      renderer,
      hiddenEntitiesRef: { current: new Set() },
      isolatedEntitiesRef: { current: null },
      setSectionPickPreview: (p) => { previews.push(p); },
    });
    hoverCtrl.handleHover({ clientX: screen.x, clientY: screen.y } as MouseEvent, screen.x, screen.y);
    const reopenedHover = await waitFor(() => previews.find((p) => p !== null) ?? null, 1000);
    hoverCtrl.dispose();
    assert.ok(reopenedHover, 'reopened section pick hover must hit flat Wall 1');
    assert.equal(reopenedHover.faceKey.split(':')[0], fresh.hoverPreview.faceKey.split(':')[0], 'same hit entity id');
    assert.ok(Math.abs(reopenedHover.point[2] - fresh.hoverPreview.point[2]) < 1e-4, 'same hit Z coordinate');

    const sec = makeToolContext(renderer, camera, canvas, 'section', true);
    pickSectionFaceAt(sec.ctx, screen.x, screen.y);
    await settleReadback();
    assert.equal(sec.sectionDisarmed.length, 0, 'reopened section face-pick must not disarm on flat Wall 1');
    assert.equal(sec.sectionPlanes.length, 1, 'reopened section face-pick places plane on Wall 1');
    assert.deepEqual(
      sec.sectionPlanes[0].normal.map((n) => Math.round(n)),
      fresh.sectionPlane.normal.map((n) => Math.round(n)),
    );
    assert.ok(Math.abs(sec.sectionPlanes[0].point[2] - fresh.sectionPlane.point[2]) < 1e-4);

    // 2. Annotate pin on reopened model
    useViewerStore.setState({ activeTool: 'annotate', draft: null });
    const ann = makeToolContext(renderer, camera, canvas, 'annotate');
    runToolAt(ann.ctx, 'annotate', screen.x, screen.y, () => {});
    await settleReadback();
    const reopenedDraft = useViewerStore.getState().draft;
    assert.equal(reopenedDraft?.entityExpressId, fresh.draft?.entityExpressId, 'reopened annotate pin hits Wall 1');
    assert.equal(reopenedDraft?.modelId, fresh.draft?.modelId);
    assert.ok(Math.abs((reopenedDraft?.position.z ?? 0) - fresh.draft!.position.z) < 1e-4);

    // 3. Walk-from-point on reopened model
    armWalkStartPick();
    const walkCtx = makeToolContext(renderer, camera, canvas, 'select');
    runToolAt(walkCtx.ctx, 'select', screen.x, screen.y, () => {});
    await settleReadback();
    const reopenedWalk = takeWalkStart();
    assert.ok(reopenedWalk, 'reopened walk-from-point hits flat Wall 1');
    assert.ok(Math.abs(reopenedWalk.point.z - fresh.walkStart.point.z) < 1e-4);
    assert.equal(useViewerStore.getState().activeTool, 'walk');

    // Leaving tools retains zero flat meshes in store
    assert.equal(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.length, 0, 'flat meshes stay out of store');
    assert.ok(readSpy.count() >= 1, 'stored flat meshes were read on demand');
  });

  it('#14770 modeling / space-envelope mesh snap via routeCommandPointer matches fresh-load hit identity on reopened flat shapes', async () => {
    const runCommandSnap = async (reopened: boolean) => {
      if (reopened) await reopen();
      else await firstOpening([]);
      const { renderer, camera, canvas } = wireRaycastRenderer([0.5, 0.5, 5], [0.5, 0.5, 0.5]);
      const target = projectToCssScreen(camera, canvas, { x: 0.25, y: 0.5, z: 1 });
      assert.ok(target, 'Wall 1 front face projects on screen');

      useViewerStore.getState().enterModelWorkspace({ modelId: MODEL });
      useViewerStore.setState((s) => ({
        session: s.session ? { ...s.session, activeCommandId: 'space.envelope' } : s.session,
        activeTool: 'command',
      }));
      const moves: SnapResult[] = [];
      const downs: SnapResult[] = [];
      const cmd = makeSpaceSketchCommand((s) => moves.push(s), (s) => downs.push(s));
      const cmdCtx: CommandContext = {
        modelId: MODEL,
        storeyId: null,
        workplane: verticalSectionWorkplane(),
        get: useViewerStore.getState,
      };
      beginCommandRuntime(cmd, cmdCtx, useViewerStore, { onPhase() {}, onExit() {} });
      const { ctx } = makeToolContext(renderer, camera, canvas, 'command');
      routeCommandPointer(ctx, 'down', target.x, target.y, { shiftKey: false, altKey: false, detail: 1 });
      if (reopened) await settleReadback();
      endCommandRuntime();
      useViewerStore.setState({ workspaceMode: 'view', session: null, editEnabled: false, activeTool: 'select' });
      return downs[0] ?? null;
    };

    const freshSnap = await runCommandSnap(false);
    assert.ok(freshSnap, 'fresh modeling snap exists');
    assert.ok(freshSnap.render, 'fresh modeling snap has render point');
    assert.equal(freshSnap.winner?.entity?.expressId, 1, 'fresh modeling snap hits Wall 1');

    const reopenedSnap = await runCommandSnap(true);
    assert.ok(reopenedSnap, 'reopened modeling snap exists');
    assert.ok(reopenedSnap.render, 'reopened modeling snap has render point');
    assert.equal(reopenedSnap.winner?.entity?.expressId, 1, 'reopened modeling snap hits Wall 1');
    assert.ok(Math.abs(reopenedSnap.render[0] - freshSnap.render[0]) < 1e-4);
    assert.ok(Math.abs(reopenedSnap.render[1] - freshSnap.render[1]) < 1e-4);
  });

  it('#14770 mounted useRepositionPicking picks reopened flat wall with fresh-load parity', async () => {
    const runMountedReposition = async (reopened: boolean) => {
      if (reopened) await reopen();
      else await firstOpening([]);
      const { renderer, camera, canvas } = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
      const screen = projectToCssScreen(camera, canvas, { x: 20.5, y: 0.5, z: 1 });
      assert.ok(screen);

      useViewerStore.getState().openReposition([MODEL]);
      const errors: string[] = [];
      const finished: Array<PickRole> = [];
      const captured: PlacementAnchor[] = [];
      function Harness() {
        useRepositionPicking(
          'source',
          (next) => { finished.push(next); },
          (msg) => { errors.push(msg); },
          '',
          (_role, anchor) => { captured.push(anchor); return null; },
        );
        return null;
      }
      render(<Harness />);
      canvas.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: screen.x, clientY: screen.y, bubbles: true }));
      canvas.dispatchEvent(new MouseEvent('click', { button: 0, clientX: screen.x, clientY: screen.y, bubbles: true }));
      if (reopened) await settleReadback();
      cleanup();
      useViewerStore.getState().closeReposition();
      if (reopened) {
        assert.equal(storedMeasureFeeder(renderer).isInstalled(), false, 'leaving reposition drops cached readback meshes');
      }
      return { anchor: captured[0] ?? null, errors, finished };
    };

    const fresh = await runMountedReposition(false);
    assert.equal(fresh.errors.length, 0, 'fresh reposition pick has no error');
    assert.equal(fresh.anchor?.modelId, MODEL, 'fresh reposition pick lands on MODEL');

    const reopened = await runMountedReposition(true);
    assert.equal(reopened.errors.length, 0, `reopened reposition pick should not fail: ${reopened.errors.join('; ')}`);
    assert.equal(reopened.anchor?.modelId, MODEL, 'reopened reposition pick lands on MODEL');
    assert.equal(reopened.finished.length, 1, 'reopened click finished after deferred pointerdown readback');
    assert.ok(
      Math.abs(reopened.anchor!.point[0] - fresh.anchor!.point[0]) < 1e-4
      && Math.abs(reopened.anchor!.point[1] - fresh.anchor!.point[1]) < 1e-4
      && Math.abs(reopened.anchor!.point[2] - fresh.anchor!.point[2]) < 1e-4,
      `reopened anchor ${JSON.stringify(reopened.anchor)} must match fresh ${JSON.stringify(fresh.anchor)}`,
    );
  });

  it('#14770 appearance-face pick hits reopened flat wall via handleSelectionClick', async () => {
    const runFacePick = async (reopened: boolean) => {
      if (reopened) await reopen();
      else await firstOpening([]);
      const { renderer, camera, canvas } = wireRaycastRenderer([0.5, 0.5, 5], [0.5, 0.5, 0.5]);
      const screen = projectToCssScreen(camera, canvas, { x: 0.5, y: 0.5, z: 1 });
      assert.ok(screen);
      for (const item of getToasts()) dismiss(item.id);
      const beforeCount = getToasts().length;
      const unregister = registerViewportFacePicker({
        globalId: 999,
        modelIndex: 0,
        geometryItemIds: new Set([42]),
        triangleCount: 12,
        canPick: () => true,
        onToggle: () => {},
      });
      try {
        useViewerStore.setState({ activeTool: 'appearance-face' });
        const { ctx } = makeToolContext(renderer, camera, canvas, 'appearance-face');
        await handleSelectionClick(ctx, { clientX: screen.x, clientY: screen.y, button: 0 } as MouseEvent);
        if (reopened) await settleReadback();
      } finally {
        unregister();
      }
      const added = getToasts().slice(beforeCount);
      return added.at(-1)?.message ?? null;
    };

    const freshMessage = await runFacePick(false);
    assert.ok(freshMessage, 'fresh appearance-face click reports different-surface hit on Wall 1');
    const reopenedMessage = await runFacePick(true);
    assert.equal(reopenedMessage, freshMessage, 'reopened appearance-face click hits Wall 1 (different-surface) instead of missing');
  });

  it('#14770 corrupt OPFS copy refuses Annotate and Section face-pick without falling through to instanced wall behind', async () => {
    // Flat Wall 2 sits at z ∈ [2, 3] directly in front of instanced Wall 3 at z ∈ [0, 1].
    await firstOpening(OCCURRENCES, [wallInFrontOf(2, 0, 2)]);
    await reopen();
    // Corrupt stored flat geometry so OPFS readback fails.
    disk.files.set('cpu.bin', new ArrayBuffer(16));

    const { renderer, camera, canvas } = wireRaycastRenderer([0.5, 0.5, 6], [0.5, 0.5, 1]);
    const screen = projectToCssScreen(camera, canvas, { x: 0.5, y: 0.5, z: 3 });
    assert.ok(screen);

    useViewerStore.setState({ activeTool: 'annotate', draft: null });
    const ann = makeToolContext(renderer, camera, canvas, 'annotate');
    runToolAt(ann.ctx, 'annotate', screen.x, screen.y, () => {});
    await settleReadback();
    assert.equal(useViewerStore.getState().draft, null, 'must not anchor pin to instanced Wall 3 behind corrupt flat Wall 2');

    useViewerStore.setState({ activeTool: 'section', sectionPickMode: true });
    const sec = makeToolContext(renderer, camera, canvas, 'section', true);
    pickSectionFaceAt(sec.ctx, screen.x, screen.y);
    await settleReadback();
    assert.equal(sec.sectionPlanes.length, 0, 'must not place section plane on instanced Wall 3 behind corrupt flat Wall 2');
  });

  it('#14770 touch appearance-face tap via mounted useTouchControls hits reopened flat wall and refuses corrupt copy', async () => {
    const dispatchTouchTap = (canvas: HTMLCanvasElement, x: number, y: number) => {
      const touch = { identifier: 1, target: canvas, clientX: x, clientY: y } as unknown as Touch;
      const start = new Event('touchstart', { bubbles: true, cancelable: true });
      Object.defineProperty(start, 'touches', { value: [touch] });
      Object.defineProperty(start, 'changedTouches', { value: [touch] });
      canvas.dispatchEvent(start);
      const end = new Event('touchend', { bubbles: true, cancelable: true });
      Object.defineProperty(end, 'touches', { value: [] });
      Object.defineProperty(end, 'changedTouches', { value: [touch] });
      canvas.dispatchEvent(end);
    };

    const runTouchFacePick = async (reopened: boolean, corrupt = false) => {
      if (reopened) {
        if (corrupt) {
          await firstOpening(OCCURRENCES, [wallInFrontOf(2, 0, 2)]);
          await reopen();
          disk.files.set('cpu.bin', new ArrayBuffer(16));
        } else {
          await reopen();
        }
      } else {
        await firstOpening([]);
      }
      const { renderer, camera, canvas } = corrupt
        ? wireRaycastRenderer([0.5, 0.5, 6], [0.5, 0.5, 1])
        : wireRaycastRenderer([0.5, 0.5, 5], [0.5, 0.5, 0.5]);
      const screen = projectToCssScreen(camera, canvas, corrupt ? { x: 0.5, y: 0.5, z: 3 } : { x: 0.5, y: 0.5, z: 1 });
      assert.ok(screen);
      for (const item of getToasts()) dismiss(item.id);
      const beforeCount = getToasts().length;
      const unregister = registerViewportFacePicker({
        globalId: 999,
        modelIndex: 0,
        geometryItemIds: new Set([42]),
        triangleCount: 12,
        canPick: () => true,
        onToggle: () => {},
      });
      function TouchHarness() {
        const canvasRef = useRef<HTMLCanvasElement | null>(canvas);
        const rendererRef = useRef<Renderer | null>(renderer);
        const touchStateRef = useRef<TouchState>({
          touches: [],
          lastDistance: 0,
          lastCenter: { x: 0, y: 0 },
          tapStartTime: 0,
          tapStartPos: { x: 0, y: 0 },
          didMove: false,
          multiTouch: false,
          tapStartedHeld: false,
          twoFingerGesture: 'none',
          gestureDistanceAccum: 0,
          gesturePanAccum: 0,
        });
        const activeToolRef = useRef('appearance-face');
        const hiddenEntitiesRef = useRef(new Set<number>());
        const isolatedEntitiesRef = useRef<Set<number> | null>(null);
        const selectedEntityIdRef = useRef<number | null>(null);
        const selectedModelIndexRef = useRef<number | undefined>(undefined);
        const clearColorRef = useRef<[number, number, number, number]>([0, 0, 0, 1]);
        const sectionPlaneRef = useRef<SectionPlane>(useViewerStore.getState().sectionPlane);
        const sectionRangeRef = useRef<{ min: number; max: number } | null>(null);
        const geometryRef = useRef<MeshData[] | null>(null);
        const isInteractingRef = useRef(false);
        useTouchControls({
          canvasRef,
          rendererRef,
          isInitialized: true,
          touchStateRef,
          activeToolRef,
          hiddenEntitiesRef,
          isolatedEntitiesRef,
          selectedEntityIdRef,
          selectedModelIndexRef,
          clearColorRef,
          sectionPlaneRef,
          sectionRangeRef,
          geometryRef,
          isInteractingRef,
          handlePickForSelection: () => {},
          openContextMenu: () => {},
          getPickOptions: () => ({ isStreaming: false, hiddenIds: hiddenEntitiesRef.current, isolatedIds: isolatedEntitiesRef.current }),
        });
        return null;
      }
      try {
        useViewerStore.setState({ activeTool: 'appearance-face' });
        render(<TouchHarness />);
        dispatchTouchTap(canvas, screen.x, screen.y);
        if (reopened) await settleReadback();
      } finally {
        cleanup();
        unregister();
      }
      const added = getToasts().slice(beforeCount);
      return added.at(-1)?.message ?? null;
    };

    const freshMessage = await runTouchFacePick(false);
    assert.ok(freshMessage, 'fresh touch appearance-face tap reports different-surface hit on Wall 1');
    const reopenedMessage = await runTouchFacePick(true);
    assert.equal(reopenedMessage, freshMessage, 'reopened touch appearance-face tap hits Wall 1 instead of missing');
    const corruptMessage = await runTouchFacePick(true, true);
    assert.equal(corruptMessage, null, 'corrupt OPFS copy refuses touch appearance-face tap without falling through to instanced Wall 3');
  });

  it('#14770 mounted useRepositionPicking target click succeeds while a hover OPFS read is in flight', async () => {
    await firstOpening([]);
    const scene = await reopen();
    const annexId = 'annex';
    const models = new Map(useViewerStore.getState().models);
    models.set(annexId, {
      ...fixtureModel(annexId, { idOffset: 1000 }),
      maxExpressId: 1,
      geometryResult: { meshes: [wall(1001, -50, [0, 1, 0, 1])] },
    } as typeof models extends Map<string, infer V> ? V : never);
    useViewerStore.setState({ models });

    const { camera, canvas } = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const hoverScreen = projectToCssScreen(camera, canvas, { x: 20.2, y: 0.5, z: 1 });
    const clickScreen = projectToCssScreen(camera, canvas, { x: 20.8, y: 0.5, z: 1 });
    assert.ok(hoverScreen && clickScreen);

    // Sync modelPlacement into scene.setModelTranslation just like useModelPlacementSync does,
    // so an uncanceled hover updateAnchor would bump pickGeometryRevision and drop the queued click.
    const unsubPlacement = useViewerStore.subscribe((state, prev) => {
      if (state.modelPlacement === prev.modelPlacement) return;
      scene.setModelTranslation(1, toRenderTranslation(displayedTranslation(state.modelPlacement, annexId)));
    });

    // Gate the OPFS read so the hover read stays in flight when pointerdown/click arrive.
    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
    let startedRead!: () => void;
    const readStarted = new Promise<void>((resolve) => { startedRead = resolve; });
    setOpfsAnalysisBacking(store, {
      ...backing,
      async readMeshes() {
        startedRead();
        await readGate;
        return backing.readMeshes();
      },
    });

    useViewerStore.getState().openReposition([annexId]);
    useViewerStore.getState().setMoveAnchor('source', { modelId: annexId, point: [-50, 0, 0], kind: 'point' });
    const errors: string[] = [];
    const finished: Array<PickRole> = [];
    const onFinish = (next: PickRole) => { finished.push(next); };
    const onError = (msg: string) => { errors.push(msg); };
    function TargetHarness() {
      useRepositionPicking('target', onFinish, onError);
      return null;
    }

    try {
      render(<TargetHarness />);
      // Hover starts the OPFS read; pointerdown + click arrive before the read finishes.
      canvas.dispatchEvent(new MouseEvent('pointermove', { buttons: 0, clientX: hoverScreen.x, clientY: hoverScreen.y, bubbles: true }));
      const started = await Promise.race([
        readStarted.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      assert.equal(started, true, 'target hover must start on-demand OPFS readback');
      canvas.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: clickScreen.x, clientY: clickScreen.y, bubbles: true }));
      canvas.dispatchEvent(new MouseEvent('click', { button: 0, clientX: clickScreen.x, clientY: clickScreen.y, bubbles: true }));
      releaseRead();
      await settleReadback();

      assert.equal(errors.length, 0, `target click should not error: ${errors.join('; ')}`);
      assert.deepEqual(finished, [null], 'target click must not be dropped by in-flight hover');
      const targetAnchor = useViewerStore.getState().modelPlacement.preview?.target;
      assert.ok(targetAnchor, 'target anchor committed by click');
      assert.equal(targetAnchor.modelId, MODEL, 'target anchor landed on stationary reopened house');
      assert.ok(Math.abs(targetAnchor.point[0] - 20.8) < 0.05, `click landed at clickScreen (~20.8), got ${JSON.stringify(targetAnchor.point)}`);
    } finally {
      releaseRead();
      cleanup();
      unsubPlacement();
      useViewerStore.getState().closeReposition();
    }
  });

  it('#14770 reuses decoded cpu.bin across Reposition placement moves and modeling ghost swaps, and drops it on tool exit', async () => {
    await firstOpening([]);
    const scene = await reopen();
    const annexId = 'annex';
    const models = new Map(useViewerStore.getState().models);
    models.set(annexId, {
      ...fixtureModel(annexId, { idOffset: 1000 }),
      maxExpressId: 1,
      geometryResult: { meshes: [wall(1001, -50, [0, 1, 0, 1])] },
    } as typeof models extends Map<string, infer V> ? V : never);
    useViewerStore.setState({ models });

    const readSpy = spyOpfsMeshReads();
    const { renderer, camera, canvas } = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const unsubPlacement = useViewerStore.subscribe((state, prev) => {
      if (state.modelPlacement === prev.modelPlacement) return;
      scene.setModelTranslation(1, toRenderTranslation(displayedTranslation(state.modelPlacement, annexId)));
    });

    // (a) Reposition target hover moves update modelPlacement + scene.setModelTranslation without re-reading cpu.bin.
    useViewerStore.getState().openReposition([annexId]);
    useViewerStore.getState().setMoveAnchor('source', { modelId: annexId, point: [-50, 0, 0], kind: 'point' });
    const ptA = projectToCssScreen(camera, canvas, { x: 20.2, y: 0.5, z: 1 });
    const ptB = projectToCssScreen(camera, canvas, { x: 20.8, y: 0.5, z: 1 });
    assert.ok(ptA && ptB);
    const noop = () => {};
    function HoverHarness() {
      useRepositionPicking('target', noop, noop);
      return null;
    }
    try {
      render(<HoverHarness />);
      canvas.dispatchEvent(new MouseEvent('pointermove', { buttons: 0, clientX: ptA.x, clientY: ptA.y, bubbles: true }));
      await waitFor(() => useViewerStore.getState().modelPlacement.preview?.target);
      assert.equal(readSpy.count(), 1, 'initial target hover decodes cpu.bin once');

      const revBefore = renderer.getPickGeometryRevision();
      canvas.dispatchEvent(new MouseEvent('pointermove', { buttons: 0, clientX: ptB.x, clientY: ptB.y, bubbles: true }));
      await waitFor(() => {
        const target = useViewerStore.getState().modelPlacement.preview?.target;
        return target && Math.abs(target.point[0] - 20.8) < 0.05 ? target : null;
      });
      assert.ok(renderer.getPickGeometryRevision() > revBefore, 'hover preview moved the scene and bumped pickGeometryRevision');
      assert.equal(readSpy.count(), 1, 'placement move re-places decoded meshes in memory without re-reading cpu.bin');
    } finally {
      cleanup();
      unsubPlacement();
      useViewerStore.getState().closeReposition();
    }
    assert.equal(storedMeasureFeeder(renderer).isInstalled(), false, 'leaving Reposition drops placed & decoded readback meshes');

    // (b) Re-entering a modeling command reads once (proving exit dropped decoded cache),
    // then swapping a command ghost via removeMeshesForEntities does not re-read cpu.bin.
    const cam2 = wireRaycastRenderer([0.5, 0.5, 5], [0.5, 0.5, 0.5]);
    const wall1 = projectToCssScreen(cam2.camera, cam2.canvas, { x: 0.25, y: 0.5, z: 1 });
    assert.ok(wall1);
    useViewerStore.getState().enterModelWorkspace({ modelId: MODEL });
    useViewerStore.setState((s) => ({
      session: s.session ? { ...s.session, activeCommandId: 'space.envelope' } : s.session,
      activeTool: 'command',
    }));
    const moves: SnapResult[] = [];
    const downs: SnapResult[] = [];
    const cmd = makeSpaceSketchCommand((s) => moves.push(s), (s) => downs.push(s));
    const cmdCtx: CommandContext = {
      modelId: MODEL,
      storeyId: null,
      workplane: verticalSectionWorkplane(),
      get: useViewerStore.getState,
    };
    beginCommandRuntime(cmd, cmdCtx, useViewerStore, { onPhase() {}, onExit() {} });
    const { ctx } = makeToolContext(cam2.renderer, cam2.camera, cam2.canvas, 'command');
    routeCommandPointer(ctx, 'move', wall1.x, wall1.y, { shiftKey: false, altKey: false, detail: 0 });
    await waitFor(() => moves[0]);
    assert.equal(readSpy.count(), 2, 're-entering after tool exit reads cpu.bin fresh (decoded cache was dropped on exit)');

    // Ghost swap bumps pickGeometryRevision and fires scene.onGeometryChange.
    const revBeforeGhost = cam2.renderer.getPickGeometryRevision();
    scene.addMeshData(wall(9999, 50, [0, 1, 1, 0.5]));
    scene.removeMeshesForEntities([9999]);
    assert.ok(cam2.renderer.getPickGeometryRevision() > revBeforeGhost, 'ghost swap bumped pickGeometryRevision');

    routeCommandPointer(ctx, 'down', wall1.x, wall1.y, { shiftKey: false, altKey: false, detail: 1 });
    await settleReadback();
    assert.equal(downs[0]?.winner?.entity?.expressId, 1, 'command snap still hits Wall 1 after ghost swap');
    assert.equal(readSpy.count(), 2, 'ghost swap re-places decoded meshes without re-reading cpu.bin');

    endCommandRuntime();
    useViewerStore.setState({ workspaceMode: 'view', session: null, editEnabled: false, activeTool: 'select' });
    assert.equal(storedMeasureFeeder(cam2.renderer).isInstalled(), false, 'exiting command tool drops readback cache');
  });

  it('#14770 cancelled command press does not fire after deferred readback while normal press+release preserves down/up order', async () => {
    await firstOpening([]);
    await reopen();
    const { renderer, camera, canvas } = wireRaycastRenderer([0.5, 0.5, 5], [0.5, 0.5, 0.5]);
    const corner = projectToCssScreen(camera, canvas, { x: 0.02, y: 0.98, z: 1 });
    assert.ok(corner);

    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);

    let releaseRead: () => void = () => {};
    let readStarted: Promise<void> = Promise.resolve();
    const armReadGate = () => {
      let markStarted!: () => void;
      readStarted = new Promise<void>((resolve) => { markStarted = resolve; });
      const gate = new Promise<void>((resolve) => { releaseRead = resolve; });
      setOpfsAnalysisBacking(store, {
        ...backing,
        async readMeshes() {
          markStarted();
          await gate;
          return backing.readMeshes();
        },
      });
    };

    const events: string[] = [];
    const cmd: ModelingCommand<unknown> = {
      id: 'room.place',
      labelKey: 'modelingCommand.closeAria',
      hud: {},
      workplane: () => verticalSectionWorkplane(),
      snap: { radiusPx: 12, tiers: [['endpoint', 'vertex'], ['midpoint', 'intersection'], ['edge'], ['face']], sources: ['mesh'], hysteresisPx: 3 },
      init: () => 0,
      pointerDownOnPress: () => true,
      pointerMove(g: unknown) { return g; },
      pointerDown(g: unknown, s: SnapResult) { events.push(`down:${s.winner?.entity?.expressId ?? 'none'}`); return Number(g) + 1; },
      pointerUp(g: unknown, s: SnapResult) { events.push(`up:${s.winner?.entity?.expressId ?? 'none'}`); return Number(g) + 1; },
      pointerCancel(g: unknown) { events.push('cancel'); return g; },
      validate: () => ({ ok: true }),
      commit: () => ({ modelId: MODEL, created: [], deleted: [], remesh: [] }),
      cancel: () => 'exit',
    };
    const cmdCtx: CommandContext = {
      modelId: MODEL,
      storeyId: null,
      workplane: verticalSectionWorkplane(),
      get: useViewerStore.getState,
    };

    useViewerStore.getState().enterModelWorkspace({ modelId: MODEL });
    useViewerStore.setState((s) => ({
      session: s.session ? { ...s.session, activeCommandId: 'room.place' } : s.session,
      activeTool: 'command',
    }));
    beginCommandRuntime(cmd, cmdCtx, useViewerStore, { onPhase() {}, onExit() {} });
    const { ctx } = makeToolContext(renderer, camera, canvas, 'command');
    const ctrl = createCommandPressController(ctx);
    const makePointerEvent = (pointerId: number, buttons: number): PointerEvent => new window.PointerEvent(
      buttons ? 'pointerdown' : 'pointerup',
      { pointerId, buttons, clientX: corner.x, clientY: corner.y, shiftKey: false, altKey: false, detail: 1 },
    );

    try {
      // (a) Press cancelled while OPFS readback is in flight: deferred down must NOT grab after cancel.
      armReadGate();
      ctrl.begin(makePointerEvent(1, 1));
      const startedA = await Promise.race([
        readStarted.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      assert.equal(startedA, true, 'command press starts on-demand OPFS readback');
      ctrl.cancel();
      releaseRead();
      await settleReadback();
      assert.deepEqual(events, ['cancel'], 'cancelled press must not fire deferred pointerDown after readback resolves');

      // (b) Normal press + release while OPFS readback is in flight: preserves down -> up order.
      events.length = 0;
      storedMeasureFeeder(renderer).clear();
      armReadGate();
      ctrl.begin(makePointerEvent(2, 1));
      const startedB = await Promise.race([
        readStarted.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      assert.equal(startedB, true, 'second press starts on-demand OPFS readback');
      ctrl.end(makePointerEvent(2, 0));
      releaseRead();
      await settleReadback();
      assert.deepEqual(events, ['down:1', 'up:1'], 'normal press+release preserves down then up order on reopened flat wall');
    } finally {
      releaseRead();
      ctrl.dispose();
      endCommandRuntime();
      useViewerStore.setState({ workspaceMode: 'view', session: null, editEnabled: false, activeTool: 'select' });
    }
  });

  it('#14770 right-button navigation cancels pending Reposition hover and new section hover cancels pending dwell during readback', async () => {
    await firstOpening([]);
    await reopen();
    const annexId = 'annex';
    const models = new Map(useViewerStore.getState().models);
    models.set(annexId, {
      ...fixtureModel(annexId, { idOffset: 1000 }),
      maxExpressId: 1,
      geometryResult: { meshes: [wall(1001, -50, [0, 1, 0, 1])] },
    } as typeof models extends Map<string, infer V> ? V : never);
    useViewerStore.setState({ models });

    const { camera, canvas } = wireRaycastRenderer([20.5, 0.5, 5], [20.5, 0.5, 0.5]);
    const hoverScreen = projectToCssScreen(camera, canvas, { x: 20.5, y: 0.5, z: 1 });
    assert.ok(hoverScreen);

    const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
    assert.ok(store);
    const backing = getOpfsAnalysisBacking(store);
    assert.ok(backing);

    let releaseRead: () => void = () => {};
    let readStarted: Promise<void> = Promise.resolve();
    const armReadGate = () => {
      let markStarted!: () => void;
      readStarted = new Promise<void>((resolve) => { markStarted = resolve; });
      const gate = new Promise<void>((resolve) => { releaseRead = resolve; });
      setOpfsAnalysisBacking(store, {
        ...backing,
        async readMeshes() {
          markStarted();
          await gate;
          return backing.readMeshes();
        },
      });
    };

    // (a) Reposition right-button press cancels in-flight hover readback without moving the target anchor.
    armReadGate();
    useViewerStore.getState().openReposition([annexId]);
    useViewerStore.getState().setMoveAnchor('source', { modelId: annexId, point: [-50, 0, 0], kind: 'point' });
    const noop = () => {};
    function NavHarness() {
      useRepositionPicking('target', noop, noop);
      return null;
    }
    try {
      render(<NavHarness />);
      canvas.dispatchEvent(new MouseEvent('pointermove', { buttons: 0, clientX: hoverScreen.x, clientY: hoverScreen.y, bubbles: true }));
      const started = await Promise.race([
        readStarted.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      assert.equal(started, true, 'Reposition hover starts OPFS readback');
      canvas.dispatchEvent(new MouseEvent('pointerdown', { button: 2, buttons: 2, clientX: hoverScreen.x, clientY: hoverScreen.y, bubbles: true }));
      releaseRead();
      await settleReadback();
      assert.equal(useViewerStore.getState().modelPlacement.preview?.target, null, 'right-button navigation must cancel pending Reposition hover');
    } finally {
      releaseRead();
      cleanup();
      useViewerStore.getState().closeReposition();
    }

    // (b) Section hover cancels an active 200ms dwell timer as soon as a new deferred readback starts,
    // and still re-arms cleanly if the new read resolves on the same face.
    setOpfsAnalysisBacking(store, backing);
    const secRig = wireRaycastRenderer([0.5, 0.5, 5], [0.5, 0.5, 0.5]);
    const faceA = projectToCssScreen(secRig.camera, secRig.canvas, { x: 0.25, y: 0.5, z: 1 });
    const faceB = projectToCssScreen(secRig.camera, secRig.canvas, { x: 0.75, y: 0.5, z: 1 });
    assert.ok(faceA && faceB);
    useViewerStore.setState({ activeTool: 'section', sectionPickMode: true });
    const previews: Array<{ faceKey: string } | null> = [];
    const hoverCtrl = createSectionPickHoverController({
      renderer: secRig.renderer,
      hiddenEntitiesRef: { current: new Set() },
      isolatedEntitiesRef: { current: null },
      setSectionPickPreview: (p) => { previews.push(p); },
    });
    try {
      // First hover completes quickly and arms the 200ms dwell timer for faceA.
      hoverCtrl.handleHover({ clientX: faceA.x, clientY: faceA.y } as MouseEvent, faceA.x, faceA.y);
      await settleReadback();
      // Drop cached readback so the next hover starts a gated OPFS read while faceA's 200ms dwell is pending.
      storedMeasureFeeder(secRig.renderer).clear();
      armReadGate();
      await new Promise((r) => setTimeout(r, 25));
      hoverCtrl.handleHover({ clientX: faceB.x, clientY: faceB.y } as MouseEvent, faceB.x, faceB.y);
      const startedB = await Promise.race([
        readStarted.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      assert.equal(startedB, true, 'second section hover starts gated OPFS readback');
      // Wait past faceA's 200ms dwell while the second read is still blocked: faceA must NOT publish.
      await new Promise((r) => setTimeout(r, 230));
      assert.equal(previews.some((p) => p !== null), false, 'stale dwell timer must not publish previous face during new readback');
      // Release the second read and wait for its own 200ms dwell: it must re-arm and publish even if same face.
      releaseRead();
      const published = await waitFor(() => previews.find((p) => p !== null) ?? null, 1000);
      assert.ok(published, 'new hover re-arms dwell and publishes after readback completes');
    } finally {
      releaseRead();
      hoverCtrl.dispose();
    }
  });
});
