/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: section & 2D drawings, extra section caps, plan cut, zone
 * assignments/volumes and zone geometry splitting must match first opening
 * when a model is reopened from OPFS, and refuse rather than publish partial
 * results when the stored copy is unreadable or displaced.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import { rotatePlacements, placementFor } from '@/lib/model-placement/state';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import type { Workplane } from '@/lib/commands/modeling/types';
import type { SplitMeshByZonesFn } from '@/lib/zones/split';
import type { Zone, ZoneSet } from '@/lib/zones';
import { zoneEvaluationIsCurrent } from '@/lib/zones/evaluation-owner';
import { runZoneSplitBatch } from '@/workers/zoneSplit.worker';
import { usePlanCut, type PlanCutResult } from '@/components/viewer/plan/usePlanCut';
import { ZoneWriteBackControl } from '@/components/viewer/ZoneWriteBackControl';
import { zoneWriteOperations } from '@/lib/agent-tools/operations/authoring-zone-writes';
import type { OperationExecutionContext } from '@/lib/agent-tools/operations/contract';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store/index';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { cleanup, render, waitFor } from '@/test/render';
import { disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { useDrawingGeneration } from './useDrawingGeneration';
import { useExtraSectionCaps } from './useExtraSectionCaps';
import { useZoneApportionment } from './useZoneApportionment';
import { recomputeZoneAssignmentsNow } from './useZoneAssignmentSync';
import { exportZoneGeometry } from './useZoneGeometrySplit';
import { exportZoneTable } from './useZoneTableExport';

await loadDrawing2DHeavy();

const ZONE_SET: ZoneSet = {
  id: 'set-reopen',
  name: 'Takt',
  zones: [
    { id: 'z-a', name: 'Zone A', center: [-0.5, 0.5, 0.5], size: [3, 4, 4], rotationY: 0 },
    { id: 'z-b', name: 'Zone B', center: [2.5, 0.5, 0.5], size: [3, 4, 4], rotationY: 0 },
  ],
  visible: true,
  createdAt: 0,
  updatedAt: 0,
};

/** Workplane at offset 0.7 so PLAN_CUT_HEIGHT - offset = 0.5 cuts all boxes (y in 0..1). */
const PLAN_WORKPLANE: Workplane = {
  spec: { kind: 'storey', storeyId: 1, offset: 0.7 },
  modelId: MODEL,
  plane: { origin: [0, 0.7, 0], u: [1, 0, 0], v: [0, 0, 1], normal: [0, 1, 0] },
  localToRender: ([x, y, z]) => [x, z, y],
  renderToLocal: ([x, y, z]) => [x, z, y],
  intersectRay: () => null,
};

/** Fake exact split matching Wall 2 (1.0 m3 split 0.5 / 0.5 across Zone A and Zone B). */
const fakeSplit: SplitMeshByZonesFn = () => ({
  pieceCount: 2,
  wholeVolume: 1,
  sumErrorRel: 0,
  remainderFailed: false,
  piece(index: number) {
    return {
      zoneIndex: index,
      positions: Float64Array.from([index, 0, 0, index + 0.5, 0, 0, index, 1, 0]),
      indices: Uint32Array.from([0, 1, 2]),
      volume: 0.5,
      free: () => {},
    };
  },
  free: () => {},
});

const model = () => {
  const found = useViewerStore.getState().models.get(MODEL);
  assert.ok(found?.ifcDataStore && found.geometryResult);
  return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult };
};

before(() => {
  installBrowser();
});
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  useViewerStore.setState({
    mutationViews: new Map(),
    zoneSets: [],
    zoneAssignments: new Map(),
    zoneApportionment: new Map(),
    zoneAssignmentTiming: null,
    sectionExtraCaps: {},
    inactiveSectionPlanes: [],
    drawing2D: null,
    drawing2DStatus: 'idle',
    drawing2DError: null,
    activeTool: 'select',
    editEnabled: false,
  });
});
afterEach(() => {
  cleanup();
});

async function runDrawing(): Promise<{ drawing: Drawing2D | null; error: string | null }> {
  const current = model();
  let published: Drawing2D | null = null;
  let error: string | null = null;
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
      typeVisibility: useViewerStore.getState().typeVisibility,
      combinedHiddenIds: new Set<number>(),
      combinedIsolatedIds: null,
      computedIsolatedIds: null,
      models: useViewerStore.getState().models,
      panelVisible: false,
      activeTool: 'select',
      drawing: published,
      setDrawing: (d) => { published = d; },
      setDrawingStatus: () => {},
      setDrawingProgress: () => {},
      setDrawingError: (e) => { error = e; },
    });
    trigger = () => generateDrawing(false);
    return null;
  }

  render(<Harness />);
  assert.ok(trigger);
  await act(async () => {
    try {
      await trigger!();
    } catch {
      // swallow-ok: error is recorded via setDrawingError and asserted below
    }
  });
  cleanup();
  return { drawing: published, error };
}

async function runExtraCap(expectCap = true) {
  const current = model();
  const extraPlane = {
    ...useViewerStore.getState().sectionPlane,
    id: 'extra-reopen',
    name: 'B',
    axis: 'down' as const,
    position: 25,
    enabled: true,
    flipped: false,
  };
  useViewerStore.setState({
    activeTool: 'section',
    inactiveSectionPlanes: [extraPlane],
    sectionExtraCaps: {},
    drawing2DDisplayOptions: { ...useViewerStore.getState().drawing2DDisplayOptions, show3DOverlay: true },
  });

  function Harness(): null {
    useExtraSectionCaps(current.geometryResult, null);
    return null;
  }

  render(<Harness />);
  if (expectCap) {
    await waitFor(
      () => useViewerStore.getState().sectionExtraCaps[extraPlane.id] !== undefined,
      'extra section cap settles',
    );
  } else {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const cap = useViewerStore.getState().sectionExtraCaps[extraPlane.id];
  cleanup();
  return cap;
}

async function runPlanCut(): Promise<PlanCutResult> {
  let latest: PlanCutResult | null = null;
  function Harness(): null {
    latest = usePlanCut(MODEL, 1, PLAN_WORKPLANE);
    return null;
  }
  render(<Harness />);
  await waitFor(
    () => Boolean(latest?.settled && !latest.loading),
    'plan cut settles',
  );
  const settled = latest!;
  cleanup();
  return settled;
}

function turnModel(radians = 0.5): void {
  const state = useViewerStore.getState();
  useViewerStore.setState({
    modelPlacement: rotatePlacements(state.modelPlacement, [MODEL], { angle: radians, pivot: [0, 0, 0] }),
  });
}

function translateModelX(dx: number): void {
  const state = useViewerStore.getState();
  const prev = placementFor(state.modelPlacement, MODEL);
  const placements = new Map(state.modelPlacement.placements);
  placements.set(MODEL, { ...prev, translation: [dx, 0, 0] });
  useViewerStore.setState({
    modelPlacement: { ...state.modelPlacement, placements, revision: state.modelPlacement.revision + 1 },
  });
}

/** Extract sorted vertex-position signatures of every primitive in a GLB so geometry equality is checked directly. */
function glbPrimitivePositions(glb: Uint8Array): string[] {
  const view = new DataView(glb.buffer, glb.byteOffset);
  const jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  const floats = (index: number) => {
    const { bufferView, byteOffset = 0, count, componentType } = gltf.accessors[index];
    const { byteOffset: start = 0, byteStride = 12 } = gltf.bufferViews[bufferView];
    assert.equal(componentType, 5126);
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < 3; c++) {
        out.push(Math.round(view.getFloat32(28 + jsonLength + start + byteOffset + i * byteStride + c * 4, true) * 1000));
      }
    }
    return out;
  };
  const boxes: string[] = [];
  for (const mesh of gltf.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const coords = floats(primitive.attributes.POSITION);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i + 2 < coords.length; i += 3) {
        minX = Math.min(minX, coords[i]); maxX = Math.max(maxX, coords[i]);
        minY = Math.min(minY, coords[i + 1]); maxY = Math.max(maxY, coords[i + 1]);
        minZ = Math.min(minZ, coords[i + 2]); maxZ = Math.max(maxZ, coords[i + 2]);
      }
      boxes.push(`${coords.length}:${minX}..${maxX},${minY}..${maxY},${minZ}..${maxZ}`);
    }
  }
  return boxes.sort();
}

describe('#14770 reopened model: section & 2D drawings, extra caps, plan cut, zones', () => {
  it('2D section drawing cuts ordinary and instanced shapes on a reopened model', async () => {
    await firstOpening();
    const first = await runDrawing();
    const firstIds = (first.drawing?.cutPolygons ?? []).map((p) => p.entityId).sort((a, b) => a - b);
    assert.deepEqual([...new Set(firstIds)], [1, 2, 3, 4, 5], 'first opening cuts all five walls');

    await reopen();
    const again = await runDrawing();
    const againIds = (again.drawing?.cutPolygons ?? []).map((p) => p.entityId).sort((a, b) => a - b);
    assert.equal(again.error, null);
    assert.deepEqual(againIds, firstIds);
    assert.equal(model().geometryResult.meshes.length, 0, 'drawing does not retain flat meshes in memory');
  });

  it('2D section drawing works on a reopened model with only ordinary shapes (no instances)', async () => {
    await firstOpening([]);
    const first = await runDrawing();
    const firstIds = (first.drawing?.cutPolygons ?? []).map((p) => p.entityId).sort((a, b) => a - b);
    assert.deepEqual(firstIds, [1, 2, 5]);

    await reopen();
    const again = await runDrawing();
    const againIds = (again.drawing?.cutPolygons ?? []).map((p) => p.entityId).sort((a, b) => a - b);
    assert.equal(again.error, null);
    assert.deepEqual(againIds, firstIds);
  });

  it('2D section drawing refuses on unreadable or displaced stored copy', async () => {
    await firstOpening();
    disk.files.set('cpu.bin', new ArrayBuffer(64));
    await reopen();
    const unreadable = await runDrawing();
    assert.equal(unreadable.drawing, null);
    assert.match(unreadable.error ?? '', /“house” could not be read/);

    await firstOpening();
    await reopen();
    turnModel(0.5);
    const displaced = await runDrawing();
    assert.equal(displaced.drawing, null);
    assert.match(displaced.error ?? '', /turned, or moved/);
  });

  it('extra section caps cut ordinary shapes on a reopened model and refuse when unreadable', async () => {
    await firstOpening();
    const first = await runExtraCap(true);
    const firstIds = (first?.cutPolygons ?? []).map((p) => p.entityId).sort((a, b) => a - b);
    assert.deepEqual(firstIds, [1, 2, 5]);

    await reopen();
    const again = await runExtraCap(true);
    const againIds = (again?.cutPolygons ?? []).map((p) => p.entityId).sort((a, b) => a - b);
    assert.deepEqual(againIds, firstIds);

    disk.files.set('cpu.bin', new ArrayBuffer(64));
    await reopen();
    const bad = await runExtraCap(false);
    assert.equal(bad, undefined, 'unreadable stored copy must not park an empty cap');
  });

  it('plan cut produces the same cut polygons on a reopened model and fails on unreadable or displaced copy', async () => {
    await firstOpening([]);
    const first = await runPlanCut();
    const firstIds = first.polygons.map((p) => p.entityId).sort((a, b) => a - b);
    assert.equal(first.failed, false);
    assert.deepEqual(firstIds, [1, 2, 5]);

    await reopen();
    const again = await runPlanCut();
    const againIds = again.polygons.map((p) => p.entityId).sort((a, b) => a - b);
    assert.equal(again.failed, false);
    assert.deepEqual(againIds, firstIds);

    disk.files.set('cpu.bin', new ArrayBuffer(64));
    await reopen();
    const unreadable = await runPlanCut();
    assert.equal(unreadable.failed, true);
    assert.equal(unreadable.polygons.length, 0);

    await firstOpening([]);
    await reopen();
    turnModel(0.5);
    const displaced = await runPlanCut();
    assert.equal(displaced.failed, true);
    assert.equal(displaced.polygons.length, 0);
  });

  it('zone assignments, straddler volume apportionment and zone table match first opening on a reopened model', async () => {
    const runZones = async () => {
      useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
      recomputeZoneAssignmentsNow();
      const assignments = new Map(useViewerStore.getState().zoneAssignments);

      let computeSet!: ReturnType<typeof useZoneApportionment>['computeSet'];
      let computeElement!: ReturnType<typeof useZoneApportionment>['computeElement'];
      function Harness(): null {
        ({ computeSet, computeElement } = useZoneApportionment());
        return null;
      }
      render(<Harness />);
      const entry = await Promise.resolve(computeSet(ZONE_SET));
      const single = await Promise.resolve(computeElement(ZONE_SET, 2));
      cleanup();

      let csv = '';
      await exportZoneTable(ZONE_SET, 'mesh', 'csv', (bytes) => {
        csv = new TextDecoder().decode(bytes);
      });
      return {
        assignedIds: [...assignments.keys()].sort((a, b) => a - b),
        wall2Straddles: assignments.get(2)?.[ZONE_SET.id]?.straddles ?? false,
        apportionedIds: [...entry.byElement.keys()].sort((a, b) => a - b),
        wall2Shares: single.apportionment?.shares.map((s) => [s.zoneId, Math.round(s.fraction * 100)]) ?? null,
        wall2Refusal: single.refusal,
        csv,
      };
    };

    await firstOpening();
    const first = await runZones();
    assert.deepEqual(first.assignedIds, [1, 2, 3, 4, 5]);
    assert.equal(first.wall2Straddles, true);
    assert.ok(first.apportionedIds.includes(2), 'ordinary straddler Wall 2 is apportioned');
    assert.deepEqual(first.wall2Shares, [['z-a', 50], ['z-b', 50]]);
    assert.equal(first.wall2Refusal, null);

    await reopen();
    const again = await runZones();
    assert.deepEqual(again, first);
  });

  it('zone volume apportionment and table export refuse when stored copy is unreadable', async () => {
    await firstOpening([]);
    disk.files.set('cpu.bin', new ArrayBuffer(64));
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();

    let computeSet!: ReturnType<typeof useZoneApportionment>['computeSet'];
    function Harness(): null {
      ({ computeSet } = useZoneApportionment());
      return null;
    }
    render(<Harness />);
    await assert.rejects(async () => { await Promise.resolve(computeSet(ZONE_SET)); }, /“house” could not be read/);
    cleanup();

    let emitted = false;
    await assert.rejects(
      exportZoneTable(ZONE_SET, 'mesh', 'csv', () => { emitted = true; }),
      /“house” could not be read/,
    );
    assert.equal(emitted, false);
  });

  it('splitting geometry by zones exports identical geometry on a reopened model and refuses when unreadable or displaced', async () => {
    const runSplit = async () => {
      useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
      recomputeZoneAssignmentsNow();
      const emitted: Array<{ filename: string; bytes: Uint8Array }> = [];
      const res = await exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress),
        emit: (bytes, filename) => emitted.push({ filename, bytes }),
      });
      return { res, emitted };
    };

    await firstOpening([]);
    const first = await runSplit();
    assert.equal(first.res.ok, true);
    if (first.res.ok) {
      assert.equal(first.res.summary.whole, 1, 'Wall 1 whole in Zone A');
      assert.equal(first.res.summary.cut, 1, 'Wall 2 cut at Zone A boundary');
      assert.equal(first.res.summary.noGeometry, 0);
    }

    await reopen();
    const again = await runSplit();
    assert.equal(again.res.ok, true);
    if (first.res.ok && again.res.ok) {
      assert.equal(again.res.summary.whole, first.res.summary.whole);
      assert.equal(again.res.summary.cut, first.res.summary.cut);
      assert.equal(again.res.summary.refused, first.res.summary.refused);
      assert.equal(again.res.summary.noGeometry, first.res.summary.noGeometry);
      assert.equal(again.res.summary.volumeM3, first.res.summary.volumeM3);
    }
    assert.equal(again.emitted.length, 1);
    assert.deepEqual(
      glbPrimitivePositions(again.emitted[0].bytes),
      glbPrimitivePositions(first.emitted[0].bytes),
      'emitted GLB geometry must match first opening',
    );

    disk.files.set('cpu.bin', new ArrayBuffer(64));
    await reopen();
    let badEmitted = false;
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();
    await assert.rejects(
      exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress),
        emit: () => { badEmitted = true; },
      }),
      /“house” could not be read/,
    );
    assert.equal(badEmitted, false);

    // Point 3: turn FIRST, then recompute assignments so displaced flat elements leave zoneAssignments.
    await firstOpening();
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    turnModel(0.5);
    recomputeZoneAssignmentsNow();
    await assert.rejects(
      exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress),
        emit: () => { badEmitted = true; },
      }),
      /turned, or moved/,
    );
    assert.equal(badEmitted, false);

    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    turnModel(0.5);
    recomputeZoneAssignmentsNow();
    await assert.rejects(
      exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress),
        emit: () => { badEmitted = true; },
      }),
      /turned, or moved/,
    );
    assert.equal(badEmitted, false);

    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();
    await assert.rejects(
      exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => {
          const out = runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress);
          turnModel(0.5);
          return out;
        },
        emit: () => { badEmitted = true; },
      }),
      /turned, or moved/,
    );
    assert.equal(badEmitted, false);
  });

  it('keeps both flat and instanced parts of a shared entity in a whole-element zone GLB', async () => {
    const ALL_ZONE: ZoneSet = {
      id: 'set-all',
      name: 'Whole',
      zones: [{ id: 'z-all', name: 'All', center: [10, 0.5, 0.5], size: [30, 4, 4], rotationY: 0 }],
      visible: true,
      createdAt: 0,
      updatedAt: 0,
    };
    const exportAll = async () => {
      useViewerStore.setState({ zoneSets: [ALL_ZONE], zoneAssignments: new Map(), zoneApportionment: new Map() });
      recomputeZoneAssignmentsNow();
      let glb: Uint8Array | null = null;
      const res = await exportZoneGeometry(ALL_ZONE, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress),
        emit: (bytes) => { glb = bytes; },
      });
      assert.equal(res.ok, true);
      assert.ok(glb);
      return glbPrimitivePositions(glb);
    };

    await firstOpening();
    const firstBoxes = await exportAll();
    // Wall 5 owns both flat box [20..21] and instanced box [-0.5..0.5], both inside ALL_ZONE.
    assert.ok(firstBoxes.some((b) => b.includes('-500..500')), 'instanced part of shared Wall 5 is exported');
    assert.ok(firstBoxes.some((b) => b.includes('20000..21000')), 'flat part of shared Wall 5 is exported');

    await reopen();
    const reopenedBoxes = await exportAll();
    assert.deepEqual(reopenedBoxes, firstBoxes, 'reopened whole-element GLB preserves both flat and instanced parts of Wall 5');
  });

  it('recomputes cached zone shares for CSV and write-back after translating a reopened model', async () => {
    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();

    let csvBefore = '';
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', (bytes) => { csvBefore = new TextDecoder().decode(bytes); });
    assert.match(csvBefore, /Wall 2.*0\.5000/);

    // Translate Wall 2 from [0.5..1.5] (50/50) to [0.75..1.75] (25% in Zone A, 75% in Zone B).
    translateModelX(0.25);
    recomputeZoneAssignmentsNow();

    let csvAfter = '';
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', (bytes) => { csvAfter = new TextDecoder().decode(bytes); });
    assert.notEqual(csvAfter, csvBefore);
    assert.match(csvAfter, /0\.2500/);
    assert.match(csvAfter, /0\.7500/);
  });

  it('refuses apportionment and UI write-back when the zone set moves or is deleted mid-readback', async () => {
    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();

    const store = model().ifcDataStore;
    const origBacking = getOpfsAnalysisBacking(store);
    assert.ok(origBacking);
    setOpfsAnalysisBacking(store, {
      ...origBacking,
      readMeshes: async () => {
        const meshes = await origBacking.readMeshes();
        useViewerStore.setState({ zoneSets: [] });
        return meshes;
      },
    });

    let computeSet!: ReturnType<typeof useZoneApportionment>['computeSet'];
    function Harness(): null {
      ({ computeSet } = useZoneApportionment());
      return null;
    }
    render(<Harness />);
    await assert.rejects(async () => { await computeSet(ZONE_SET); }, /changed/);
    assert.equal(useViewerStore.getState().zoneApportionment.size, 0);
    cleanup();

    // Also verify ZoneWriteBackControl refuses to write when zones change during its async readback.
    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ editEnabled: true, zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();
    const store2 = model().ifcDataStore;
    const origBacking2 = getOpfsAnalysisBacking(store2);
    assert.ok(origBacking2);
    let readDone!: () => void;
    const readSettled = new Promise<void>((resolve) => { readDone = resolve; });
    setOpfsAnalysisBacking(store2, {
      ...origBacking2,
      readMeshes: async () => {
        const meshes = await origBacking2.readMeshes();
        useViewerStore.setState({ zoneSets: [] });
        queueMicrotask(readDone);
        return meshes;
      },
    });
    const rendered = render(<ZoneWriteBackControl zoneSet={ZONE_SET} />);
    const buttons = [...rendered.container.querySelectorAll('button')];
    const writeBtn = buttons.find((b) => /write/i.test(b.textContent ?? ''));
    assert.ok(writeBtn, 'write-back button rendered');
    assert.equal(writeBtn.disabled, false, 'write-back button is enabled in edit mode');
    await act(async () => {
      writeBtn.click();
      await readSettled;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.equal(useViewerStore.getState().mutationViews.get(MODEL)?.getMutations().length ?? 0, 0);
    cleanup();
  });

  it('zones.writeback.prepare and apply succeed on a fresh reopened straddler and refuse if moved after prepare', async () => {
    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ editEnabled: true, zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();

    const prepareOp = zoneWriteOperations.find((op) => op.id === 'zones.writeback.prepare');
    const applyOp = zoneWriteOperations.find((op) => op.id === 'zones.writeback.apply');
    assert.ok(prepareOp && applyOp);

    const host = {} as OperationExecutionContext['host'];
    const ctx: OperationExecutionContext = {
      host,
      signal: new AbortController().signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: { create: async () => ({ artifact_id: 'a', filename: 'a', mime_type: 'application/octet-stream', bytes: 0 }) } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    };

    const rawPreview = await prepareOp.execute(
      { set_id: ZONE_SET.id, model_ids: [MODEL], basis: 'mesh', action: 'write' },
      ctx,
    ) as { native_json: string };
    const preview = JSON.parse(rawPreview.native_json) as { token: string; row_count: number; rows: Array<{ ExpressId: number; VolumeM3: number | null }> };
    assert.ok(preview.token);
    const wall2Rows = preview.rows.filter((r) => r.ExpressId === 2);
    assert.equal(wall2Rows.length, 2, 'Wall 2 has two zone rows in the preview');
    assert.deepEqual(wall2Rows.map((r) => Math.round((r.VolumeM3 ?? 0) * 100)), [50, 50]);

    // Translating between prepare and apply must refuse as stale.
    translateModelX(0.25);
    await assert.rejects(
      applyOp.execute({ token: preview.token }, ctx),
      /changed after review/i,
    );

    // Re-preparing after the translation succeeds and applies cleanly with the new 25/75 shares.
    recomputeZoneAssignmentsNow();
    const rawPreview2 = await prepareOp.execute(
      { set_id: ZONE_SET.id, model_ids: [MODEL], basis: 'mesh', action: 'write' },
      ctx,
    ) as { native_json: string };
    const preview2 = JSON.parse(rawPreview2.native_json) as { token: string; rows: Array<{ ExpressId: number; VolumeM3: number | null }> };
    const wall2Moved = preview2.rows.filter((r) => r.ExpressId === 2).map((r) => Math.round((r.VolumeM3 ?? 0) * 100)).sort((a, b) => a - b);
    assert.deepEqual(wall2Moved, [25, 75]);
    const applied = await applyOp.execute({ token: preview2.token }, ctx) as { native_json: string };
    assert.ok(JSON.parse(applied.native_json).summary.written > 0);
  });

  it('zoneEvaluationIsCurrent stops collecting once the 10,000-element cap is exceeded', async () => {
    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();
    assert.equal(zoneEvaluationIsCurrent(useViewerStore.getState()), true);

    const store = model().ifcDataStore;
    const origBacking = getOpfsAnalysisBacking(store);
    assert.ok(origBacking);
    let visited = 0;
    const box = { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] };
    const largeEvidence: typeof origBacking.flatEvidence = Array.from({ length: 10_500 }, (_, i) => ({
      expressId: 1000 + i,
      get placementAabb() {
        visited++;
        return box;
      },
    }));
    setOpfsAnalysisBacking(store, { ...origBacking, flatEvidence: largeEvidence });

    assert.equal(zoneEvaluationIsCurrent(useViewerStore.getState()), false);
    assert.ok(visited <= 10_005, `expected early stop at 10,000 elements, visited ${visited}`);
  });
});
