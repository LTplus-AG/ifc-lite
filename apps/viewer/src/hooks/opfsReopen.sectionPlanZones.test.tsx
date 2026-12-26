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
import { IfcTypeEnum, PropertyValueType } from '@ifc-lite/data';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import { GEOM_CLASS_INSTANCED_TYPE } from '@ifc-lite/geometry/geometry-class';
import type { ListDefinition } from '@ifc-lite/lists';
import { ToolErrorCode, ToolExecutionError } from '@ifc-lite/mcp/browser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { ProjectUnits } from '@ifc-lite/parser';
import { Rule } from '@ifc-lite/rules';
import { rotatePlacements, placementFor } from '@/lib/model-placement/state';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import type { Workplane } from '@/lib/commands/modeling/types';
import type { SplitMeshByZonesFn } from '@/lib/zones/split';
import { ZONE_PROPERTY_NAMES, ZONE_SET_NAME_PREFIX, zonePropertySetName, type Zone, type ZoneSet } from '@/lib/zones';
import { zoneEvaluationIsCurrent } from '@/lib/zones/evaluation-owner';
import { ModelShapesChangedError } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneDrawn } from '@/lib/geometry-backing/stored-scene-read';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref';
import { selectModelMeshes } from '@/lib/type-view-visibility';
import { runZoneSplitBatch } from '@/workers/zoneSplit.worker';
import { usePlanCut, usePlanCutDrawing, type PlanCutResult } from '@/components/viewer/plan/usePlanCut';
import { ZoneWriteBackControl } from '@/components/viewer/ZoneWriteBackControl';
import { ZonesPanel } from '@/components/viewer/ZonesPanel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { zoneOperations } from '@/lib/agent-tools/operations/authoring-zones';
import { zoneWriteOperations } from '@/lib/agent-tools/operations/authoring-zone-writes';
import { createListDataProvider } from '@/lib/lists/adapter';
import { executeNativeList } from '@/lib/lists/execute-native-list';
import { ZONE_MODE_VOLUME_LABEL } from '@/lib/lists/list-condition-fields';
import { prepareListTable } from '@/lib/document/prepare-list-table';
import { useListProviders } from '@/components/viewer/lists/useListProviders';
import { ListPanel } from '@/components/viewer/lists/ListPanel';
import { downloadListWorkbook } from '@/components/viewer/lists/download-list-workbook';
import { registerLocale, setLocale } from '@/i18n';
import { resolve as resolveMessage } from '@/i18n/registry';
import { useDocumentTables } from '@/components/viewer/document/useDocumentTables';
import { DOCUMENT_VERSION, type DocumentSpec } from '@/lib/document/types';
import type { TableState } from '@/lib/document/resolve-table';
import { selectionAdapter } from '@/lib/assistant/adapters/selection';
import { selectedZoneVolumeBreakdowns } from '@/lib/assistant/adapters/zone-volume-bases';
import { zonesAdapter } from '@/lib/assistant/adapters/zones';
import type { OperationExecutionContext } from '@/lib/agent-tools/operations/contract';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore, type FederatedModel } from '@/store/index';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { cleanup, click, render, waitFor } from '@/test/render';
import { disk, editable, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, wall } from '@/test/reopened-model-fixture';
import { useDrawingGeneration } from './useDrawingGeneration';
import { useExtraSectionCaps } from './useExtraSectionCaps';
import { gatherProvedVolumes, useZoneApportionment } from './useZoneApportionment';
import { recomputeZoneAssignmentsNow, useZoneAssignmentSync } from './useZoneAssignmentSync';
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
    pendingMeshEdits: null,
    pendingMeshRemovals: null,
    pendingMeshTranslations: null,
    pendingMeshRotations: null,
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

/** Extract sorted quantized vertex coordinates from every primitive in a GLB so geometry equality is checked directly. */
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
  const verts: string[] = [];
  for (const mesh of gltf.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const coords = floats(primitive.attributes.POSITION);
      for (let i = 0; i + 2 < coords.length; i += 3) {
        verts.push(`${coords[i]},${coords[i + 1]},${coords[i + 2]}`);
      }
    }
  }
  return verts.sort();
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
    const firstVerts = await exportAll();
    // Wall 5 owns both flat box [20..21] and instanced box [-0.5..0.5], both inside ALL_ZONE.
    assert.ok(firstVerts.some((v) => v.startsWith('-500,')), 'instanced part of shared Wall 5 is exported');
    assert.ok(firstVerts.some((v) => v.startsWith('20000,')), 'flat part of shared Wall 5 is exported');

    await reopen();
    const reopenedVerts = await exportAll();
    assert.deepEqual(reopenedVerts, firstVerts, 'reopened whole-element GLB preserves both flat and instanced parts of Wall 5');
  });

  it('recomputes cached zone shares for CSV and write-back after translating a reopened model', async () => {
    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();

    let csvBefore = '';
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', (bytes) => { csvBefore = new TextDecoder().decode(bytes); });
    assert.match(csvBefore, /Wall 2,Takt,Zone A,Zone A,true,0\.5,0\.5,1,mesh/);

    // Translate Wall 2 from [0.5..1.5] (50/50) to [0.75..1.75] (25% in Zone A, 75% in Zone B).
    translateModelX(0.25);
    recomputeZoneAssignmentsNow();

    let csvAfter = '';
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', (bytes) => { csvAfter = new TextDecoder().decode(bytes); });
    assert.notEqual(csvAfter, csvBefore);
    assert.match(csvAfter, /Wall 2,Takt,Zone A,Zone B,true,0\.25,0\.25,1,mesh/);
    assert.match(csvAfter, /Wall 2,Takt,Zone B,Zone B,true,0\.75,0\.75,1,mesh/);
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
    const rendered = render(<TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>);
    const buttons = [...rendered.querySelectorAll('button')];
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

  it('#14770/#14752 plan cut, zone assignments, apportionment and GLB split wait during storedSceneRead and match after publish', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = useViewerStore.getState().models.get(MODEL)!;

    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      recomputeZoneAssignmentsNow();
      assert.equal(useViewerStore.getState().zoneAssignments.size, 0, 'zone assignments skip while storedSceneRead is active');

      const planBox: { latest: PlanCutResult | null } = { latest: null };
      const computeRef: { fn: ReturnType<typeof useZoneApportionment>['computeSet'] | null } = { fn: null };
      const Harness = (): null => {
        planBox.latest = usePlanCut(MODEL, 1, PLAN_WORKPLANE);
        computeRef.fn = useZoneApportionment().computeSet;
        return null;
      };
      render(<Harness />);
      assert.ok(computeRef.fn);
      assert.equal(planBox.latest?.loading, true, 'plan cut stays loading while storedSceneRead is active');
      assert.equal(planBox.latest?.settled, false);

      let emitted: Uint8Array | null = null;
      let settledCount = 0;
      const apportionP = computeRef.fn(ZONE_SET).then((v) => { settledCount += 1; return v; });
      const exportP = exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress),
        emit: (bytes) => { emitted = bytes; },
      }).then((v) => { settledCount += 1; return v; });

      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(settledCount, 0, 'zone apportionment and GLB split wait while storedSceneRead is active');
      assert.equal(emitted, null);

      act(() => {
        useViewerStore.setState({
          models: new Map([[MODEL, reopenedModel]]),
          ifcDataStore: reopenedModel.ifcDataStore,
          geometryResult: reopenedModel.geometryResult,
        });
        endRead(true);
      });

      const [apportionment, exportResult] = await Promise.all([apportionP, exportP]);
      const wall2 = apportionment.byElement.get(2);
      assert.ok(wall2, 'straddler wall 2 apportioned after storedSceneRead publishes');
      assert.equal(exportResult.ok, true, 'zone GLB split succeeds after storedSceneRead publishes');
      assert.ok(emitted && (emitted as Uint8Array).byteLength > 0);

      await waitFor(() => Boolean(planBox.latest?.settled && !planBox.latest.loading), 'plan cut settles after publish', 3000);
      assert.equal(planBox.latest?.failed, false);
      const cutIds = [...new Set((planBox.latest?.polygons ?? []).map((p) => p.entityId))].sort((a, b) => a - b);
      assert.deepEqual(cutIds, [1, 2, 5]);
    } finally {
      endRead(true);
      cleanup();
    }
  });

  it('#14770/#14752 plan cut, zone apportionment and GLB split refuse without publishing when storedSceneRead is withdrawn', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = useViewerStore.getState().models.get(MODEL)!;

    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const planBox: { latest: PlanCutResult | null } = { latest: null };
      const computeRef: { fn: ReturnType<typeof useZoneApportionment>['computeSet'] | null } = { fn: null };
      const Harness = (): null => {
        planBox.latest = usePlanCut(MODEL, 1, PLAN_WORKPLANE);
        computeRef.fn = useZoneApportionment().computeSet;
        return null;
      };
      render(<Harness />);
      assert.ok(computeRef.fn);
      assert.equal(planBox.latest?.loading, true, 'plan cut stays loading while storedSceneRead is active');
      assert.equal(planBox.latest?.settled, false);

      let emitted: Uint8Array | null = null;
      const apportionP = computeRef.fn(ZONE_SET);
      const exportP = exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress),
        emit: (bytes) => { emitted = bytes; },
      });

      act(() => { endRead(false); });

      await assert.rejects(apportionP, ModelShapesChangedError);
      await assert.rejects(exportP, ModelShapesChangedError);
      assert.equal(emitted, null, 'no partial GLB emitted when storedSceneRead is withdrawn');
      assert.equal(useViewerStore.getState().zoneApportionment.size, 0);

      await waitFor(() => Boolean(planBox.latest && !planBox.latest.loading), 'plan cut clears loading on withdrawal', 2000);
      assert.equal(planBox.latest?.loading, false);
      assert.equal(planBox.latest?.polygons.length, 0);
    } finally {
      endRead(false);
      cleanup();
    }
  });

  it('zones.apportion waits for storedSceneRead, refreshes straddlers, and refuses as stale on withdrawal', async () => {
    const apportionOp = zoneOperations.find((op) => op.id === 'zones.apportion');
    assert.ok(apportionOp);
    const makeCtx = (): OperationExecutionContext => ({
      host: {} as OperationExecutionContext['host'],
      signal: new AbortController().signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: { create: async () => ({ artifact_id: 'a', filename: 'a', mime_type: 'application/octet-stream', bytes: 0 }) } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    });

    await firstOpening([]);
    await reopen();
    const reopenedModel = useViewerStore.getState().models.get(MODEL)!;
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      let settled = false;
      const opP = (apportionOp.execute({ set_id: ZONE_SET.id }, makeCtx()) as Promise<{ native_json: string }>)
        .then((res) => { settled = true; return res; });
      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(settled, false, 'zones.apportion waits while storedSceneRead is active');

      useViewerStore.setState({
        models: new Map([[MODEL, reopenedModel]]),
        ifcDataStore: reopenedModel.ifcDataStore,
        geometryResult: reopenedModel.geometryResult,
      });
      endRead(true);

      const raw = await opP;
      const parsed = JSON.parse(raw.native_json) as { apportioned_count: number; refused_count: number };
      assert.equal(parsed.apportioned_count, 1, 'Wall 2 is apportioned after storedSceneRead publishes');
      assert.equal(parsed.refused_count, 0);
      assert.ok(useViewerStore.getState().zoneApportionment.get(ZONE_SET.id)?.byElement.has(2));
    } finally {
      endRead(true);
    }

    // Withdrawn storedSceneRead must fail as stale without storing an empty apportionment entry.
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endWithdrawn = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const opP = apportionOp.execute({ set_id: ZONE_SET.id }, makeCtx());
      endWithdrawn(false);
      await assert.rejects(
        opP,
        (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
      );
      assert.equal(useViewerStore.getState().zoneApportionment.size, 0);
    } finally {
      endWithdrawn(false);
    }
  });

  it('zone table export waits for a second model in storedSceneRead even when the first model has a fresh cached entry', async () => {
    await firstOpening([]);
    const baseModelA = useViewerStore.getState().models.get(MODEL)!;
    const wallA = { ...wall(102, 0.5, [0, 1, 0, 1]), geometryVolume: 1 };
    const modelA = {
      ...baseModelA,
      id: 'model-a',
      name: 'model-a',
      idOffset: 100,
      maxExpressId: 7,
      geometryResult: { ...baseModelA.geometryResult!, meshes: [wallA] },
    };

    const reopenedScene = await reopen();
    const reopenedModelB = useViewerStore.getState().models.get(MODEL)!;
    const renderer = getGlobalRenderer()!;
    reopenedScene.queueMeshes([wallA]);
    reopenedScene.flushPending(renderer.getGPUDevice()!, renderer.getPipeline()!, 10);

    const placeholderB: FederatedModel = { ...reopenedModelB, ifcDataStore: null, geometryResult: null };
    useViewerStore.setState({
      models: new Map<string, FederatedModel>([['model-a', modelA], [MODEL, placeholderB]]),
      ifcDataStore: modelA.ifcDataStore,
      geometryResult: modelA.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});
    const cachedBefore = useViewerStore.getState().zoneApportionment.get(ZONE_SET.id);
    assert.ok(cachedBefore?.byElement.has(102), 'Model A straddler is cached before Model B finishes reading');
    assert.equal(cachedBefore?.byElement.has(2), false);

    const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      let csv = '';
      let settled = false;
      const exportP = exportZoneTable(ZONE_SET, 'mesh', 'csv', (bytes) => {
        csv = new TextDecoder().decode(bytes);
      }).then((res) => { settled = true; return res; });

      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(settled, false, 'exportZoneTable must wait for Model B instead of serving Model A cached entry');

      useViewerStore.setState({
        models: new Map([['model-a', modelA], [MODEL, reopenedModelB]]),
      });
      endRead(true);

      await exportP;
      const entryAfter = useViewerStore.getState().zoneApportionment.get(ZONE_SET.id);
      assert.ok(entryAfter?.byElement.has(102), 'Model A straddler remains apportioned');
      assert.ok(entryAfter?.byElement.has(2), 'Model B straddler is apportioned after storedSceneRead publishes');
      assert.match(csv, /model-a/);
      assert.match(csv, /house/);
    } finally {
      endRead(true);
    }
  });

  it('zones.table.export waits before capturing export inputs so publish does not turn a valid export stale', async () => {
    const tableExportOp = zoneOperations.find((op) => op.id === 'zones.table.export');
    assert.ok(tableExportOp);
    const created: Array<{ filename: string; data: Uint8Array | string }> = [];
    const makeCtx = (): OperationExecutionContext => ({
      host: {} as OperationExecutionContext['host'],
      signal: new AbortController().signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: {
        create: async (req: { filename: string; mimeType: string; data: Uint8Array | string }) => {
          created.push({ filename: req.filename, data: req.data });
          const bytes = typeof req.data === 'string' ? req.data.length : req.data.byteLength;
          return { artifact_id: 'a-csv', filename: req.filename, mime_type: req.mimeType, bytes };
        },
      } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    });

    await firstOpening([]);
    await reopen();
    const reopenedModel = useViewerStore.getState().models.get(MODEL)!;
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      let settled = false;
      const opP = (tableExportOp.execute({ set_id: ZONE_SET.id, basis: 'mesh', format: 'csv' }, makeCtx()) as Promise<{ native_json: string }>)
        .then((res) => { settled = true; return res; });
      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(settled, false, 'zones.table.export waits while storedSceneRead is active');

      useViewerStore.setState((state) => ({
        models: new Map([[MODEL, reopenedModel]]),
        ifcDataStore: reopenedModel.ifcDataStore,
        geometryResult: reopenedModel.geometryResult,
        geometryContentVersion: state.geometryContentVersion + 1,
      }));
      endRead(true);

      const raw = await opP;
      const parsed = JSON.parse(raw.native_json) as { artifact: { artifact_id: string; bytes: number } | null };
      assert.ok(parsed.artifact && parsed.artifact.bytes > 0);
      assert.equal(created.length, 1);
      const csv = typeof created[0].data === 'string' ? created[0].data : new TextDecoder().decode(created[0].data);
      assert.match(csv, /Wall 2,Takt,Zone A,Zone A,true,0\.5,0\.5,1,mesh/);
    } finally {
      endRead(true);
    }

    // Withdrawn storedSceneRead must fail as stale without emitting an artifact.
    created.length = 0;
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endWithdrawn = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const opP = tableExportOp.execute({ set_id: ZONE_SET.id, basis: 'mesh', format: 'csv' }, makeCtx());
      endWithdrawn(false);
      await assert.rejects(
        opP,
        (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
      );
      assert.equal(created.length, 0);
    } finally {
      endWithdrawn(false);
    }
  });

  it('debounced useZoneAssignmentSync recompute past 200 ms does not falsely fail apportionment or write-back', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = model();
    const origBacking = getOpfsAnalysisBacking(reopenedModel.ifcDataStore)!;
    let onReadDone: (() => void) | null = null;
    setOpfsAnalysisBacking(reopenedModel.ifcDataStore, {
      ...origBacking,
      readMeshes: async () => {
        await new Promise((resolve) => setTimeout(resolve, 260));
        const meshes = await origBacking.readMeshes();
        queueMicrotask(() => { onReadDone?.(); });
        return meshes;
      },
    });

    const placeholder = { ...reopenedModel, ifcDataStore: null, geometryResult: null };
    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, placeholder]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      mutationViews: new Map(),
    });

    let computeSetFn!: ReturnType<typeof useZoneApportionment>['computeSet'];
    function Harness() {
      useZoneAssignmentSync();
      computeSetFn = useZoneApportionment().computeSet;
      return <TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>;
    }
    const rendered = render(<Harness />);

    // Part 1: computeSet survives the 200 ms debounced zoneAssignments Map replacement mid-read.
    const endRead1 = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const apportionP = computeSetFn(ZONE_SET);
      act(() => {
        useViewerStore.setState({
          models: new Map([[MODEL, reopenedModel]]),
          ifcDataStore: reopenedModel.ifcDataStore,
          geometryResult: reopenedModel.geometryResult,
        });
        endRead1(true);
      });
      const entry = await apportionP;
      assert.ok(entry.byElement.has(2), 'apportionment succeeds across 200 ms debounced assignment sync');
    } finally {
      endRead1(true);
    }

    // Part 2: ZoneWriteBackControl Write survives the same 200 ms debounced recompute.
    act(() => {
      useViewerStore.setState({
        models: new Map([[MODEL, placeholder]]),
        ifcDataStore: null,
        geometryResult: null,
        zoneAssignments: new Map(),
        zoneApportionment: new Map(),
        mutationViews: new Map(),
      });
    });
    const writeBtn = [...rendered.querySelectorAll('button')].find((b) => /write to model/i.test(b.textContent ?? ''));
    assert.ok(writeBtn, 'Write to model button rendered');
    const readSettled = new Promise<void>((resolve) => { onReadDone = resolve; });
    const endRead2 = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      act(() => { writeBtn.click(); });
      act(() => {
        useViewerStore.setState({
          models: new Map([[MODEL, reopenedModel]]),
          ifcDataStore: reopenedModel.ifcDataStore,
          geometryResult: reopenedModel.geometryResult,
        });
        endRead2(true);
      });
      await readSettled;
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.ok(
        (useViewerStore.getState().mutationViews.get(MODEL)?.getMutations().length ?? 0) > 0,
        'ZoneWriteBackControl writes properties across 200 ms debounced assignment sync',
      );
    } finally {
      endRead2(true);
      cleanup();
    }
  });

  it('plan cut excludes type-library shapes from meshLimit on a freshly opened model', async () => {
    await firstOpening([]);
    const current = model();
    const typeShapes = Array.from({ length: 5 }, (_, idx) => ({
      ...wall(100 + idx, 10 + idx, [0.5, 0.5, 0.5, 1]),
      geometryClass: GEOM_CLASS_INSTANCED_TYPE,
    }));
    const combinedMeshes = [...current.geometryResult.meshes, ...typeShapes];
    useViewerStore.setState({
      models: new Map([[MODEL, { ...current, geometryResult: { ...current.geometryResult, meshes: combinedMeshes } }]]),
      geometryResult: { ...current.geometryResult, meshes: combinedMeshes },
    });
    const placedOnly = selectModelMeshes(combinedMeshes);
    assert.equal(placedOnly.length, 3);
    assert.equal(combinedMeshes.length, 8);

    let latest: PlanCutResult | null = null;
    const req = {
      key: 'type-library-limit-check',
      scope: `${MODEL}:1`,
      modelId: MODEL,
      hasStoredMeshes: false,
      meshes: placedOnly,
      cutY: 0.5,
      map: (x: number, z: number): [number, number] => [x, z],
      meshLimit: 5,
    };
    function Harness(): null {
      latest = usePlanCutDrawing(req);
      return null;
    }
    render(<Harness />);
    await waitFor(() => Boolean(latest?.settled && !latest.loading), 'plan cut settles with type shapes filtered', 3000);
    assert.equal(latest!.simplified, false, 'type-library shapes must not trigger simplified fallback');
    assert.equal(latest!.failed, false);
    const cutIds = [...new Set(latest!.polygons.map((p) => p.entityId))].sort((a, b) => a - b);
    assert.deepEqual(cutIds, [1, 2, 5]);
    cleanup();
  });

  it('ZoneWriteBackControl spatial-zone emission waits during storedSceneRead and clears loading on withdrawal', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = useViewerStore.getState().models.get(MODEL)!;
    const placeholder = { ...reopenedModel, ifcDataStore: null, geometryResult: null };

    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, placeholder]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      mutationViews: new Map(),
    });
    const rendered = render(<TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>);
    const emitBtn = [...rendered.querySelectorAll('button')].find((b) => /write zones to ifc/i.test(b.textContent ?? ''));
    assert.ok(emitBtn, 'Write zones to IFC button rendered');

    const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      act(() => { emitBtn.click(); });
      assert.equal(emitBtn.disabled, true, 'emit button disables while waiting for storedSceneRead');
      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(useViewerStore.getState().mutationViews.size, 0, 'does not emit before storedSceneRead publishes');

      act(() => {
        useViewerStore.setState({
          models: new Map([[MODEL, reopenedModel]]),
          ifcDataStore: reopenedModel.ifcDataStore,
          geometryResult: reopenedModel.geometryResult,
        });
        endRead(true);
      });
      await waitFor(() => !emitBtn.disabled, 'emit button re-enables after publish', 2000);
      assert.ok(useViewerStore.getState().zoneAssignments.size > 0, 'assignments refreshed after storedSceneRead');
      assert.ok(useViewerStore.getState().mutationViews.has(MODEL), 'spatial-zone emission reached published model');
    } finally {
      endRead(true);
    }

    // Withdrawn storedSceneRead clears emitting loading state without touching mutationViews.
    act(() => {
      useViewerStore.setState({
        models: new Map([[MODEL, placeholder]]),
        ifcDataStore: null,
        geometryResult: null,
        zoneAssignments: new Map(),
        zoneApportionment: new Map(),
        mutationViews: new Map(),
      });
    });
    const endWithdrawn = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      act(() => { emitBtn.click(); });
      assert.equal(emitBtn.disabled, true);
      act(() => { endWithdrawn(false); });
      await waitFor(() => !emitBtn.disabled, 'emit button clears loading state on withdrawal', 2000);
      assert.equal(useViewerStore.getState().mutationViews.size, 0);
    } finally {
      endWithdrawn(false);
      cleanup();
    }
  });

  it('zones.apportion honors AbortSignal cancellation during storedSceneRead without waiting for read completion', async () => {
    const apportionOp = zoneOperations.find((op) => op.id === 'zones.apportion');
    assert.ok(apportionOp);
    await firstOpening([]);
    await reopen();
    const reopenedModel = useViewerStore.getState().models.get(MODEL)!;
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const controller = new AbortController();
    const ctx: OperationExecutionContext = {
      host: {} as OperationExecutionContext['host'],
      signal: controller.signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: { create: async () => ({ artifact_id: 'a', filename: 'a', mime_type: 'application/octet-stream', bytes: 0 }) } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    };
    const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
    let pending: Promise<unknown> | null = null;
    try {
      let settled = false;
      pending = Promise.resolve(apportionOp.execute({ set_id: ZONE_SET.id }, ctx))
        .finally(() => { settled = true; });
      // Wait for dynamic imports to settle so execution is genuinely paused in awaitZoneSceneReady.
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(settled, false, 'zones.apportion is suspended waiting on storedSceneRead');
      controller.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        pending.then(
          (value) => ({ status: 'resolved' as const, value }),
          (reason: unknown) => ({ status: 'rejected' as const, reason }),
        ),
        new Promise<{ status: 'pending' }>((resolve) => {
          timer = setTimeout(() => resolve({ status: 'pending' }), 50);
        }),
      ]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
      assert.equal(outcome.status, 'rejected', 'aborting during storedSceneRead must reject immediately');
      assert.ok(
        outcome.reason instanceof ToolExecutionError && outcome.reason.code === ToolErrorCode.CANCELLED,
        `expected CANCELLED ToolExecutionError, got ${String(outcome.reason)}`,
      );
      assert.equal(useViewerStore.getState().zoneApportionment.size, 0);
    } finally {
      endRead(true);
      await pending?.catch(() => { /* swallow-ok: rejected cancellation already asserted above */ });
    }
  });

  it('usePlanCut is not blocked by an unrelated peer model storedSceneRead and does not re-read stored meshes when a peer opens', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = model();
    const backing = getOpfsAnalysisBacking(reopenedModel.ifcDataStore)!;
    let reads = 0;
    const origReadMeshes = backing.readMeshes.bind(backing);
    setOpfsAnalysisBacking(reopenedModel.ifcDataStore, {
      ...backing,
      readMeshes: async () => { reads += 1; return origReadMeshes(); },
    });
    const endPeer = storedSceneDrawn({ id: 'unrelated-peer', name: 'unrelated-peer' });
    try {
      let latest: PlanCutResult | null = null;
      const Harness = (): null => {
        latest = usePlanCut(MODEL, 1, PLAN_WORKPLANE);
        return null;
      };
      render(<Harness />);
      await waitFor(() => Boolean(latest?.settled && !latest.loading), 'plan cut settles while peer storedSceneRead is pending', 3000);
      assert.equal(latest!.failed, false);
      const cutIds = [...new Set(latest!.polygons.map((p) => p.entityId))].sort((a, b) => a - b);
      assert.deepEqual(cutIds, [1, 2, 5]);
      const readsAfterSettle = reads;
      assert.equal(readsAfterSettle, 1, 'stored meshes read once for target model');

      // Peer settling and a second peer starting/ending must not retrigger target model plan cut.
      act(() => { endPeer(true); });
      const endPeer2 = storedSceneDrawn({ id: 'unrelated-peer-2', name: 'unrelated-peer-2' });
      act(() => { endPeer2(true); });
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(reads, readsAfterSettle, 'unrelated peer storedSceneRead transitions do not re-read stored meshes');
    } finally {
      endPeer(true);
      cleanup();
    }
  });

  it('2D section drawing keeps reopened stored meshes and partitions a peer model resident colour-merged mesh 1:1', async () => {
    await firstOpening([]);
    await reopen();
    const modelA = model();
    // Peer model B with offset 1000 carrying one resident colour-merged mesh (global 1001 deleted, 1002 surviving).
    const peerPrimary = { ...wall(1001, 6, [1, 0, 0, 1]), modelIndex: 1 };
    const peerSecondary = { ...wall(1002, 8, [0, 1, 0, 1]), modelIndex: 1 };
    const pVerts = peerPrimary.positions.length / 3;
    const sVerts = peerSecondary.positions.length / 3;
    const positions = new Float32Array(peerPrimary.positions.length + peerSecondary.positions.length);
    positions.set(peerPrimary.positions, 0);
    positions.set(peerSecondary.positions, peerPrimary.positions.length);
    const normals = new Float32Array(peerPrimary.normals.length + peerSecondary.normals.length);
    normals.set(peerPrimary.normals, 0);
    normals.set(peerSecondary.normals, peerPrimary.normals.length);
    const indices = new Uint32Array(peerPrimary.indices.length + peerSecondary.indices.length);
    indices.set(peerPrimary.indices, 0);
    for (let i = 0; i < peerSecondary.indices.length; i++) indices[peerPrimary.indices.length + i] = peerSecondary.indices[i] + pVerts;
    const entityIds = new Uint32Array(pVerts + sVerts);
    entityIds.fill(1001, 0, pVerts);
    entityIds.fill(1002, pVerts);
    const sharedPeerMesh = { ...peerPrimary, positions, normals, indices, entityIds };
    const peerStore = { ...modelA.ifcDataStore, source: modelA.ifcDataStore.source };
    const peerGeom = { ...modelA.geometryResult, meshes: [sharedPeerMesh] };
    const modelB = {
      ...modelA,
      id: 'peer-resident',
      name: 'peer-resident.ifc',
      idOffset: 1000,
      maxExpressId: 10,
      ifcDataStore: peerStore,
      geometryResult: peerGeom,
    };
    const combinedGeom = {
      ...modelA.geometryResult,
      meshes: [sharedPeerMesh],
      coordinateInfo: {
        ...modelA.geometryResult.coordinateInfo,
        shiftedBounds: { min: { x: -2, y: 0, z: -2 }, max: { x: 12, y: 2, z: 2 } },
      },
    };
    const peerView = editable();
    peerView.deleteEntity(1); // local 1 => global 1001 on peer-resident
    useViewerStore.setState({
      models: new Map([[MODEL, modelA], ['peer-resident', modelB]]),
      geometryResult: combinedGeom,
      mutationViews: new Map([['peer-resident', peerView]]),
    });

    const box: { drawing: Drawing2D | null; error: string | null } = { drawing: null, error: null };
    let trigger: (() => Promise<void>) | null = null;
    function Harness(): null {
      const { generateDrawing } = useDrawingGeneration({
        geometryResult: combinedGeom,
        ifcDataStore: null,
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
    await act(async () => { await trigger!(); });
    cleanup();
    assert.equal(box.error, null, `2D section drawing failed: ${box.error}`);
    const ids = [...new Set((box.drawing?.cutPolygons ?? []).map((p) => p.entityId))].sort((a, b) => a - b);
    assert.deepEqual(ids, [1, 2, 5, 1002], 'stored walls 1,2,5 and surviving peer secondary 1002 cut; deleted peer primary 1001 omitted');
  });

  it('zones.assign refuses and ZonesPanel warns when a reopened model is displaced', async () => {
    const assignOp = zoneOperations.find((op) => op.id === 'zones.assign');
    assert.ok(assignOp);
    await firstOpening([]);
    await reopen();
    useViewerStore.setState({
      zoneSets: [ZONE_SET],
      modelPlacement: rotatePlacements(useViewerStore.getState().modelPlacement, [MODEL], { angle: 0.5, pivot: [0, 0, 0] }),
    });
    const ctx: OperationExecutionContext = {
      host: {} as OperationExecutionContext['host'],
      signal: new AbortController().signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: { create: async () => ({ artifact_id: 'a', filename: 'a', mime_type: 'application/octet-stream', bytes: 0 }) } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    };
    await assert.rejects(
      Promise.resolve(assignOp.execute({}, ctx)),
      (err: unknown) => err instanceof ToolExecutionError
        && err.code === ToolErrorCode.UNSUPPORTED_OPERATION
        && err.details?.reason === 'unavailable',
      'zones.assign must refuse with unavailable when a reopened model is displaced',
    );

    const rendered = render(<TooltipProvider><ZonesPanel /></TooltipProvider>);
    try {
      const warning = rendered.querySelector('[data-zones-displaced-warning]');
      assert.ok(warning && warning.textContent && warning.textContent.includes(MODEL), 'ZonesPanel displays displaced model warning');
    } finally {
      cleanup();
    }
  });

  it('refuses write-back and spatial-zone emission with a user error when an existing model is replaced while a peer is reopening', async () => {
    await firstOpening([]);
    const baseModelA = useViewerStore.getState().models.get(MODEL)!;
    const wallA = { ...wall(102, 0.5, [0, 1, 0, 1]), geometryVolume: 1 };
    const reopenedScene = await reopen();
    const reopenedModelB = model();
    const renderer = getGlobalRenderer()!;
    reopenedScene.queueMeshes([wallA]);
    reopenedScene.flushPending(renderer.getGPUDevice()!, renderer.getPipeline()!, 10);

    const makeModelA = (ifcDataStore: FederatedModel['ifcDataStore'], name: string): FederatedModel => ({
      ...baseModelA,
      id: 'model-a',
      name,
      idOffset: 100,
      maxExpressId: 7,
      ifcDataStore,
      geometryResult: { ...baseModelA.geometryResult!, meshes: [wallA] },
    });
    const modelA = makeModelA(baseModelA.ifcDataStore, 'model-a.ifc');
    const replacementA = makeModelA({ ...baseModelA.ifcDataStore! } as FederatedModel['ifcDataStore'], 'replacement-a.ifc');
    const replacementA2 = makeModelA({ ...baseModelA.ifcDataStore! } as FederatedModel['ifcDataStore'], 'replacement-a2.ifc');
    const clearAllToasts = () => { for (const item of getToasts()) dismiss(item.id); };

    useViewerStore.setState({
      editEnabled: true,
      models: new Map([['model-a', modelA]]),
      ifcDataStore: modelA.ifcDataStore,
      geometryResult: modelA.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      mutationViews: new Map(),
    });
    recomputeZoneAssignmentsNow();
    clearAllToasts();

    const rendered = render(<TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>);
    try {
      const writeBtn = [...rendered.querySelectorAll('button')].find((b) => /write to model/i.test(b.textContent ?? ''));
      const emitBtn = [...rendered.querySelectorAll('button')].find((b) => /write zones to ifc/i.test(b.textContent ?? ''));
      assert.ok(writeBtn, 'Write to model button rendered');
      assert.ok(emitBtn, 'Write zones to IFC button rendered');

      // Part 1: click Write while B is pending, replace model A with a different writable model, then publish B.
      const endWrite = storedSceneDrawn({ id: MODEL, name: MODEL });
      try {
        act(() => { writeBtn.click(); });
        act(() => {
          useViewerStore.setState({
            models: new Map([['model-a', replacementA], [MODEL, reopenedModelB]]),
          });
          endWrite(true);
        });
        await waitFor(() => getToasts().length > 0, 'write-back settles after model A replacement');
        assert.ok(
          getToasts().some((item) => item.type === 'error'),
          'write-back must show an error toast when model A is replaced while B is reopening',
        );
        assert.equal(
          useViewerStore.getState().mutationViews.get('model-a')?.getMutations().length ?? 0,
          0,
          'replacement model A must receive no zone property writes',
        );
        assert.equal(
          useViewerStore.getState().mutationViews.get(MODEL)?.getMutations().length ?? 0,
          0,
          'peer model B must receive no partial zone property writes after model A replacement',
        );
      } finally {
        endWrite(true);
      }

      // Part 2: click Emit zones while B is pending, replace model A, then publish B.
      clearAllToasts();
      useViewerStore.setState({
        models: new Map([['model-a', modelA]]),
        ifcDataStore: modelA.ifcDataStore,
        geometryResult: modelA.geometryResult,
        mutationViews: new Map(),
      });
      recomputeZoneAssignmentsNow();
      const endEmit = storedSceneDrawn({ id: MODEL, name: MODEL });
      try {
        act(() => { emitBtn.click(); });
        act(() => {
          useViewerStore.setState({
            models: new Map([['model-a', replacementA2], [MODEL, reopenedModelB]]),
          });
          endEmit(true);
        });
        await waitFor(() => getToasts().length > 0, 'spatial-zone emission settles after model A replacement');
        assert.ok(
          getToasts().some((item) => item.type === 'error'),
          'spatial-zone emission must show an error toast when model A is replaced while B is reopening',
        );
        assert.equal(
          useViewerStore.getState().mutationViews.get('model-a')?.getMutations().length ?? 0,
          0,
          'replacement model A must receive no emitted spatial zones or sweeps',
        );
      } finally {
        endEmit(true);
      }
    } finally {
      clearAllToasts();
      cleanup();
    }
  });

  it('flushes stale debounced assignments immediately after endRead(true) and after model translation', async () => {
    await firstOpening([]);
    const baseModelA = useViewerStore.getState().models.get(MODEL)!;
    const wallA = { ...wall(102, 0.5, [0, 1, 0, 1]), geometryVolume: 1 };
    const modelA: FederatedModel = {
      ...baseModelA,
      id: 'model-a',
      name: 'model-a',
      idOffset: 100,
      maxExpressId: 7,
      geometryResult: { ...baseModelA.geometryResult!, meshes: [wallA] },
    };
    const reopenedScene = await reopen();
    const reopenedModelB = model();
    const renderer = getGlobalRenderer()!;
    reopenedScene.queueMeshes([wallA]);
    reopenedScene.flushPending(renderer.getGPUDevice()!, renderer.getPipeline()!, 10);
    const clearAllToasts = () => { for (const item of getToasts()) dismiss(item.id); };

    // Part 1: Model B publishes and calls endRead(true), and CSV export starts immediately before the 200 ms debounce.
    useViewerStore.setState({
      models: new Map([['model-a', modelA]]),
      ifcDataStore: modelA.ifcDataStore,
      geometryResult: modelA.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
    useViewerStore.setState({
      models: new Map([['model-a', modelA], [MODEL, reopenedModelB]]),
    });
    endRead(true);

    let csv = '';
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', (bytes) => {
      csv = new TextDecoder().decode(bytes);
    });
    assert.match(csv, /model-a/, 'CSV includes Model A');
    assert.match(csv, /house/, 'CSV immediately after endRead(true) must refresh assignments and include Model B');

    // Part 2: translate Model B out of all zones, then click Write immediately before the 200 ms debounce.
    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, reopenedModelB]]),
      ifcDataStore: reopenedModelB.ifcDataStore,
      geometryResult: reopenedModelB.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      mutationViews: new Map(),
    });
    recomputeZoneAssignmentsNow();
    assert.ok(useViewerStore.getState().zoneAssignments.size > 0, 'Model B initially assigned to zones');

    translateModelX(20); // moves walls 1, 2, 5 far outside Zone A and Zone B without waiting for 200 ms debounce
    clearAllToasts();
    const rendered = render(<TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>);
    try {
      const writeBtn = [...rendered.querySelectorAll('button')].find((b) => /write to model/i.test(b.textContent ?? ''));
      assert.ok(writeBtn, 'Write to model button rendered');
      act(() => { writeBtn.click(); });
      await waitFor(() => getToasts().length > 0, 'write-back settles after immediate post-translation click');
      assert.equal(
        useViewerStore.getState().mutationViews.get(MODEL)?.getMutations().length ?? 0,
        0,
        'write-back right after translation must refresh assignments and not save stale pre-translation membership',
      );
    } finally {
      clearAllToasts();
      cleanup();
    }
  });

  it('refuses GLB geometry export and CSV table export when a zone moves while waiting or before emitting', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = model();
    const movedZoneSet: ZoneSet = {
      ...ZONE_SET,
      zones: ZONE_SET.zones.map((z, idx) => (idx === 0 ? { ...z, center: [0.5, 0.5, 0.5] } : z)),
    };
    const clearAllToasts = () => { for (const item of getToasts()) dismiss(item.id); };

    // Part 1: move zone while GLB export waits for storedSceneRead publication.
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endGlbWait = storedSceneDrawn({ id: MODEL, name: MODEL });
    let glbEmitted = 0;
    let batchCalls = 0;
    try {
      const glbP = exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req) => { batchCalls += 1; return runZoneSplitBatch(fakeSplit, { ...req, zones: [...req.zones] }); },
        emit: () => { glbEmitted += 1; },
      });
      useViewerStore.setState({
        zoneSets: [movedZoneSet],
        models: new Map([[MODEL, reopenedModel]]),
        ifcDataStore: reopenedModel.ifcDataStore,
        geometryResult: reopenedModel.geometryResult,
      });
      endGlbWait(true);
      await assert.rejects(
        glbP,
        (err: unknown) => err instanceof ModelShapesChangedError,
        'GLB export must refuse with ModelShapesChangedError when a zone moves while waiting for publication',
      );
      assert.equal(glbEmitted, 0, 'GLB must not be emitted after zone moved while waiting');
      assert.equal(batchCalls, 0, 'GLB clipper must not run with mixed old zone and new assignments');
    } finally {
      endGlbWait(true);
    }

    // Part 2: move zone while GLB export worker batch is in flight, before emitting.
    useViewerStore.setState({
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    glbEmitted = 0;
    await assert.rejects(
      exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req) => {
          useViewerStore.setState({ zoneSets: [movedZoneSet] });
          return runZoneSplitBatch(fakeSplit, { ...req, zones: [...req.zones] });
        },
        emit: () => { glbEmitted += 1; },
      }),
      (err: unknown) => err instanceof ModelShapesChangedError,
      'GLB export must refuse before emitting when a zone moves mid-batch',
    );
    assert.equal(glbEmitted, 0, 'GLB must not be emitted when zone moved mid-batch');

    // Part 3: move zone while CSV table export waits for storedSceneRead publication (direct + UI toast).
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endCsvWait = storedSceneDrawn({ id: MODEL, name: MODEL });
    let csvEmitted = 0;
    try {
      const csvP = exportZoneTable(ZONE_SET, 'mesh', 'csv', () => { csvEmitted += 1; });
      useViewerStore.setState({
        zoneSets: [movedZoneSet],
        models: new Map([[MODEL, reopenedModel]]),
        ifcDataStore: reopenedModel.ifcDataStore,
        geometryResult: reopenedModel.geometryResult,
      });
      endCsvWait(true);
      await assert.rejects(
        csvP,
        (err: unknown) => err instanceof ModelShapesChangedError,
        'CSV export must refuse with ModelShapesChangedError when a zone moves while waiting for publication',
      );
      assert.equal(csvEmitted, 0, 'CSV must not be emitted after zone moved while waiting');
    } finally {
      endCsvWait(true);
    }

    // Verify UI table export surfaces a user-facing error toast on refusal.
    clearAllToasts();
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const rendered = render(<TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>);
    const endUiCsvWait = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const csvBtn = [...rendered.querySelectorAll('button')].find((b) => /^\s*CSV\s*$/i.test(b.textContent ?? ''));
      assert.ok(csvBtn, 'CSV export button rendered');
      act(() => { csvBtn.click(); });
      act(() => {
        useViewerStore.setState({
          zoneSets: [movedZoneSet],
          models: new Map([[MODEL, reopenedModel]]),
          ifcDataStore: reopenedModel.ifcDataStore,
          geometryResult: reopenedModel.geometryResult,
        });
        endUiCsvWait(true);
      });
      await waitFor(() => getToasts().length > 0, 'CSV export settles after zone moves while waiting');
      assert.ok(
        getToasts().some((item) => item.type === 'error'),
        'CSV export must show an error toast when zone moves while waiting',
      );
    } finally {
      endUiCsvWait(true);
      clearAllToasts();
      cleanup();
    }
  });

  it('2D section drawing retries at the new place when a reopened model moves while stored meshes are read (#15287)', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = model();
    const origBacking = getOpfsAnalysisBacking(reopenedModel.ifcDataStore)!;
    let readCalls = 0;
    let signalFirstRead!: () => void;
    let releaseFirstRead!: () => void;
    const firstReadStarted = new Promise<void>((resolve) => { signalFirstRead = resolve; });
    const firstReadGate = new Promise<void>((resolve) => { releaseFirstRead = resolve; });
    setOpfsAnalysisBacking(reopenedModel.ifcDataStore, {
      ...origBacking,
      readMeshes: async () => {
        readCalls += 1;
        if (readCalls === 1) {
          signalFirstRead();
          await firstReadGate;
        }
        return origBacking.readMeshes();
      },
    });

    const box: { drawing: Drawing2D | null; status: string; error: string | null } = {
      drawing: null, status: 'idle', error: null,
    };
    let trigger: (() => Promise<void>) | null = null;
    const Harness = (): null => {
      const modelsMap = useViewerStore((s) => s.models);
      const { generateDrawing } = useDrawingGeneration({
        geometryResult: reopenedModel.geometryResult,
        ifcDataStore: null,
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
        models: modelsMap,
        panelVisible: false,
        activeTool: 'select',
        drawing: box.drawing,
        setDrawing: (d) => { box.drawing = d; },
        setDrawingStatus: (s) => { box.status = s; },
        setDrawingProgress: () => {},
        setDrawingError: (e) => { box.error = e; },
      });
      trigger = () => generateDrawing(false);
      return null;
    };

    const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    render(<Harness />);
    actEnv.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      const genP = trigger!();
      await firstReadStarted;
      useViewerStore.getState().openReposition([MODEL]);
      useViewerStore.getState().previewModelTranslation([25, 0, 0]);
      releaseFirstRead();
      await genP;

      assert.ok(readCalls >= 2, `expected stored-mesh read retry after mid-read move, got ${readCalls}`);
      assert.equal(box.error, null, `expected drawing retry to succeed without error, got ${box.error}`);
      assert.equal(box.status, 'ready');
      const wall1Xs = (box.drawing?.cutPolygons ?? [])
        .filter((p) => p.entityId === 1)
        .flatMap((p) => p.polygon.outer.map((pt) => pt.x));
      assert.ok(wall1Xs.length > 0, 'wall 1 cut polygon present after mid-read move retry');
      assert.ok(
        Math.min(...wall1Xs) >= 24.9 && Math.max(...wall1Xs) <= 26.1,
        `expected moved wall 1 cut at x in [25, 26], got [${Math.min(...wall1Xs)}, ${Math.max(...wall1Xs)}]`,
      );
    } finally {
      releaseFirstRead();
      actEnv.IS_REACT_ACT_ENVIRONMENT = true;
      cleanup();
    }
  });

  it('refreshes assignments synchronously after await on same-task translation and refuses a second storedSceneRead', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = model();
    const clearAllToasts = () => { for (const item of getToasts()) dismiss(item.id); };

    // Part 1: click Write zones to IFC (no read pending), then translate model outside all zones in the SAME task.
    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      mutationViews: new Map(),
    });
    recomputeZoneAssignmentsNow();
    assert.ok(useViewerStore.getState().zoneAssignments.size > 0, 'model initially inside zones');
    clearAllToasts();

    const rendered = render(<TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>);
    try {
      const emitBtn = [...rendered.querySelectorAll('button')].find((b) => /write zones to ifc/i.test(b.textContent ?? ''));
      assert.ok(emitBtn, 'Write zones to IFC button rendered');
      act(() => {
        emitBtn.click();
        translateModelX(20); // same synchronous task before emitZoneSpatialZonesAsync resumes after await
      });
      await waitFor(() => getToasts().length > 0, 'spatial-zone emission settles after same-task translation');
      assert.equal(
        useViewerStore.getState().mutationViews.get(MODEL)?.getMutations().length ?? 0,
        0,
        'same-task translation must flush assignments synchronously after await and emit no stale spatial zones',
      );
    } finally {
      clearAllToasts();
      cleanup();
    }

    // Part 2: start exportZoneGeometry (no read pending), then translate model outside all zones in the SAME task.
    translateModelX(0);
    recomputeZoneAssignmentsNow();
    let glbEmitted = 0;
    const glbP = exportZoneGeometry(ZONE_SET, 0, {
      split: fakeSplit,
      batch: async (req) => runZoneSplitBatch(fakeSplit, { ...req, zones: [...req.zones] }),
      emit: () => { glbEmitted += 1; },
    });
    translateModelX(20); // same synchronous task before runExport resumes after await
    const glbRes = await glbP;
    assert.equal(glbRes.ok, false, 'GLB export must flush same-task translation and produce no stale geometry');
    assert.equal(glbEmitted, 0, 'GLB must not be emitted for pre-translation membership');

    // Part 3: a second unexpected storedSceneRead starting while the first resolves must refuse instead of skipping flush.
    translateModelX(0);
    useViewerStore.setState({
      models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endB = storedSceneDrawn({ id: MODEL, name: MODEL });
    let endC: ((published: boolean) => void) | null = null;
    let csvEmitted = 0;
    try {
      const csvP = exportZoneTable(ZONE_SET, 'mesh', 'csv', () => { csvEmitted += 1; });
      useViewerStore.setState({
        models: new Map([[MODEL, reopenedModel]]),
        ifcDataStore: reopenedModel.ifcDataStore,
        geometryResult: reopenedModel.geometryResult,
      });
      endB(true);
      endC = storedSceneDrawn({ id: 'unexpected-model-c', name: 'unexpected-model-c' });
      await assert.rejects(
        csvP,
        (err: unknown) => err instanceof ModelShapesChangedError,
        'a second unexpected storedSceneRead starting as the first settles must refuse with ModelShapesChangedError',
      );
      assert.equal(csvEmitted, 0, 'CSV must not emit when a second storedSceneRead interrupts flush');
    } finally {
      endB(true);
      endC?.(false);
    }
  });

  it('zone agent tools refuse with STATE_CHANGED when a zone keeps its ID and moves while waiting', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = model();
    const movedZoneSet: ZoneSet = {
      ...ZONE_SET,
      zones: ZONE_SET.zones.map((z, idx) => (idx === 0 ? { ...z, center: [0.5, 0.5, 0.5] } : z)),
    };
    const tableExportOp = zoneOperations.find((op) => op.id === 'zones.table.export')!;
    const apportionOp = zoneOperations.find((op) => op.id === 'zones.apportion')!;
    const prepareOp = zoneWriteOperations.find((op) => op.id === 'zones.writeback.prepare')!;
    const geomExportOp = zoneWriteOperations.find((op) => op.id === 'zones.geometry.export')!;
    let createdCount = 0;
    const makeCtx = (): OperationExecutionContext => ({
      host: {} as OperationExecutionContext['host'],
      signal: new AbortController().signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: {
        create: async (req: { filename: string; mimeType: string; data: Uint8Array | string }) => {
          createdCount += 1;
          const bytes = typeof req.data === 'string' ? req.data.length : req.data.byteLength;
          return { artifact_id: `a-${createdCount}`, filename: req.filename, mime_type: req.mimeType, bytes };
        },
      } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    });

    const resetPending = () => {
      useViewerStore.setState({
        editEnabled: true,
        models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
        ifcDataStore: null,
        geometryResult: null,
        zoneSets: [ZONE_SET],
        zoneAssignments: new Map(),
        zoneApportionment: new Map(),
      });
    };
    const publishMoved = (end: (ok: boolean) => void) => {
      useViewerStore.setState({
        zoneSets: [movedZoneSet],
        models: new Map([[MODEL, reopenedModel]]),
        ifcDataStore: reopenedModel.ifcDataStore,
        geometryResult: reopenedModel.geometryResult,
      });
      end(true);
    };

    // 1. zones.table.export
    resetPending();
    const end1 = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const p = Promise.resolve(tableExportOp.execute({ set_id: ZONE_SET.id, basis: 'mesh', format: 'csv' }, makeCtx()));
      publishMoved(end1);
      await assert.rejects(
        p,
        (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
        'zones.table.export must refuse with STATE_CHANGED when zone moves while waiting',
      );
      assert.equal(createdCount, 0, 'zones.table.export must not create artifact for moved zone');
    } finally { end1(true); }

    // 2. zones.apportion
    resetPending();
    const end2 = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const p = Promise.resolve(apportionOp.execute({ set_id: ZONE_SET.id }, makeCtx()));
      publishMoved(end2);
      await assert.rejects(
        p,
        (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
        'zones.apportion must refuse with STATE_CHANGED when zone moves while waiting',
      );
      assert.equal(useViewerStore.getState().zoneApportionment.size, 0);
    } finally { end2(true); }

    // 3. zones.writeback.prepare
    resetPending();
    const end3 = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const p = Promise.resolve(prepareOp.execute({ set_id: ZONE_SET.id, model_ids: [MODEL], basis: 'mesh', action: 'write' }, makeCtx()));
      publishMoved(end3);
      await assert.rejects(
        p,
        (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
        'zones.writeback.prepare must refuse with STATE_CHANGED when zone moves while waiting',
      );
    } finally { end3(true); }

    // 4. zones.geometry.export
    resetPending();
    const end4 = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const p = Promise.resolve(geomExportOp.execute({ set_id: ZONE_SET.id, zone_id: ZONE_SET.zones[0].id }, makeCtx()));
      publishMoved(end4);
      await assert.rejects(
        p,
        (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
        'zones.geometry.export must refuse with STATE_CHANGED when zone moves while waiting',
      );
      assert.equal(createdCount, 0);
    } finally { end4(true); }
  });

  it('useZoneAssignmentSync timer and immediate post-drain export pick up scene drain, and pending mesh edits refuse', async () => {
    await firstOpening([]);
    const baseModel = model();
    const renderer = getGlobalRenderer()!;
    const scene = renderer.getScene();
    const movedWall = { ...wall(99, 2.0, [0, 1, 0, 1]), geometryVolume: 1 }; // starts in Zone B (x in 2..3)
    const modelResident: FederatedModel = {
      ...baseModel,
      id: 'resident-sync',
      name: 'resident-sync',
      geometryResult: { ...baseModel.geometryResult!, meshes: [movedWall] },
    };
    scene.clear();
    scene.queueMeshes([movedWall]);
    scene.flushPending(renderer.getGPUDevice()!, renderer.getPipeline()!, 10);

    useViewerStore.setState({
      models: new Map([['resident-sync', modelResident]]),
      ifcDataStore: modelResident.ifcDataStore,
      geometryResult: modelResident.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    assert.equal(useViewerStore.getState().zoneAssignments.get(99)?.[ZONE_SET.id]?.zoneId, 'z-b', 'starts in Zone B');

    const SyncHost = (): null => { useZoneAssignmentSync(); return null; };
    render(<SyncHost />);
    try {
      // Simulate replaceEntityMeshes queueing pendingMeshEdits before useMeshEditDrain updates the scene.
      const inZoneA = { ...wall(99, -1.0, [0, 1, 0, 1]), geometryVolume: 1 };
      act(() => {
        useViewerStore.getState().replaceEntityMeshes('resident-sync', new Map([[99, [inZoneA]]]));
      });
      // Export while pendingMeshEdits is undrained must refuse rather than read stale scene bounds (Zone B).
      await assert.rejects(
        exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {}),
        (err: unknown) => err instanceof ModelShapesChangedError,
        'export while pendingMeshEdits is undrained must refuse with ModelShapesChangedError',
      );

      // Drain the scene and clear pendingMeshEdits: immediate export BEFORE 200 ms timer must emit Zone A!
      scene.clear();
      scene.queueMeshes([inZoneA]);
      scene.flushPending(renderer.getGPUDevice()!, renderer.getPipeline()!, 10);
      act(() => { useViewerStore.getState().clearPendingMeshEdits(); });

      let immediateCsv = '';
      await exportZoneTable(ZONE_SET, 'mesh', 'csv', (bytes) => {
        immediateCsv = new TextDecoder().decode(bytes);
      });
      assert.match(immediateCsv, /Zone A/, 'immediate post-drain export before 200 ms timer must emit Zone A');
      assert.doesNotMatch(immediateCsv, /Zone B/, 'immediate post-drain export must not emit stale Zone B');
      assert.equal(useViewerStore.getState().zoneAssignments.get(99)?.[ZONE_SET.id]?.zoneId, 'z-a');
    } finally {
      useViewerStore.getState().clearPendingMeshEdits();
      cleanup();
    }
  });

  it('cacheState, collapsed, visible, and updateMeshColors during GLB and agent exports do not abort', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = model();
    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();

    let emittedBytes = 0;
    const result = await exportZoneGeometry(ZONE_SET, 0, {
      split: fakeSplit,
      batch: async (req) => {
        useViewerStore.setState((s) => {
          const next = new Map(s.models);
          const cur = next.get(MODEL)!;
          next.set(MODEL, { ...cur, cacheState: 'hit', collapsed: true, visible: false });
          return { models: next };
        });
        // Colour-only update replaces reopened geometryResult.meshes ([]) with a new wrapper array.
        useViewerStore.getState().updateMeshColors(MODEL, new Map([[1, [1, 0, 0, 1]]]));
        return runZoneSplitBatch(fakeSplit, { ...req, zones: [...req.zones] });
      },
      emit: (bytes) => { emittedBytes = bytes.byteLength; },
    });
    assert.equal(result.ok, true, 'non-geometry metadata and updateMeshColors must not abort reopened GLB export');
    assert.ok(emittedBytes > 0, 'GLB emitted cleanly across metadata and colour-only updates');

    // Agent table export & writeback.prepare must also ignore cacheState/collapsed/visible updates mid-read.
    const origBacking = getOpfsAnalysisBacking(reopenedModel.ifcDataStore)!;
    setOpfsAnalysisBacking(reopenedModel.ifcDataStore, {
      ...origBacking,
      readMeshes: async () => {
        const meshes = await origBacking.readMeshes();
        useViewerStore.setState((s) => {
          const next = new Map(s.models);
          const cur = next.get(MODEL);
          if (cur) next.set(MODEL, { ...cur, cacheState: 'miss', collapsed: false, visible: true });
          return { models: next };
        });
        return meshes;
      },
    });
    useViewerStore.setState({ zoneApportionment: new Map() });
    const tableExportOp = zoneOperations.find((op) => op.id === 'zones.table.export')!;
    const ctx: OperationExecutionContext = {
      host: {} as OperationExecutionContext['host'],
      signal: new AbortController().signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: {
        create: async (req: { filename: string; mimeType: string; data: Uint8Array | string }) => ({
          artifact_id: 'a-meta', filename: req.filename, mime_type: req.mimeType,
          bytes: typeof req.data === 'string' ? req.data.length : req.data.byteLength,
        }),
      } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    };
    const agentRes = await tableExportOp.execute({ set_id: ZONE_SET.id, basis: 'mesh', format: 'csv' }, ctx);
    assert.ok(agentRes && typeof agentRes === 'object' && 'native_json' in agentRes, 'zones.table.export succeeds across cacheState/collapsed/visible updates');
  });

  it('refuses when renderer is lost during wait, when a published pending peer is replaced/unloaded, and fences zones.writeback.apply', async () => {
    await firstOpening([]);
    const baseModelA = useViewerStore.getState().models.get(MODEL)!;
    const wallA = { ...wall(102, 0.5, [0, 1, 0, 1]), geometryVolume: 1 };
    const reopenedScene = await reopen();
    const reopenedModelB = model();
    const origRenderer = getGlobalRenderer()!;
    reopenedScene.queueMeshes([wallA]);
    reopenedScene.flushPending(origRenderer.getGPUDevice()!, origRenderer.getPipeline()!, 10);

    const modelA1: FederatedModel = {
      ...baseModelA,
      id: 'model-a',
      name: 'model-a',
      idOffset: 100,
      maxExpressId: 7,
      geometryResult: { ...baseModelA.geometryResult!, meshes: [wallA] },
    };
    const modelA2: FederatedModel = {
      ...modelA1,
      ifcDataStore: { ...modelA1.ifcDataStore! } as FederatedModel['ifcDataStore'],
    };
    const clearAllToasts = () => { for (const item of getToasts()) dismiss(item.id); };

    // Part 1: renderer lost while storedSceneRead settles must refuse and NOT sweep existing emitted spatial zones.
    const existingView = new MutablePropertyView(reopenedModelB.ifcDataStore!.properties, MODEL);
    const existingEditor = new StoreEditor(reopenedModelB.ifcDataStore!, existingView);
    existingEditor.addEntity(
      'IfcSpatialZone',
      ['gid-zone-1', null, 'Zone A', null, null, null, null, ZONE_SET.name, null],
    );
    const zoneCount = () => existingView.getNewEntities().filter((e) => e.type === 'IfcSpatialZone').length;
    assert.equal(zoneCount(), 1, 'prior emitted IfcSpatialZone exists in overlay');

    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, reopenedModelB]]),
      ifcDataStore: reopenedModelB.ifcDataStore,
      geometryResult: reopenedModelB.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      mutationViews: new Map([[MODEL, existingView]]),
      storeEditors: new Map([[MODEL, existingEditor]]),
    });
    recomputeZoneAssignmentsNow();
    clearAllToasts();
    const rendered = render(<TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>);
    try {
      const emitBtn = [...rendered.querySelectorAll('button')].find((b) => /write zones to ifc/i.test(b.textContent ?? ''));
      assert.ok(emitBtn, 'Write zones to IFC button rendered');
      const endLost = storedSceneDrawn({ id: MODEL, name: MODEL });
      try {
        act(() => { emitBtn.click(); });
        setGlobalRendererRef(null);
        act(() => { endLost(true); });
        await waitFor(() => getToasts().length > 0, 'emission settles when renderer lost during wait');
        assert.ok(
          getToasts().some((item) => item.type === 'error'),
          'losing renderer while storedSceneRead settles must refuse with an error toast',
        );
        assert.equal(
          zoneCount(),
          1,
          'losing renderer must not sweep previously emitted spatial zones',
        );
      } finally {
        setGlobalRendererRef({ current: origRenderer });
        endLost(true);
      }
    } finally {
      clearAllToasts();
      cleanup();
    }

    // Part 2: A+B both pending -> publish A -> replace A while B still pending -> publish B must refuse.
    useViewerStore.setState({
      models: new Map([
        ['model-a', { ...modelA1, ifcDataStore: null, geometryResult: null }],
        [MODEL, { ...reopenedModelB, ifcDataStore: null, geometryResult: null }],
      ]),
      ifcDataStore: null,
      geometryResult: null,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endA = storedSceneDrawn({ id: 'model-a', name: 'model-a' });
    const endB = storedSceneDrawn({ id: MODEL, name: MODEL });
    let tableEmitted = 0;
    try {
      const tableP = exportZoneTable(ZONE_SET, 'mesh', 'csv', () => { tableEmitted += 1; });
      // Publish A1 first
      useViewerStore.setState({
        models: new Map([
          ['model-a', modelA1],
          [MODEL, { ...reopenedModelB, ifcDataStore: null, geometryResult: null }],
        ]),
      });
      endA(true);
      // Now replace A1 with A2 before B finishes!
      useViewerStore.setState({
        models: new Map([['model-a', modelA2], [MODEL, reopenedModelB]]),
      });
      endB(true);
      await assert.rejects(
        tableP,
        (err: unknown) => err instanceof ModelShapesChangedError,
        'replacing a pending peer after it published must refuse with ModelShapesChangedError',
      );
      assert.equal(tableEmitted, 0);
    } finally {
      endA(true);
      endB(true);
    }

    // Part 3: zones.writeback.apply (remove action) must fence withdrawn storedSceneRead captured before imports.
    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, reopenedModelB]]),
      ifcDataStore: reopenedModelB.ifcDataStore,
      geometryResult: reopenedModelB.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      mutationViews: new Map(),
    });
    recomputeZoneAssignmentsNow();
    const prepareOp = zoneWriteOperations.find((op) => op.id === 'zones.writeback.prepare')!;
    const applyOp = zoneWriteOperations.find((op) => op.id === 'zones.writeback.apply')!;
    const sharedHost = {} as OperationExecutionContext['host'];
    const makeCtx = (): OperationExecutionContext => ({
      host: sharedHost,
      signal: new AbortController().signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: { create: async () => ({ artifact_id: 'a', filename: 'a', mime_type: 'text/plain', bytes: 0 }) } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    });
    const prepRaw = await prepareOp.execute({ set_id: ZONE_SET.id, model_ids: [MODEL], basis: 'mesh', action: 'remove' }, makeCtx()) as { native_json: string };
    const { token } = JSON.parse(prepRaw.native_json) as { token: string };
    const endWithdraw = storedSceneDrawn({ id: MODEL, name: MODEL });
    try {
      const applyP = Promise.resolve(applyOp.execute({ token }, makeCtx()));
      endWithdraw(false);
      await assert.rejects(
        applyP,
        (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
        'zones.writeback.apply remove must refuse with STATE_CHANGED when storedSceneRead withdraws',
      );
    } finally {
      endWithdraw(false);
    }
  });

  it('single-element apportionment after a scene drain does not resurrect stale pre-drain rows for table export', async () => {
    await firstOpening([]);
    const baseModelA = useViewerStore.getState().models.get(MODEL)!;
    const wallA = { ...wall(102, 0.5, [0, 1, 0, 1]), geometryVolume: 1 };
    const reopenedScene = await reopen();
    const reopenedModelB = model();
    const renderer = getGlobalRenderer()!;
    reopenedScene.queueMeshes([wallA]);
    reopenedScene.flushPending(renderer.getGPUDevice()!, renderer.getPipeline()!, 10);

    const modelA: FederatedModel = {
      ...baseModelA,
      id: 'model-a',
      name: 'model-a',
      idOffset: 100,
      maxExpressId: 7,
      geometryResult: { ...baseModelA.geometryResult!, meshes: [wallA] },
    };

    useViewerStore.setState({
      models: new Map([['model-a', modelA], [MODEL, reopenedModelB]]),
      ifcDataStore: modelA.ifcDataStore,
      geometryResult: modelA.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();

    // Step 1: whole-set apportionment caches both straddlers (element 2 and element 102).
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});
    const beforeDrain = useViewerStore.getState().zoneApportionment.get(ZONE_SET.id);
    assert.ok(beforeDrain, 'apportionment entry cached before drain');
    assert.ok(beforeDrain.byElement.has(2), 'element 2 cached before drain');
    assert.ok(beforeDrain.byElement.has(102), 'element 102 cached before drain');
    const staleRow102 = beforeDrain.byElement.get(102)!;

    // Step 2: simulate an Exploded lift (pendingMeshTranslations queued + drained, changing neither mutationVersion nor geometryContentVersion nor modelPlacement).
    useViewerStore.getState().setPendingMeshTranslations(new Map([[102, [0, 0.25, 0]]]));
    useViewerStore.getState().clearPendingMeshTranslations();

    // Step 3: compute a single element (2) ONLY — must NOT merge stale pre-drain row 102 and stamp it fresh.
    let computeElementFn!: ReturnType<typeof useZoneApportionment>['computeElement'];
    const Harness = (): null => {
      computeElementFn = useZoneApportionment().computeElement;
      return null;
    };
    render(<Harness />);
    try {
      await act(async () => { await computeElementFn(ZONE_SET, 2); });
    } finally {
      cleanup();
    }

    const afterSingle = useViewerStore.getState().zoneApportionment.get(ZONE_SET.id);
    assert.ok(afterSingle?.byElement.has(2), 'single-element compute stores fresh element 2');
    assert.equal(
      afterSingle?.byElement.has(102),
      false,
      'single-element apportionment after a scene drain must not retain and re-stamp pre-drain row 102 as fresh',
    );

    // Step 4: next table export must recompute element 102 instead of reusing the pre-drain cached row.
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});
    const afterExport = useViewerStore.getState().zoneApportionment.get(ZONE_SET.id);
    assert.ok(afterExport?.byElement.has(102), 'table export recomputes element 102');
    assert.notEqual(
      afterExport?.byElement.get(102),
      staleRow102,
      'table export must replace pre-drain row 102 with a freshly computed apportionment',
    );
  });

  it('lists adapter withholds zone volume shares while a scene move is pending and after it drains', async () => {
    await firstOpening([]);
    const current = model();
    useViewerStore.setState({
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});

    const makeProvider = () => {
      const s = useViewerStore.getState();
      return createListDataProvider(current.ifcDataStore, current.name, {
        zoneSets: s.zoneSets,
        zoneAssignments: s.zoneAssignments,
        apportionment: s.zoneApportionment,
        toGlobalId: (id) => id,
      });
    };
    const before = makeProvider().getZoneVolumeShares?.(2, ZONE_SET.id);
    assert.ok(before && before.shares.length > 0, 'fresh cached apportionment is served in lists before move');

    // While a move is still being worked through (pending, not yet drained): user sees no value (null), never the old number.
    useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
    assert.equal(
      makeProvider().getZoneVolumeShares?.(2, ZONE_SET.id),
      null,
      'lists adapter must withhold old zone volume shares while a move is pending',
    );

    // After the move drains into the scene: still withheld until apportionment is recomputed.
    useViewerStore.getState().clearPendingMeshTranslations();
    assert.equal(
      makeProvider().getZoneVolumeShares?.(2, ZONE_SET.id),
      null,
      'lists adapter must withhold old zone volume shares after a scene drain until recomputed',
    );
  });

  it('assistant zones adapter withholds stale apportionment summary and straddler volumes while pending and after drain', async () => {
    await firstOpening([]);
    useViewerStore.setState({
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});

    type ZonesSummary = { zoneSets: Array<{ apportionmentComputed: boolean; apportionedCount: number | null }> };
    type ZoneEvidenceRow = { ExpressId: number; VolumeM3: number | null; Unavailable: string | null; status: string };
    const idBefore = zonesAdapter.identity(useViewerStore.getState());
    const capBefore = zonesAdapter.capture(useViewerStore.getState(), 50);
    const summaryBefore = capBefore.summary as ZonesSummary;
    assert.equal(summaryBefore.zoneSets[0]?.apportionmentComputed, true, 'fresh apportionment computed before move');

    // While move is pending: identity changes, summary marks apportionmentComputed=false, straddler rows show unmeasured + split-not-computed (never old volume).
    useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
    const pendingState = useViewerStore.getState();
    const idPending = zonesAdapter.identity(pendingState);
    assert.notDeepEqual(idPending, idBefore, 'zonesAdapter.identity must change when a scene move is queued');
    const capPending = zonesAdapter.capture(pendingState, 50);
    const summaryPending = capPending.summary as ZonesSummary;
    assert.equal(summaryPending.zoneSets[0]?.apportionmentComputed, false, 'assistant summary must mark apportionment uncomputed while move is pending');
    assert.equal(summaryPending.zoneSets[0]?.apportionedCount, null, 'assistant summary must withhold apportionedCount while move is pending');
    const pendingStraddlerRows = (capPending.rows as ZoneEvidenceRow[]).filter((r) => r.ExpressId === 2);
    assert.ok(pendingStraddlerRows.length > 0, 'straddler rows remain listed as unmeasured');
    for (const row of pendingStraddlerRows) {
      assert.equal(row.VolumeM3, null, 'assistant straddler row must not show old VolumeM3 while move is pending');
      assert.equal(row.status, 'unmeasured', 'assistant straddler row must be unmeasured while move is pending');
      assert.match(row.Unavailable ?? '', /split not computed/i, 'assistant straddler row must explain split is not computed');
    }

    // After move drains: identity changes again and stale numbers remain withheld.
    useViewerStore.getState().clearPendingMeshTranslations();
    const drainedState = useViewerStore.getState();
    assert.notDeepEqual(zonesAdapter.identity(drainedState), idPending, 'zonesAdapter.identity must change after drain completes');
    const capDrained = zonesAdapter.capture(drainedState, 50);
    const summaryDrained = capDrained.summary as ZonesSummary;
    assert.equal(summaryDrained.zoneSets[0]?.apportionmentComputed, false, 'assistant summary must stay uncomputed after scene drain');
    for (const row of (capDrained.rows as ZoneEvidenceRow[]).filter((r) => r.ExpressId === 2)) {
      assert.equal(row.VolumeM3, null, 'assistant straddler row must not show old VolumeM3 after scene drain');
      assert.match(row.Unavailable ?? '', /split not computed/i);
    }
  });

  it('assistant selected zone volume bases withhold stale straddler splits while pending and after drain', async () => {
    await firstOpening([]);
    useViewerStore.setState({
      selectedEntity: { modelId: MODEL, expressId: 2 },
      selectedEntityId: 2,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});

    const idBefore = selectionAdapter.identity(useViewerStore.getState());
    const before = selectedZoneVolumeBreakdowns(useViewerStore.getState(), 2, [], 1, 10, 10, gatherProvedVolumes);
    assert.equal(before.zoneSets[0]?.status, 'cached', 'fresh straddler breakdown is cached before move');
    assert.ok(before.volumeBases.length > 0, 'fresh straddler volumeBases populated before move');

    // While move is pending: status becomes split-not-computed and volumeBases omits the stale numbers.
    useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
    const pendingState = useViewerStore.getState();
    const idPending = selectionAdapter.identity(pendingState);
    assert.notDeepEqual(idPending, idBefore, 'selectionAdapter.identity must change when a scene move is queued');
    const pending = selectedZoneVolumeBreakdowns(pendingState, 2, [], 1, 10, 10, gatherProvedVolumes);
    assert.equal(pending.zoneSets[0]?.status, 'split-not-computed', 'volume bases must report split-not-computed while move is pending');
    assert.equal(pending.volumeBases.length, 0, 'volume bases must withhold old straddler shares while move is pending');

    // After move drains: remains split-not-computed until recomputed.
    useViewerStore.getState().clearPendingMeshTranslations();
    const drainedState = useViewerStore.getState();
    assert.notDeepEqual(selectionAdapter.identity(drainedState), idPending, 'selectionAdapter.identity must change after drain completes');
    const drained = selectedZoneVolumeBreakdowns(drainedState, 2, [], 1, 10, 10, gatherProvedVolumes);
    assert.equal(drained.zoneSets[0]?.status, 'split-not-computed', 'volume bases must report split-not-computed after scene drain');
    assert.equal(drained.volumeBases.length, 0, 'volume bases must withhold old straddler shares after scene drain');
  });

  it('zones.read marks apportionment stale while a scene move is pending and after it drains', async () => {
    await firstOpening([]);
    useViewerStore.setState({
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});

    const readOp = zoneOperations.find((op) => op.id === 'zones.read');
    assert.ok(readOp);
    const readApportionmentRow = async () => {
      const res = await readOp.execute({}, {
        host: {} as OperationExecutionContext['host'],
        signal: new AbortController().signal,
        commit: (fn) => fn(),
        commitAsync: async (fn) => fn(),
        artifacts: { create: async () => { throw new Error('unexpected artifact'); } } as unknown as OperationExecutionContext['artifacts'],
        ownGeometry: async (work) => work(),
        retain: () => {},
      }) as { native_json: string };
      const data = JSON.parse(res.native_json) as { rows: Array<{ kind: string; set_id?: string; stale?: boolean }> };
      return data.rows.find((r) => r.kind === 'apportionment' && r.set_id === ZONE_SET.id);
    };

    assert.equal((await readApportionmentRow())?.stale, false, 'zones.read reports fresh apportionment before move');

    useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
    assert.equal((await readApportionmentRow())?.stale, true, 'zones.read must report stale=true while move is pending');

    useViewerStore.getState().clearPendingMeshTranslations();
    assert.equal((await readApportionmentRow())?.stale, true, 'zones.read must report stale=true after scene drain');
  });

  it('useListProviders stays identity-stable across scene drains while still withholding stale zone volumes', async () => {
    await firstOpening([]);
    useViewerStore.setState({
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});

    let latest!: ReturnType<typeof useListProviders>;
    const Harness = (): null => {
      latest = useListProviders();
      return null;
    };
    render(<Harness />);
    try {
      const pairsBefore = latest.pairs;
      const beforeShares = latest.providers[0]?.getZoneVolumeShares?.(2, ZONE_SET.id);
      assert.ok(beforeShares && beforeShares.shares.length > 0, 'fresh cached shares available before move');

      act(() => {
        useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
      });
      assert.equal(
        latest.pairs,
        pairsBefore,
        'useListProviders must keep pairs identity across pending scene move so running lists are not aborted',
      );
      assert.equal(
        latest.providers[0]?.getZoneVolumeShares?.(2, ZONE_SET.id),
        null,
        'existing provider must still withhold stale zone volume shares while move is pending',
      );

      act(() => {
        useViewerStore.getState().clearPendingMeshTranslations();
      });
      assert.equal(
        latest.pairs,
        pairsBefore,
        'useListProviders must keep pairs identity after scene drain so running lists are not aborted',
      );
      assert.equal(
        latest.providers[0]?.getZoneVolumeShares?.(2, ZONE_SET.id),
        null,
        'existing provider must still withhold stale zone volume shares after scene drain',
      );
    } finally {
      cleanup();
    }
  });

  it('useDocumentTables re-resolves only zone-volume table blocks across scene drains while keeping plain tables intact', async () => {
    await firstOpening([]);
    useViewerStore.setState({
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});

    const plainList: ListDefinition = {
      id: 'list-plain-name',
      name: 'Plain Names',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [],
      columns: [{ id: 'col-name', source: 'attribute', propertyName: 'Name', label: 'Name' }],
    };
    const zoneVolumeList: ListDefinition = {
      id: 'list-zone-vol',
      name: 'Zone Volumes',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [],
      columns: [
        { id: 'col-name', source: 'attribute', propertyName: 'Name', label: 'Name' },
        { id: 'col-zv', source: 'zone', psetName: ZONE_SET.id, propertyName: ZONE_MODE_VOLUME_LABEL, label: 'Zone Vol' },
      ],
    };
    const doc: DocumentSpec = {
      version: DOCUMENT_VERSION,
      id: 'doc-drain-scope',
      name: 'Drain Scope Doc',
      page: { size: 'A4', orientation: 'portrait' },
      blocks: [
        { kind: 'table', id: 'blk-plain', source: { kind: 'list', list: plainList } },
        { kind: 'table', id: 'blk-zone', source: { kind: 'list', list: zoneVolumeList } },
      ],
    };

    let latest!: ReadonlyMap<string, TableState>;
    const Harness = (): null => {
      latest = useDocumentTables(doc);
      return null;
    };
    render(<Harness />);
    try {
      await waitFor(
        () => latest.get('blk-plain')?.status === 'ok' && latest.get('blk-zone')?.status === 'ok',
        'both document table blocks resolve before move',
      );
      const plainBefore = latest.get('blk-plain')!;
      const zoneBefore = latest.get('blk-zone')!;
      assert.equal(zoneBefore.status, 'ok');
      const hasNumericVolume = (state: TableState): boolean =>
        state.status === 'ok'
        && state.kind !== 'validation'
        && state.kind !== 'comparison'
        && state.model.rows.some((r) => typeof r[1] === 'number');
      assert.equal(hasNumericVolume(zoneBefore), true, 'zone-volume document table shows fresh volume before move');

      act(() => {
        useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
      });
      assert.equal(
        latest.get('blk-plain'),
        plainBefore,
        'plain document table without zone-volume columns must keep its resolved TableState when a move is queued',
      );
      await waitFor(
        () => latest.get('blk-zone')?.status === 'ok' && !hasNumericVolume(latest.get('blk-zone')!),
        'zone-volume document table drops old volume while move is pending',
      );

      act(() => {
        useViewerStore.getState().clearPendingMeshTranslations();
      });
      assert.equal(
        latest.get('blk-plain'),
        plainBefore,
        'plain document table without zone-volume columns must keep its resolved TableState after scene drain',
      );
      await waitFor(
        () => latest.get('blk-zone')?.status === 'ok' && !hasNumericVolume(latest.get('blk-zone')!),
        'zone-volume document table keeps old volume withheld after drain',
      );
    } finally {
      cleanup();
    }
  });

  it('executeNativeList and prepareListTable refuse mid-run scene moves on >20,000-row zone-volume filtered lists without interrupting plain lists', async () => {
    await firstOpening([]);
    const current = model();
    useViewerStore.setState({
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});

    const ROW_COUNT = 25_000;
    const ids = Array.from({ length: ROW_COUNT }, (_, i) => i + 1);
    const makeBigPairs = (triggerAtCall: number) => {
      const s = useViewerStore.getState();
      const base = createListDataProvider(current.ifcDataStore, current.name, {
        zoneSets: s.zoneSets,
        zoneAssignments: s.zoneAssignments,
        apportionment: s.zoneApportionment,
        toGlobalId: (id) => id,
      });
      let calls = 0;
      const wrapped = {
        ...base,
        getEntitiesByType: () => ids,
        getEntityName: () => 'Wall 2',
        getZoneVolumeShares: (_id: number, setId: string) => {
          calls += 1;
          if (calls === triggerAtCall) {
            queueMicrotask(() => {
              useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
            });
          }
          return base.getZoneVolumeShares?.(2, setId) ?? null;
        },
      };
      return [{ modelId: MODEL, store: current.ifcDataStore, provider: wrapped }];
    };

    const zoneFilteredList: ListDefinition = {
      id: 'list-zone-filter-25k',
      name: 'Large Zone Filtered',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [{
        combinator: 'AND',
        rules: [Rule.listCondition({
          source: 'zone',
          psetName: ZONE_SET.id,
          propertyName: ZONE_MODE_VOLUME_LABEL,
          operator: 'gt',
          value: '0.1',
        })],
      }],
      columns: [{ id: 'col-name', source: 'attribute', propertyName: 'Name', label: 'Name' }],
    };

    // Control: without a mid-run move, all 25,000 rows match.
    const full = await executeNativeList(zoneFilteredList, { pairs: makeBigPairs(-1) });
    assert.equal(full.rows.length, ROW_COUNT, 'all 25,000 rows match when no move occurs during run');

    // Move queued in the pause after the 20,000-element chunk: must refuse visibly instead of returning 20,000 rows silently.
    await assert.rejects(
      () => executeNativeList(zoneFilteredList, { pairs: makeBigPairs(20_000) }),
      /Zone geometry changed during the list run/,
      'executeNativeList must refuse a zone-volume list when a scene move is queued between 20,000-row chunks',
    );

    // Same protection for document table / PDF preparation (`prepareListTable`).
    useViewerStore.getState().clearPendingMeshTranslations();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});
    await assert.rejects(
      () => prepareListTable(
        zoneFilteredList,
        makeBigPairs(20_000),
        new Map([[MODEL, ProjectUnits.empty()]]),
        useViewerStore.getState(),
      ),
      /Zone geometry changed during the list run/,
      'prepareListTable must refuse a zone-volume table when a scene move is queued between 20,000-row chunks',
    );

    // A plain 25,000-row list without zone-volume columns or filters is NOT interrupted by a mid-run move.
    useViewerStore.getState().clearPendingMeshTranslations();
    let plainCalls = 0;
    const basePlain = createListDataProvider(current.ifcDataStore, current.name);
    const plainPairs = [{
      modelId: MODEL,
      store: current.ifcDataStore,
      provider: {
        ...basePlain,
        getEntitiesByType: () => ids,
        getEntityName: () => {
          plainCalls += 1;
          if (plainCalls === 20_000) {
            queueMicrotask(() => {
              useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
            });
          }
          return 'Wall 2';
        },
      },
    }];
    const plainFilteredList: ListDefinition = {
      id: 'list-plain-filter-25k',
      name: 'Large Plain Filtered',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [{
        combinator: 'AND',
        rules: [Rule.listCondition({
          source: 'attribute',
          propertyName: 'Name',
          operator: 'equals',
          value: 'Wall 2',
        })],
      }],
      columns: [{ id: 'col-name', source: 'attribute', propertyName: 'Name', label: 'Name' }],
    };
    const plainResult = await executeNativeList(plainFilteredList, { pairs: plainPairs });
    assert.equal(plainResult.rows.length, ROW_COUNT, 'plain >20,000-row list completes with all 25,000 rows even if a move occurs mid-run');
  });

  it('shows a German translated retry message in ListPanel and workbook export while keeping English for executeNativeList', async () => {
    registerLocale('de', (await import('@/i18n/locales/de')).default);
    await firstOpening([]);
    const current = model();
    const origGetByType = current.ifcDataStore.entities.getByType.bind(current.ifcDataStore.entities);
    let armMove = false;
    current.ifcDataStore.entities.getByType = (type) => {
      if (armMove) {
        armMove = false;
        useViewerStore.getState().setPendingMeshTranslations(new Map([[2, [0, 0.5, 0]]]));
      }
      return origGetByType(type);
    };

    const zoneFilteredList: ListDefinition = {
      id: 'list-zone-de-error',
      name: 'Takt-Volumen',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [{
        combinator: 'AND',
        rules: [Rule.listCondition({
          source: 'zone',
          psetName: ZONE_SET.id,
          propertyName: ZONE_MODE_VOLUME_LABEL,
          operator: 'gt',
          value: '0.1',
        })],
      }],
      columns: [{ id: 'col-name', source: 'attribute', propertyName: 'Name', label: 'Name' }],
    };

    useViewerStore.setState({
      mutationViews: new Map(),
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      listDefinitions: [zoneFilteredList],
      activeListId: null,
      listResult: null,
      listExecuting: false,
      listError: null,
      pendingListDraft: null,
    });
    recomputeZoneAssignmentsNow();
    await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});
    useViewerStore.setState({ mutationViews: new Map() });

    setLocale('de');
    try {
      // 1. ListPanel in German: shows translated retry guidance in ListErrorBox, not English.
      const container = render(<ListPanel />);
      const runBtn = container.querySelector('button[aria-label="Liste Takt-Volumen ausführen"]');
      assert.ok(runBtn, 'German run button rendered');
      armMove = true;
      click(runBtn);
      await waitFor(
        () => Boolean(useViewerStore.getState().listError || useViewerStore.getState().listResult),
        'ListPanel settles when zone geometry moves mid-run',
      );
      assert.ok(
        useViewerStore.getState().listError,
        `ListPanel must surface listError (armMove=${armMove}, listResult=${Boolean(useViewerStore.getState().listResult)})`,
      );
      const shownText = container.textContent ?? '';
      assert.match(
        shownText,
        /Während der Listenausführung wurde etwas verschoben\. Liste erneut ausführen\./,
        'ListPanel must show translated German retry message in ListErrorBox',
      );
      assert.doesNotMatch(
        shownText,
        /Zone geometry changed during the list run/,
        'ListPanel must not show raw English error text when viewer is in German',
      );

      // 2. Workbook export in German: refuses with translated German retry message (`lists.library.modelChanged`).
      useViewerStore.getState().clearPendingMeshTranslations();
      await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});
      const s = useViewerStore.getState();
      const base = createListDataProvider(current.ifcDataStore, current.name, {
        zoneSets: s.zoneSets,
        zoneAssignments: s.zoneAssignments,
        apportionment: s.zoneApportionment,
        toGlobalId: (id) => id,
      });
      armMove = true;
      await assert.rejects(
        () => downloadListWorkbook(
          [zoneFilteredList],
          [{ modelId: MODEL, store: current.ifcDataStore, provider: base }],
          new Map([[MODEL, ProjectUnits.empty()]]),
          resolveMessage('lists.library.modelChanged'),
        ),
        /Modelldaten wurden geändert\. Export erneut starten\./,
        'workbook export must surface translated German retry message',
      );

      // 3. Direct executeNativeList (agent tools / assistant) stays in English even when viewer locale is German.
      useViewerStore.getState().clearPendingMeshTranslations();
      await exportZoneTable(ZONE_SET, 'mesh', 'csv', () => {});
      armMove = true;
      await assert.rejects(
        () => executeNativeList(zoneFilteredList, {
          pairs: [{ modelId: MODEL, store: current.ifcDataStore, provider: base }],
        }),
        /Zone geometry changed during the list run\. Discarded result\./,
        'executeNativeList must keep English text for tools and assistant',
      );
    } finally {
      current.ifcDataStore.entities.getByType = origGetByType;
      cleanup();
      setLocale('en');
    }
  });

  it('refuses assignment-dependent emission, write-back, and split when renderer is already absent without a pending read', async () => {
    await firstOpening([]);
    await reopen();
    const reopenedModel = model();
    const origRenderer = getGlobalRenderer()!;
    const clearAllToasts = () => { for (const item of getToasts()) dismiss(item.id); };

    const existingView = new MutablePropertyView(reopenedModel.ifcDataStore!.properties, MODEL);
    const existingEditor = new StoreEditor(reopenedModel.ifcDataStore!, existingView);
    existingEditor.addEntity(
      'IfcSpatialZone',
      ['gid-zone-pre', null, 'Zone A', null, null, null, null, ZONE_SET.name, null],
    );
    existingView.createPropertySet(2, zonePropertySetName(ZONE_SET.name), [
      { name: ZONE_PROPERTY_NAMES.zoneSetId, value: ZONE_SET.id, type: PropertyValueType.Label },
      { name: ZONE_PROPERTY_NAMES.zone, value: 'Zone A', type: PropertyValueType.Label },
    ]);
    const zoneCount = () => existingView.getNewEntities().filter((e) => e.type === 'IfcSpatialZone').length;
    const psetCount = () => existingView.getForEntity(2).filter((p) => p.name.startsWith(`${ZONE_SET_NAME_PREFIX} [`)).length;
    assert.equal(zoneCount(), 1, 'prior emitted IfcSpatialZone exists');
    assert.equal(psetCount(), 1, 'prior zone property set exists on Wall 2');

    // Empty/cleared assignments, NO pending storedSceneRead, renderer already absent BEFORE click.
    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map([[2, {}]]),
      zoneApportionment: new Map(),
      mutationViews: new Map([[MODEL, existingView]]),
      storeEditors: new Map([[MODEL, existingEditor]]),
    });
    clearAllToasts();
    setGlobalRendererRef(null);
    const rendered = render(<TooltipProvider><ZoneWriteBackControl zoneSet={ZONE_SET} /></TooltipProvider>);
    try {
      // Part 1: "Write zones to IFC" (emitZoneSpatialZonesAsync) must refuse and NOT sweep prior IfcSpatialZone.
      const emitBtn = [...rendered.querySelectorAll('button')].find((b) => /write zones to ifc/i.test(b.textContent ?? ''));
      assert.ok(emitBtn, 'Write zones to IFC button rendered');
      act(() => { emitBtn.click(); });
      await waitFor(() => getToasts().length > 0, 'emission settles when renderer is already absent');
      assert.ok(
        getToasts().some((item) => item.type === 'error'),
        'absent renderer at emission click must refuse with an error toast',
      );
      assert.equal(
        zoneCount(),
        1,
        'absent renderer at emission click must not sweep previously emitted spatial zones',
      );

      // Part 2: "Write to model" (applyZoneWriteBackAsync) must refuse and NOT sweep prior zone pset on Wall 2.
      clearAllToasts();
      const writeBtn = [...rendered.querySelectorAll('button')].find((b) => /write to model/i.test(b.textContent ?? ''));
      assert.ok(writeBtn, 'Write to model button rendered');
      act(() => { writeBtn.click(); });
      await waitFor(() => getToasts().length > 0, 'write-back settles when renderer is already absent');
      assert.ok(
        getToasts().some((item) => item.type === 'error'),
        'absent renderer at write-back click must refuse with an error toast',
      );
      assert.equal(
        psetCount(),
        1,
        'absent renderer at write-back click must not sweep prior zone property sets',
      );

      // Part 3: exportZoneGeometry without customPieces must also refuse when renderer is already absent.
      await assert.rejects(
        () => exportZoneGeometry(ZONE_SET, 0, { split: fakeSplit, emit: () => {} }),
        (err: unknown) => err instanceof ModelShapesChangedError,
        'exportZoneGeometry must refuse with ModelShapesChangedError when renderer is already absent',
      );
    } finally {
      setGlobalRendererRef({ current: origRenderer });
      clearAllToasts();
      cleanup();
    }
  });

  it('fences unexpected storedSceneRead revisions during imports, after last pinned publication, and through commit', async () => {
    await firstOpening([]);
    const baseModelA = useViewerStore.getState().models.get(MODEL)!;
    const wallA = { ...wall(102, 0.5, [0, 1, 0, 1]), geometryVolume: 1 };
    const reopenedScene = await reopen();
    const reopenedModelB = model();
    const renderer = getGlobalRenderer()!;
    reopenedScene.queueMeshes([wallA]);
    reopenedScene.flushPending(renderer.getGPUDevice()!, renderer.getPipeline()!, 10);

    const existingView = new MutablePropertyView(reopenedModelB.ifcDataStore!.properties, MODEL);
    existingView.createPropertySet(2, zonePropertySetName(ZONE_SET.name), [
      { name: ZONE_PROPERTY_NAMES.zoneSetId, value: ZONE_SET.id, type: PropertyValueType.Label },
      { name: ZONE_PROPERTY_NAMES.zone, value: 'Zone A', type: PropertyValueType.Label },
    ]);
    const psetCount = () => existingView.getForEntity(2).filter((p) => p.name.startsWith(`${ZONE_SET_NAME_PREFIX} [`)).length;

    useViewerStore.setState({
      editEnabled: true,
      models: new Map([[MODEL, reopenedModelB]]),
      ifcDataStore: reopenedModelB.ifcDataStore,
      geometryResult: reopenedModelB.geometryResult,
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
      mutationViews: new Map([[MODEL, existingView]]),
    });
    recomputeZoneAssignmentsNow();

    const prepareOp = zoneWriteOperations.find((op) => op.id === 'zones.writeback.prepare')!;
    const applyOp = zoneWriteOperations.find((op) => op.id === 'zones.writeback.apply')!;
    const sharedHost = {} as OperationExecutionContext['host'];
    const makeCtx = (): OperationExecutionContext => ({
      host: sharedHost,
      signal: new AbortController().signal,
      model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 } as unknown as OperationExecutionContext['model'],
      commit: (fn) => fn(),
      commitAsync: async (fn) => fn(),
      artifacts: { create: async () => ({ artifact_id: 'a', filename: 'a', mime_type: 'text/plain', bytes: 0 }) } as unknown as OperationExecutionContext['artifacts'],
      ownGeometry: async (work) => work(),
      retain: () => {},
    });

    // Part 1 (initially idle pin): start apply FIRST, then start & withdraw a read wholly inside imports.
    const prepRaw1 = await prepareOp.execute({ set_id: ZONE_SET.id, model_ids: [MODEL], basis: 'mesh', action: 'remove' }, makeCtx()) as { native_json: string };
    const { token: token1, row_count: rowCount1 } = JSON.parse(prepRaw1.native_json) as { token: string; row_count: number };
    assert.equal(rowCount1, 1, 'removal preview targets Wall 2 prior zone pset');
    const applyP1 = Promise.resolve(applyOp.execute({ token: token1 }, makeCtx()));
    const endInsideImport = storedSceneDrawn({ id: MODEL, name: MODEL });
    endInsideImport(false);
    await assert.rejects(
      applyP1,
      (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
      'withdrawn read wholly inside imports must refuse zones.writeback.apply with STATE_CHANGED',
    );
    assert.equal(psetCount(), 1, 'refused apply must not delete Wall 2 prior zone pset');

    // Part 2 (between prepare and apply / through commit): start & withdraw read after prepare before apply starts.
    const prepRaw2 = await prepareOp.execute({ set_id: ZONE_SET.id, model_ids: [MODEL], basis: 'mesh', action: 'remove' }, makeCtx()) as { native_json: string };
    const { token: token2 } = JSON.parse(prepRaw2.native_json) as { token: string };
    const endBetween = storedSceneDrawn({ id: MODEL, name: MODEL });
    endBetween(false);
    await assert.rejects(
      () => Promise.resolve(applyOp.execute({ token: token2 }, makeCtx())),
      (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
      'withdrawn read between prepare and apply must refuse zones.writeback.apply with STATE_CHANGED',
    );
    assert.equal(psetCount(), 1, 'refused apply after intervening withdrawn read must keep Wall 2 prior zone pset');

    // Part 3 (after last pinned publication detaches listener): pinned read publishes, then unexpected read starts & withdraws before waitZoneReads resumes.
    const modelA1: FederatedModel = {
      ...baseModelA,
      id: 'model-a',
      name: 'model-a',
      idOffset: 100,
      maxExpressId: 7,
      geometryResult: { ...baseModelA.geometryResult!, meshes: [wallA] },
    };
    useViewerStore.setState({
      models: new Map<string, FederatedModel>([
        ['model-a', { ...modelA1, ifcDataStore: null, geometryResult: null }],
        [MODEL, reopenedModelB],
      ]),
      zoneSets: [ZONE_SET],
      zoneAssignments: new Map(),
      zoneApportionment: new Map(),
    });
    const endPinA = storedSceneDrawn({ id: 'model-a', name: 'model-a' });
    let tableEmitted = 0;
    try {
      const tableP = exportZoneTable(ZONE_SET, 'mesh', 'csv', () => { tableEmitted += 1; });
      useViewerStore.setState({
        models: new Map([['model-a', modelA1], [MODEL, reopenedModelB]]),
      });
      // Last pinned read publishes (detaches subscriber), then an unexpected read starts and withdraws immediately before resume.
      endPinA(true);
      const endUnexpected = storedSceneDrawn({ id: 'model-x', name: 'model-x' });
      endUnexpected(false);
      await assert.rejects(
        tableP,
        (err: unknown) => err instanceof ModelShapesChangedError,
        'unexpected withdrawn read after last pinned publication must refuse exportZoneTable',
      );
      assert.equal(tableEmitted, 0, 'refused exportZoneTable must not emit CSV');
    } finally {
      endPinA(true);
    }
  });
});
