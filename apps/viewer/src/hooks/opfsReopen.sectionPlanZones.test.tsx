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
import { setModelRotation } from '@/lib/model-placement/state';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import type { Workplane } from '@/lib/commands/modeling/types';
import type { SplitMeshByZonesFn } from '@/lib/zones/split';
import type { Zone, ZoneSet } from '@/lib/zones';
import { runZoneSplitBatch } from '@/workers/zoneSplit.worker';
import { usePlanCut, type PlanCutResult } from '@/components/viewer/plan/usePlanCut';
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
    modelPlacement: setModelRotation(state.modelPlacement, MODEL, { angle: radians, pivot: [0, 0, 0] }),
  });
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
      const emitted: Array<{ filename: string; bytes: number }> = [];
      const res = await exportZoneGeometry(ZONE_SET, 0, {
        split: fakeSplit,
        batch: async (req, onProgress) => runZoneSplitBatch(fakeSplit, { ...req, zones: req.zones as Zone[] }, onProgress),
        emit: (bytes, filename) => emitted.push({ filename, bytes: bytes.byteLength }),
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

    await firstOpening([]);
    await reopen();
    useViewerStore.setState({ zoneSets: [ZONE_SET], zoneAssignments: new Map(), zoneApportionment: new Map() });
    recomputeZoneAssignmentsNow();
    turnModel(0.5);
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
});
