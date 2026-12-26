/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15253: design-grid snapping (`ifcGridSource` in `snap-solve.ts`) and the
 * skipped curved/bent grid-axis HUD counter (`useSkippedGridAxes`) must honour
 * grid visibility: `hiddenEntities` (per-grid and per-axis, via
 * `toGlobalIdFromModels`), `typeVisibility.ifcGrid`, `hostHiddenIfcTypes`, and
 * `model.visible`, while keeping isolation neutral (#8767) and cold reads
 * side-effect-free (#15068).
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { StoreEditor } from '@ifc-lite/mutations';
import { addGridToStore, rectangularGridAxes, resolveSpatialAnchor } from '@ifc-lite/create';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { cleanup, render } from '@/test/render.js';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { editedModelBytes } from '@/lib/export/edited-model-bytes';
import { toHostHiddenIfcTypes } from '@/lib/host-hidden-ifc-types';
import { gridAxisOwners } from '@/lib/grids/grid-axis-owners';
import { storeyGrids } from '@/lib/snap/sources/ifc-grid-store';
import { useSkippedGridAxes } from '@/components/viewer/tools/command/useSkippedGridAxes';
import { modelSnapSources, NO_MODIFIERS, solveCommandSnap } from './snap-solve.js';
import { getCommandRuntime } from './runtime.js';
import { setRequestRemesh } from './transaction.js';
import './builtin.js';

interface SeededGrid {
  gridId: number;
  u1AxisId: number;
  bentAxisId: number;
  vaAxisId: number;
}

let restoreRemesh: () => void = () => {};

/**
 * Seed a model containing one or two IfcGrids on STOREY. Each grid has:
 *  - U1 ('1'): straight axis at x = originX
 *  - U2 ('2'): bent 3-point polyline -> counted in skippedAxes
 *  - VA ('A'): straight axis at y = originY
 *  - VB ('B'): straight axis at y = originY + 4
 */
async function openModelWithBentGrids(
  origins: readonly [number, number][],
  cold: boolean,
): Promise<{ grids: SeededGrid[]; step: string }> {
  const view = await seedModelingSession();
  const seedStore = useViewerStore.getState().models.get(MODEL_ID)!.ifcDataStore!;
  const seedEditor = new StoreEditor(seedStore, view);
  const anchor = resolveSpatialAnchor(seedStore, STOREY, view);

  const bendCurves: { curveId: number; pointId: number; bendX: number; bendY: number }[] = [];
  origins.forEach(([ox, oy], index) => {
    const placed = addGridToStore(seedEditor, anchor, {
      Position: [ox, oy, 0],
      ...rectangularGridAxes({ UOffsets: [0, 4], VOffsets: [0, 4], Overhang: 1 }),
    });
    const u2Axis = view.getNewEntity(placed.uAxisIds[1])!;
    const u2CurveId = Number(String(u2Axis.attributes[1]).slice(1));
    bendCurves.push({ curveId: u2CurveId, pointId: 999990 + index, bendX: 6 + index, bendY: 2 });
  });

  let step = new TextDecoder().decode(editedModelBytes(seedStore, view));
  for (const b of bendCurves) {
    const bentRe = new RegExp(`(#${b.curveId}=IFCPOLYLINE\\(\\()(#\\d+),(#\\d+)(\\)\\);)`);
    assert.ok(bentRe.test(step), `STEP contains U2 polyline #${b.curveId}`);
    step = step
      .replace('ENDSEC;\nEND-ISO-10303-21;', `#${b.pointId}=IFCCARTESIANPOINT((${b.bendX}.,${b.bendY}.));\nENDSEC;\nEND-ISO-10303-21;`)
      .replace(bentRe, `$1$2,#${b.pointId},$3$4`);
  }

  await seedModelingSession({ step });
  if (cold) {
    useViewerStore.setState({
      mutationViews: new Map(),
      storeEditors: new Map(),
      dirtyModels: new Set(),
      changeSets: new Map(),
      activeChangeSetId: null,
      undoStacks: new Map(),
      redoStacks: new Map(),
    });
  }
  useViewerStore.setState({
    hiddenEntities: new Set(),
    isolatedEntities: null,
    hostHiddenIfcTypes: null,
    typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true },
  });

  const s = useViewerStore.getState();
  const dataStore = s.models.get(MODEL_ID)!.ifcDataStore!;
  const liveView = s.mutationViews.get(MODEL_ID);
  const extracted = storeyGrids(dataStore, liveView, STOREY);
  const { axesOf } = gridAxisOwners(dataStore, liveView);
  const straightSet = new Set(extracted.axes.map((a) => a.axisId));

  // Match each extracted gridId to its origin order using U1's x coordinate.
  const grids: SeededGrid[] = origins.map(([ox]) => {
    const u1 = extracted.axes.find((a) => a.family === 'U' && a.AxisTag === '1' && Math.abs(a.a[0] - ox) < 1e-3);
    assert.ok(u1, `found U1 axis near x=${ox}`);
    const va = extracted.axes.find((a) => a.gridId === u1.gridId && a.family === 'V' && a.AxisTag === 'A');
    assert.ok(va, `found VA axis on grid #${u1.gridId}`);
    const bent = (axesOf.get(u1.gridId) ?? []).find((m) => !straightSet.has(m.expressId));
    assert.ok(bent, `found bent skipped axis on grid #${u1.gridId}`);
    return { gridId: u1.gridId, u1AxisId: u1.axisId, bentAxisId: bent.expressId, vaAxisId: va.axisId };
  });
  return { grids, step };
}

function mountSkippedProbe(): { read: () => number } {
  const runtime = getCommandRuntime();
  const plane = runtime.ctx?.workplane ?? null;
  assert.ok(plane, 'active command has workplane');
  let skipped = -1;
  function Probe(): null {
    skipped = useSkippedGridAxes(runtime.command, runtime.gesture, plane, false);
    return null;
  }
  render(<Probe />);
  return { read: () => skipped };
}

function snapAt(modelId: string, x: number, y: number) {
  const runtime = getCommandRuntime();
  const plane = runtime.ctx?.workplane ?? null;
  assert.ok(plane, 'active command has workplane');
  return solveCommandSnap(runtime, plane, {
    cursor: [x, y],
    metresPerPixel: 0.01,
    sources: modelSnapSources(modelId),
    mods: NO_MODIFIERS,
  });
}

beforeEach(() => {
  restoreRemesh = setRequestRemesh(() => {});
});

afterEach(() => {
  restoreRemesh();
  useViewerStore.setState({
    hiddenEntities: new Set(),
    isolatedEntities: null,
    hostHiddenIfcTypes: null,
    typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true },
  });
  useViewerStore.getState().exitModelWorkspace();
  cleanup();
});

describe('hidden design grids in ifcGridSource and useSkippedGridAxes (#15253)', () => {
  it('hiding the owning IfcGrid stops snapping and clears skippedAxes on both live-overlay and freshly opened cold models', async () => {
    for (const cold of [false, true]) {
      const { grids: [grid] } = await openModelWithBentGrids([[5, 5]], cold);
      const s0 = useViewerStore.getState();
      const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
      const exportBefore = cold ? editedModelBytes(dataStore, null).slice() : null;
      const versionBefore = s0.mutationVersion;

      assert.ok(s0.enterModelWorkspace());
      useViewerStore.getState().startCommand('wall.place');
      const probe = mountSkippedProbe();

      // Baseline visible: snaps to (5, 5) crossing and reports 1 skipped bent axis.
      const before = snapAt(MODEL_ID, 5.02, 5.02);
      assert.equal(before?.winner?.source, 'ifc-grid', `cold=${cold}: visible grid snaps`);
      assert.equal(before?.winner?.kind, 'gridIntersection');
      assert.equal(probe.read(), 1, `cold=${cold}: visible grid reports 1 skipped axis`);

      // Hide the owning IfcGrid via hiddenEntities.
      const globalGridId = toGlobalIdFromModels(useViewerStore.getState().models, MODEL_ID, grid.gridId);
      act(() => { useViewerStore.setState({ hiddenEntities: new Set([globalGridId]) }); });
      const hiddenSnap = snapAt(MODEL_ID, 5.02, 5.02);
      assert.notEqual(hiddenSnap?.winner?.source, 'ifc-grid', `cold=${cold}: hidden IfcGrid must not snap`);
      assert.equal(probe.read(), 0, `cold=${cold}: hidden IfcGrid must report 0 skipped axes`);

      // Unhide restores both snapping and skippedAxes.
      act(() => { useViewerStore.setState({ hiddenEntities: new Set() }); });
      const restoredSnap = snapAt(MODEL_ID, 5.02, 5.02);
      assert.equal(restoredSnap?.winner?.source, 'ifc-grid', `cold=${cold}: unhidden IfcGrid snaps again`);
      assert.equal(probe.read(), 1, `cold=${cold}: unhidden IfcGrid restores skippedAxes`);

      if (cold) {
        const sEnd = useViewerStore.getState();
        assert.equal(sEnd.mutationViews.size, 0, 'cold grid visibility checks register no mutation view');
        assert.equal(sEnd.storeEditors.size, 0, 'cold grid visibility checks cache no store editor');
        assert.equal(sEnd.dirtyModels.size, 0, 'cold grid visibility checks leave model clean');
        assert.equal(sEnd.mutationVersion, versionBefore, 'cold grid visibility checks do not bump mutationVersion');
        assert.deepEqual(editedModelBytes(dataStore, null), exportBefore, 'cold grid visibility checks leave export bytes unchanged');
      }

      useViewerStore.getState().exitModelWorkspace();
      cleanup();
    }
  });

  it('hiding a single straight axis removes only that axis and its crossings, while hiding the bent axis clears skippedAxes', async () => {
    const { grids: [grid] } = await openModelWithBentGrids([[5, 5]], true);
    assert.ok(useViewerStore.getState().enterModelWorkspace());
    useViewerStore.getState().startCommand('wall.place');
    const probe = mountSkippedProbe();

    // Hide straight axis U1 only: crossing (5, 5) disappears, VA at (7, 5) stays snappable, bent axis U2 stays skipped (1).
    const globalU1 = toGlobalIdFromModels(useViewerStore.getState().models, MODEL_ID, grid.u1AxisId);
    act(() => { useViewerStore.setState({ hiddenEntities: new Set([globalU1]) }); });
    const atCrossing = snapAt(MODEL_ID, 5.02, 5.02);
    assert.notEqual(atCrossing?.winner?.kind, 'gridIntersection', 'crossing involving hidden U1 must not snap');
    const alongVA = snapAt(MODEL_ID, 7, 5.02);
    assert.equal(alongVA?.winner?.source, 'ifc-grid', 'other visible axis VA remains snappable');
    assert.equal(alongVA?.winner?.kind, 'edge');
    assert.equal(probe.read(), 1, 'hiding a straight axis keeps visible bent axis counted in skippedAxes');

    // Hide only the bent axis U2: skippedAxes drops to 0 while crossing (5, 5) remains snappable.
    const globalBent = toGlobalIdFromModels(useViewerStore.getState().models, MODEL_ID, grid.bentAxisId);
    act(() => { useViewerStore.setState({ hiddenEntities: new Set([globalBent]) }); });
    const crossingStillActive = snapAt(MODEL_ID, 5.02, 5.02);
    assert.equal(crossingStillActive?.winner?.source, 'ifc-grid', 'straight crossing remains snappable when bent axis is hidden');
    assert.equal(crossingStillActive?.winner?.kind, 'gridIntersection');
    assert.equal(probe.read(), 0, 'hiding the bent axis clears skippedAxes');
  });

  it('honours typeVisibility.ifcGrid, hostHiddenIfcTypes, and model.visible while keeping isolation neutral (#8767)', async () => {
    await openModelWithBentGrids([[5, 5]], true);
    assert.ok(useViewerStore.getState().enterModelWorkspace());
    useViewerStore.getState().startCommand('wall.place');
    const probe = mountSkippedProbe();

    // 1. typeVisibility.ifcGrid = false disables both snapping and skippedAxes.
    act(() => {
      useViewerStore.setState({ typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: false } });
    });
    assert.notEqual(snapAt(MODEL_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'typeVisibility.ifcGrid=false disables grid snap');
    assert.equal(probe.read(), 0, 'typeVisibility.ifcGrid=false clears skippedAxes');

    act(() => {
      useViewerStore.setState({ typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true } });
    });
    assert.equal(snapAt(MODEL_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'typeVisibility.ifcGrid=true restores grid snap');
    assert.equal(probe.read(), 1, 'typeVisibility.ifcGrid=true restores skippedAxes');

    // 2. hostHiddenIfcTypes hiding IfcGridAxis disables both snapping and skippedAxes.
    act(() => { useViewerStore.setState({ hostHiddenIfcTypes: toHostHiddenIfcTypes(['IfcGridAxis']) }); });
    assert.notEqual(snapAt(MODEL_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'hostHiddenIfcTypes hides grid snap');
    assert.equal(probe.read(), 0, 'hostHiddenIfcTypes clears skippedAxes');

    act(() => { useViewerStore.setState({ hostHiddenIfcTypes: null }); });
    assert.equal(snapAt(MODEL_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid');
    assert.equal(probe.read(), 1);

    // 3. model.visible = false disables both snapping and skippedAxes, and restoring brings them back.
    const setModelVisible = (visible: boolean) => {
      const next = new Map(useViewerStore.getState().models);
      const current = next.get(MODEL_ID)!;
      next.set(MODEL_ID, { ...current, visible });
      useViewerStore.setState({ models: next });
    };
    act(() => { setModelVisible(false); });
    assert.notEqual(snapAt(MODEL_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'model.visible=false disables grid snap');
    assert.equal(probe.read(), 0, 'model.visible=false clears skippedAxes');

    act(() => { setModelVisible(true); });
    assert.equal(snapAt(MODEL_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'model.visible=true restores grid snap');
    assert.equal(probe.read(), 1, 'model.visible=true restores skippedAxes');

    // 4. Isolation does not hide grids (#8767).
    act(() => { useViewerStore.setState({ isolatedEntities: new Set([130]) }); });
    assert.equal(snapAt(MODEL_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'isolation keeps grid snapping active');
    assert.equal(probe.read(), 1, 'isolation keeps skippedAxes active');
  });

  it('uses federated global IDs (toGlobalIdFromModels with idOffset > 0) and supports partial multi-grid hides', async () => {
    const { grids: [grid1, grid2] } = await openModelWithBentGrids([[5, 5], [20, 5]], true);

    // Re-key MODEL_ID as a second federated model with idOffset = 1000 alongside a sibling model so models.size === 2.
    const FED_ID = 'fed-model-b';
    const baseModel = useViewerStore.getState().models.get(MODEL_ID)!;
    const siblingModel = { ...baseModel, id: 'fed-model-a', name: 'a.ifc', idOffset: 0 };
    const fedModel = { ...baseModel, id: FED_ID, name: 'b.ifc', idOffset: 1000 };
    useViewerStore.setState({
      models: new Map([[siblingModel.id, siblingModel], [fedModel.id, fedModel]]),
      activeModelId: FED_ID,
    });

    assert.ok(useViewerStore.getState().enterModelWorkspace({ modelId: FED_ID }));
    useViewerStore.getState().startCommand('wall.place');
    const probe = mountSkippedProbe();

    assert.equal(probe.read(), 2, 'two visible grids report 2 skipped bent axes');
    assert.equal(snapAt(FED_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'grid1 crossing snaps');
    assert.equal(snapAt(FED_ID, 20.02, 5.02)?.winner?.source, 'ifc-grid', 'grid2 crossing snaps');

    // Hiding raw local grid1.gridId (belonging to fed-model-a's offset 0) must NOT hide fed-model-b's grid1.
    act(() => { useViewerStore.setState({ hiddenEntities: new Set([grid1.gridId]) }); });
    assert.equal(snapAt(FED_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'raw local ID does not hide federated model grid');
    assert.equal(probe.read(), 2, 'raw local ID does not reduce federated model skippedAxes');

    // Hiding the federated global ID hides only grid1: skippedAxes drops 2 -> 1 and grid2 still snaps.
    const globalGrid1 = toGlobalIdFromModels(useViewerStore.getState().models, FED_ID, grid1.gridId);
    assert.notEqual(globalGrid1, grid1.gridId, 'federated global ID differs from local express ID');
    act(() => { useViewerStore.setState({ hiddenEntities: new Set([globalGrid1]) }); });
    assert.notEqual(snapAt(FED_ID, 5.02, 5.02)?.winner?.source, 'ifc-grid', 'hidden federated grid1 stops snapping');
    assert.equal(snapAt(FED_ID, 20.02, 5.02)?.winner?.source, 'ifc-grid', 'other visible federated grid2 still snaps');
    assert.equal(probe.read(), 1, 'hiding grid1 drops skippedAxes from 2 to 1');

    // Hiding both grids clears all snaps and sets skippedAxes to 0.
    const globalGrid2 = toGlobalIdFromModels(useViewerStore.getState().models, FED_ID, grid2.gridId);
    act(() => { useViewerStore.setState({ hiddenEntities: new Set([globalGrid1, globalGrid2]) }); });
    assert.notEqual(snapAt(FED_ID, 20.02, 5.02)?.winner?.source, 'ifc-grid', 'hiding both federated grids stops all grid snaps');
    assert.equal(probe.read(), 0, 'hiding both federated grids clears skippedAxes');
  });
});
