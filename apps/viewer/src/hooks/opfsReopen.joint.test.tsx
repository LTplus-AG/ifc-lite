/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770 joint integration test across N7 (hydration + delete/undo stash),
 * N6 (2D section drawing, plan cut, zone assignments) and N1 (walk mode):
 *
 * Opening a model from OPFS, deleting one wall, editing & re-meshing another
 * (which drops the OPFS backing and loads the surviving flat shapes into live
 * memory), then undoing both edits must keep every tool at exact first-opening
 * parity both after the edit and after the double-undo restores the deleted wall.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import { usePlanCut, type PlanCutResult } from '@/components/viewer/plan/usePlanCut';
import { setFlySpeedState } from '@/components/viewer/flySpeedStore';
import { createWalkController, type WalkController } from '@/components/viewer/walk/walkController';
import { walkStatusStore } from '@/components/viewer/walk/walkStatusStore';
import type { Workplane } from '@/lib/commands/modeling/types';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { requestRemesh } from '@/lib/remesh/remesh-service';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import type { ZoneSet } from '@/lib/zones';
import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store/index';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { cleanup, render, waitFor } from '@/test/render';
import {
  editable,
  firstOpening,
  installBrowser,
  MODEL,
  OCCURRENCES,
  reopen,
  restoreBrowser,
  wall,
} from '@/test/reopened-model-fixture';
import { installScriptedMesher } from '@/test/scripted-mesher';
import { useDrawingGeneration } from './useDrawingGeneration';
import { recomputeZoneAssignmentsNow } from './useZoneAssignmentSync';

await loadDrawing2DHeavy();

const SLAB_INDICES = new Uint32Array([
  0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
  0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
  2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
]);

/** Flat floor slab on sibling entity #5 so walk mode stays grounded through wall #1 delete and wall #2 remesh. */
function siblingFlatFloor(): MeshData {
  return {
    expressId: 5,
    ifcType: 'IfcSlab',
    modelIndex: 0,
    color: [0.7, 0.7, 0.7, 1],
    positions: new Float32Array([
      10, 4.0, -4, 18, 4.0, -4, 18, 4.3, -4, 10, 4.3, -4,
      10, 4.0, 4, 18, 4.0, 4, 18, 4.3, 4, 10, 4.3, 4,
    ]),
    normals: new Float32Array(24).fill(Math.SQRT1_2),
    indices: SLAB_INDICES.slice(),
    geometryAabb: { min: [10, 4.0, -4], max: [18, 4.3, 4] },
  };
}

/** Zone A covers walls 1/3/5-instanced near x=0; Zone B covers edited wall 2 after moving to x=12. */
const ZONE_SET: ZoneSet = {
  id: 'set-joint',
  name: 'Joint',
  zones: [
    { id: 'z-a', name: 'Zone A', center: [0.5, 0.5, 0.0], size: [2.5, 4, 4], rotationY: 0 },
    { id: 'z-b', name: 'Zone B', center: [12.5, 0.5, 0.5], size: [3, 4, 4], rotationY: 0 },
  ],
  visible: true,
  createdAt: 0,
  updatedAt: 0,
};

/** Workplane at offset 0.7 so PLAN_CUT_HEIGHT - offset = 0.5 cuts all walls (y in 0..1). */
const PLAN_WORKPLANE: Workplane = {
  spec: { kind: 'storey', storeyId: 1, offset: 0.7 },
  modelId: MODEL,
  plane: { origin: [0, 0.7, 0], u: [1, 0, 0], v: [0, 0, 1], normal: [0, 1, 0] },
  localToRender: ([x, y, z]) => [x, z, y],
  renderToLocal: ([x, y, z]) => [x, z, y],
  intersectRay: () => null,
};

interface WalkSnapshot {
  feet: { x: number; y: number; z: number } | null;
  world: { entities: number } | null;
}

const state = () => useViewerStore.getState();
const model = () => {
  const found = state().models.get(MODEL);
  assert.ok(found?.ifcDataStore && found.geometryResult);
  return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult };
};

function attachWasmRtcFrame(): void {
  const current = model();
  const coordinateInfo = { ...current.geometryResult.coordinateInfo, wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false } };
  const geometryResult = { ...current.geometryResult, coordinateInfo };
  useViewerStore.setState({
    models: new Map([[MODEL, { ...current, geometryResult }]]),
    geometryResult,
  });
}

/** Mirror live `geometryResult.meshes` into the renderer Scene, as the Viewport sync effect does. */
function syncFlatScene(): void {
  const renderer = getGlobalRenderer();
  assert.ok(renderer);
  const device = renderer.getGPUDevice();
  const pipeline = renderer.getPipeline();
  assert.ok(device && pipeline);
  const scene = renderer.getScene();
  scene.clearFlatGeometry();
  const meshes = model().geometryResult.meshes;
  if (meshes.length > 0) scene.appendToBatches(meshes, device, pipeline, false);
}

async function runDrawingIds(): Promise<number[]> {
  const current = model();
  const box: { drawing: Drawing2D | null; error: string | null } = { drawing: null, error: null };
  let trigger: (() => Promise<void>) | null = null;
  function Harness(): null {
    const { generateDrawing } = useDrawingGeneration({
      geometryResult: current.geometryResult,
      ifcDataStore: current.ifcDataStore,
      sectionPlane: { axis: 'down', position: 25, flipped: false },
      displayOptions: {
        showHiddenLines: false,
        useSymbolicRepresentations: false,
        show3DOverlay: false,
        scale: 50,
        showConstructionProjection: false,
      },
      typeVisibility: state().typeVisibility,
      combinedHiddenIds: new Set<number>(),
      combinedIsolatedIds: null,
      computedIsolatedIds: null,
      models: state().models,
      panelVisible: false,
      activeTool: 'select',
      drawing: box.drawing,
      setDrawing: (d) => { box.drawing = d; },
      setDrawingStatus: () => {},
      setDrawingProgress: () => {},
      setDrawingError: (e) => { box.error = e; },
    });
    trigger = () => generateDrawing(false);
    return null;
  }
  render(<Harness />);
  assert.ok(trigger);
  await act(async () => { await trigger!(); });
  cleanup();
  assert.equal(box.error, null, `2D drawing failed: ${box.error}`);
  return [...new Set((box.drawing?.cutPolygons ?? []).map((p) => p.entityId))].sort((a, b) => a - b);
}

async function runPlanCutIds(): Promise<number[]> {
  const box: { latest: PlanCutResult | null } = { latest: null };
  function Harness(): null {
    box.latest = usePlanCut(MODEL, 1, PLAN_WORKPLANE);
    return null;
  }
  render(<Harness />);
  await waitFor(() => Boolean(box.latest?.settled && !box.latest.loading), 'plan cut settles', 3000);
  const settled = box.latest;
  assert.ok(settled, 'plan cut produced a result');
  cleanup();
  assert.equal(settled.failed, false);
  return [...new Set(settled.polygons.map((p) => p.entityId))].sort((a, b) => a - b);
}

function runZoneAssignments(): Array<[number, string]> {
  useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
  recomputeZoneAssignmentsNow();
  const entries: Array<[number, string]> = [];
  for (const [globalId, bySet] of state().zoneAssignments) {
    const assignment = bySet[ZONE_SET.id];
    if (assignment) entries.push([globalId, `${assignment.zoneId ?? 'none'}:${assignment.touchedZoneIds.join(',')}`]);
  }
  return entries.sort((a, b) => a[0] - b[0]);
}

async function runWalkProbe(): Promise<{ feetY: number; entities: number }> {
  const base = getGlobalRenderer();
  assert.ok(base);
  const camera = new Camera();
  camera.setPosition(14, 5.9, 0);
  camera.setTarget(14, 5.9, 5);
  camera.setUp(0, 1, 0);
  const renderer = Object.assign(Object.create(Object.getPrototypeOf(base)), base, { getCamera: () => camera }) as Renderer;
  const hook = (): WalkSnapshot | undefined =>
    (globalThis as { __ifc_lite_walk__?: () => WalkSnapshot }).__ifc_lite_walk__?.();
  let controller: WalkController | null = null;
  try {
    controller = createWalkController(renderer, () => true, () => 0);
    for (let i = 0; i < 60; i++) {
      if (!walkStatusStore.get().loading && hook()?.feet) break;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(walkStatusStore.get().error, null);
    const snap = hook();
    assert.ok(snap?.feet && snap.world, 'walk mode spawned on the flat slab');
    return { feetY: Math.round(snap.feet.y * 100) / 100, entities: snap.world.entities };
  } finally {
    setFlySpeedState({ active: false });
    controller?.dispose();
  }
}

async function snapshotTools() {
  return {
    meshIds: model().geometryResult.meshes.map((m) => m.expressId).sort((a, b) => a - b),
    drawingIds: await runDrawingIds(),
    planCutIds: await runPlanCutIds(),
    zones: runZoneAssignments(),
    walk: await runWalkProbe(),
  };
}

function resetStore(): void {
  discardInstancedShards();
  modelRotationBaker.clear();
  useViewerStore.setState({
    editEnabled: false,
    hiddenEntities: new Set(),
    mutationViews: new Map(),
    storeEditors: new Map(),
    dirtyModels: new Set(),
    mutationVersion: 0,
    removedMeshes: new Map(),
    removedNewEntities: new Map(),
    modelPlacement: emptyPlacementState(),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    zoneSets: [],
    zoneAssignments: new Map(),
    zoneApportionment: new Map(),
    zoneAssignmentTiming: null,
    drawing2D: null,
    drawing2DStatus: 'idle',
    drawing2DError: null,
    activeTool: 'select',
  });
}

before(installBrowser);
after(restoreBrowser);
beforeEach(resetStore);
afterEach(() => { cleanup(); });

it('#14770 deleting wall 1, editing wall 2 (hydrating OPFS), and undoing both keeps N6 and N1 tools at first-opening parity', async () => {
  const exercise = async (reopened: boolean) => {
    attachWasmRtcFrame();
    useViewerStore.setState({ editEnabled: true });
    editable();

    assert.equal(state().removeEntity(MODEL, 1), true, 'delete wall 1');
    state().setAttribute(MODEL, 2, 'Name', 'Moved Wall 2');
    const mesher = installScriptedMesher(() => [wall(2, 12, [0, 0, 1, 1])]);
    try {
      const outcome = await requestRemesh(useViewerStore.getState, MODEL, [2], 'shape');
      assert.equal(outcome.status, 'applied', 'remesh wall 2');
    } finally {
      mesher.restore();
    }
    if (reopened) {
      assert.equal(getOpfsAnalysisBacking(model().ifcDataStore), undefined, 'OPFS backing was dropped after hydration');
      assert.equal(state().removedMeshes.get(`${MODEL}:1`)?.meshes.length, 1, 'deleted wall 1 was stashed during hydration');
    }
    syncFlatScene();
    const afterEdit = await snapshotTools();

    state().undo(MODEL);
    state().undo(MODEL);
    assert.equal(state().hiddenEntities.has(1), false, 'wall 1 is unhidden after double-undo');
    assert.equal(state().removedMeshes.has(`${MODEL}:1`), false, 'wall 1 stash is consumed on restore');
    syncFlatScene();
    const afterUndo = await snapshotTools();
    return { afterEdit, afterUndo };
  };

  await firstOpening(OCCURRENCES, [siblingFlatFloor()]);
  const first = await exercise(false);
  assert.deepEqual(first.afterEdit.meshIds, [2, 5, 5], 'first opening after edit keeps wall 2 + sibling 5 + floor 5');
  assert.deepEqual(first.afterEdit.drawingIds, [2, 3, 4, 5], 'first opening drawing omits deleted wall 1');
  assert.deepEqual(first.afterEdit.planCutIds, [2, 5], 'first opening plan cut keeps flat walls 2 and 5');
  assert.equal(first.afterEdit.walk.entities, 4, 'first opening walk world excludes deleted wall 1');
  assert.ok(Math.abs(first.afterEdit.walk.feetY - 4.3) < 0.05, 'first opening walker stands on sibling flat slab');
  assert.deepEqual(first.afterUndo.meshIds, [1, 2, 5, 5], 'first opening after double-undo restores wall 1');
  assert.deepEqual(first.afterUndo.drawingIds, [1, 2, 3, 4, 5], 'first opening drawing restores wall 1');
  assert.deepEqual(first.afterUndo.planCutIds, [1, 2, 5], 'first opening plan cut restores wall 1');
  assert.equal(first.afterUndo.walk.entities, 5, 'first opening walk world restores wall 1');

  resetStore();
  await reopen();
  const reopened = await exercise(true);
  assert.deepEqual(reopened.afterEdit, first.afterEdit, 'reopened N6 + N1 tools match first opening after hydration edit');
  assert.deepEqual(reopened.afterUndo, first.afterUndo, 'reopened N6 + N1 tools match first opening after double-undo restores wall 1');
});
