/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15068: wall reads on a freshly opened model (no registered mutation view
 * yet, before any edit or selection) across PlanView, WorkplaneScene,
 * modelWallAxes / semantic snap, and mutation-wall-joins. Cold reads must find
 * imported walls and joins without registering edit state, and switch cleanly
 * to the live overlay once an edit commits.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
installLayout();
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { addGridToStore, addWallToStore, rectangularGridAxes, resolveSpatialAnchor, type GridAxisSegment } from '@ifc-lite/create';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { configureMutationView } from '@/utils/configureMutationView';
import { cleanup, render } from '@/test/render.js';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { editedModelBytes } from '@/lib/export/edited-model-bytes';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import { PlanView } from '@/components/viewer/plan/PlanView';
import { usePlanGridAxes } from '@/components/viewer/plan/usePlanGridAxes';
import { PLAN_CUT_DEBOUNCE_MS } from '@/components/viewer/plan/usePlanCut';
import { WorkplaneScene } from '@/components/viewer/model/WorkplaneScene';
import { useSkippedGridAxes } from '@/components/viewer/tools/command/useSkippedGridAxes';
import { storeyGrids } from '@/lib/snap/sources/ifc-grid-store';
import { SceneLayersContext } from '@/components/viewport-ui/scene/SceneLayers';
import { SceneProjectorContext } from '@/components/viewport-ui/scene/SceneProjectorProvider';
import { SceneProjector } from '@/components/viewport-ui/scene/projector';
import type { ProjectorSource } from '@/components/viewport-ui/scene/types';
import { modelWallAxes } from './model-wall-axes.js';
import { modelSnapSources, NO_MODIFIERS, solveCommandSnap } from './snap-solve.js';
import { getCommandRuntime } from './runtime.js';
import { setRequestRemesh } from './transaction.js';
import { resolveWorkplane } from './registry.js';
import { joinedPartnersOf, joinPlacedWallIn, reshapeWallsIn } from '@/store/slices/mutation-wall-joins';
import './builtin.js';

await loadDrawing2DHeavy();

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const settle = () => wait(PLAN_CUT_DEBOUNCE_MS + 250);

interface FreshWalls {
  wallA: number;
  wallB: number;
  wallC: number;
  isolatedWall: number;
}

let restoreRemesh: () => void = () => {};
let walls: FreshWalls = { wallA: 0, wallB: 0, wallC: 0, isolatedWall: 0 };

/**
 * Reopen the fixture with four imported walls on STOREY and NO registered
 * mutation view or store editor:
 *  - wallA: (-2,0) -> (12,0), joined to wallB at (12,0)
 *  - wallB: (12,0) -> (12,4), joined to wallA at (12,0)
 *  - wallC: (-2,0) -> (-2,4), meeting wallA at (-2,0) but not yet joined
 *  - isolatedWall: (20,20) -> (24,20), far from the others
 */
async function openFreshModelWithWalls(): Promise<FreshWalls> {
  const view = await seedModelingSession();
  const add = (start: [number, number, number], end: [number, number, number]) => {
    const added = useViewerStore.getState().addWall(MODEL_ID, STOREY, { Start: start, End: end, Thickness: 0.2, Height: 3 });
    assert.ok('expressId' in added);
    return { id: added.expressId, guid: String(view.getNewEntity(added.expressId)!.attributes[0]) };
  };
  const a = add([-2, 0, 0], [12, 0, 0]);
  const b = add([12, 0, 0], [12, 4, 0]);
  const joined = joinPlacedWallIn(useViewerStore, MODEL_ID, STOREY, b.id, [a.id]);
  assert.ok(joined.ok && joined.joined.includes(a.id), 'seed join between A and B');
  const c = add([-2, 0, 0], [-2, 4, 0]);
  const iso = add([20, 20, 0], [24, 20, 0]);

  // Seed one imported IfcGrid at (5, 5): U1 ('1') at x=5, VA ('A') at y=5, VB ('B') at y=9,
  // plus U2 ('2') bent into a 3-point non-collinear polyline so skippedAxes === 1.
  const seedStore = useViewerStore.getState().models.get(MODEL_ID)!.ifcDataStore!;
  const seedEditor = new StoreEditor(seedStore, view);
  const seedGrid = addGridToStore(seedEditor, resolveSpatialAnchor(seedStore, STOREY, view), {
    Position: [5, 5, 0],
    ...rectangularGridAxes({ UOffsets: [0, 4], VOffsets: [0, 4], Overhang: 1 }),
  });
  const u2Axis = view.getNewEntity(seedGrid.uAxisIds[1])!;
  const u2CurveId = Number(String(u2Axis.attributes[1]).slice(1));

  const bytes = editedModelBytes(seedStore, view);
  const rawStep = new TextDecoder().decode(bytes);
  const bentRe = new RegExp(`(#${u2CurveId}=IFCPOLYLINE\\(\\()(#\\d+),(#\\d+)(\\)\\);)`);
  assert.ok(bentRe.test(rawStep), 'exported STEP contains U2 grid axis polyline');
  const stepWithBentAxis = rawStep
    .replace('ENDSEC;\nEND-ISO-10303-21;', '#999999=IFCCARTESIANPOINT((6.,2.));\nENDSEC;\nEND-ISO-10303-21;')
    .replace(bentRe, '$1$2,#999999,$3$4');
  assert.ok(stepWithBentAxis.includes('#999999'), 'bent midpoint inserted into U2 grid axis');
  await seedModelingSession({ step: stepWithBentAxis });
  useViewerStore.setState({
    mutationViews: new Map(),
    storeEditors: new Map(),
    dirtyModels: new Set(),
    changeSets: new Map(),
    activeChangeSetId: null,
    undoStacks: new Map(),
    redoStacks: new Map(),
  });

  const dataStore = useViewerStore.getState().models.get(MODEL_ID)!.ifcDataStore!;
  const findByGuid = (guid: string) => {
    const found = [...dataStore.entityIndex.byId.keys()].find((id) => dataStore.entities.getGlobalId(id) === guid);
    assert.ok(found, `imported wall ${guid} must exist in reopened model`);
    return found;
  };
  return {
    wallA: findByGuid(a.guid),
    wallB: findByGuid(b.guid),
    wallC: findByGuid(c.guid),
    isolatedWall: findByGuid(iso.guid),
  };
}

function assertCleanColdState(versionBefore: number, exportBefore: Uint8Array): void {
  const s = useViewerStore.getState();
  const dataStore = s.models.get(MODEL_ID)!.ifcDataStore!;
  assert.equal(s.mutationViews.size, 0, 'cold read registers no mutation view');
  assert.equal(s.storeEditors.size, 0, 'cold read caches no store editor');
  assert.equal(s.dirtyModels.size, 0, 'cold read leaves model clean');
  assert.equal(s.mutationVersion, versionBefore, 'cold read is not an edit');
  assert.deepEqual(editedModelBytes(dataStore, s.mutationViews.get(MODEL_ID) ?? null), exportBefore, 'cold read leaves export unchanged');
}

beforeEach(async () => {
  restoreRemesh = setRequestRemesh(() => {});
  walls = await openFreshModelWithWalls();
});

afterEach(() => {
  restoreRemesh();
  useViewerStore.getState().exitModelWorkspace();
  cleanup();
});

describe('freshly opened model wall reads (no mutation view, #15068)', () => {
  it('PlanView renders imported wall axes without registering edit state', async () => {
    const s0 = useViewerStore.getState();
    const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
    assert.equal(s0.mutationViews.size, 0);
    const exportBefore = editedModelBytes(dataStore, null).slice();
    assert.ok(s0.enterModelWorkspace());

    const ui = render(<PlanView layout="split" />);
    await settle();

    const axesLayer = ui.querySelector('[data-plan-layer="axes"]');
    assert.ok(axesLayer, 'plan axes layer rendered');
    for (const id of [walls.wallA, walls.wallB, walls.wallC, walls.isolatedWall]) {
      assert.ok(ui.querySelector(`[data-plan-axis="${id}"]`), `plan renders axis for imported wall #${id}`);
    }
    assertCleanColdState(s0.mutationVersion, exportBefore);
  });

  it('WorkplaneScene frames imported storey wall axes without registering edit state', () => {
    const s0 = useViewerStore.getState();
    const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
    assert.equal(s0.mutationViews.size, 0);
    const exportBefore = editedModelBytes(dataStore, null).slice();
    assert.ok(s0.enterModelWorkspace());

    const session = useViewerStore.getState().session!;
    const plane = resolveWorkplane(useViewerStore.getState(), session.modelId, session.workplane!);
    assert.ok(!('refused' in plane));

    const svgLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const domLayer = document.createElement('div');
    document.body.append(svgLayer, domLayer);

    const pending: FrameRequestCallback[] = [];
    const source: ProjectorSource = {
      isDirty: () => false,
      getCanvasSize: () => ({ width: 800, height: 600 }),
      getCamera: () => ({
        projectToScreen: (p) => ({ x: p.x, y: p.z }),
      }),
    };
    const projector = new SceneProjector(source, {
      requestFrame: (cb) => { pending.push(cb); return pending.length; },
      cancelFrame: () => {},
    });

    try {
      render(
        <SceneProjectorContext.Provider value={projector}>
          <SceneLayersContext.Provider value={{ svg: svgLayer, dom: domLayer }}>
            <WorkplaneScene />
          </SceneLayersContext.Provider>
        </SceneProjectorContext.Provider>,
      );
      act(() => {
        for (let step = 0; step < 5 && pending.length > 0; step++) pending.shift()!(16);
      });

      const poly = svgLayer.querySelector('polygon[data-scene-primitive="plane-outline"]');
      assert.ok(poly, 'WorkplaneScene rendered plane-outline polygon');
      const pointsAttr = poly.getAttribute('points') ?? '';
      const pts = pointsAttr.trim().split(/\s+/).map((pair) => pair.split(',').map(Number) as [number, number]);
      assert.equal(pts.length, 4, 'outline has 4 corners');

      // Walls span [-2..24] x [0..20] in workplane-local metres (enclosing fixture MESH_WALL #130); WorkplaneScene adds 1 m margin => [-3..25] x [-1..21].
      const expectedCorners = [[-3, -1], [25, -1], [25, 21], [-3, 21]].map(([x, y]) => {
        const [rx, , rz] = plane.localToRender([x, y, 0]);
        return [rx, rz] as [number, number];
      });
      for (let i = 0; i < 4; i++) {
        assert.ok(Math.abs(pts[i][0] - expectedCorners[i][0]) < 1e-4, `corner ${i} x: got ${pts[i][0]}, expected ${expectedCorners[i][0]}`);
        assert.ok(Math.abs(pts[i][1] - expectedCorners[i][1]) < 1e-4, `corner ${i} y: got ${pts[i][1]}, expected ${expectedCorners[i][1]}`);
      }
      assertCleanColdState(s0.mutationVersion, exportBefore);
    } finally {
      projector.stop();
      svgLayer.remove();
      domLayer.remove();
    }
  });

  it('modelWallAxes and semantic wall snapping find imported walls without registering edit state', () => {
    const s0 = useViewerStore.getState();
    const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
    assert.equal(s0.mutationViews.size, 0);
    const exportBefore = editedModelBytes(dataStore, null).slice();
    assert.ok(s0.enterModelWorkspace());

    const axes = modelWallAxes(MODEL_ID, STOREY);
    assert.ok(axes.has(walls.wallA), 'wallA axis present');
    assert.ok(axes.has(walls.wallB), 'wallB axis present');
    assert.ok(axes.has(walls.wallC), 'wallC axis present');
    assert.ok(axes.has(walls.isolatedWall), 'isolatedWall axis present');

    useViewerStore.getState().startCommand('wall.place');
    const runtime = getCommandRuntime();
    assert.ok(runtime.ctx?.workplane, 'wall.place has a workplane');
    const solved = solveCommandSnap(runtime, runtime.ctx.workplane, {
      cursor: [12.02, 0.02],
      metresPerPixel: 0.01,
      sources: modelSnapSources(MODEL_ID),
      mods: NO_MODIFIERS,
    });
    assert.ok(solved, 'snap solved');
    assert.equal(solved.winner?.source, 'semantic', 'semantic wall axis snap won');
    assert.equal(solved.winner?.kind, 'endpoint', 'snapped to imported wall endpoint');
    assert.ok(Math.abs(solved.local[0] - 12) < 1e-6 && Math.abs(solved.local[1] - 0) < 1e-6, `snapped local ${JSON.stringify(solved.local)}`);
    assertCleanColdState(s0.mutationVersion, exportBefore);
  });

  it('joinedPartnersOf reads imported wall joins without registering edit state', () => {
    const s0 = useViewerStore.getState();
    const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
    assert.equal(s0.mutationViews.size, 0);
    const exportBefore = editedModelBytes(dataStore, null).slice();

    const partners = joinedPartnersOf(useViewerStore.getState(), MODEL_ID, [walls.wallA]);
    assert.deepEqual(partners, [walls.wallB], 'finds imported joined partner wallB');
    assertCleanColdState(s0.mutationVersion, exportBefore);
  });

  it('joinPlacedWallIn finds imported partner walls on a freshly opened model, and no-op registers no edit state', () => {
    const s0 = useViewerStore.getState();
    const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
    assert.equal(s0.mutationViews.size, 0);
    const exportBefore = editedModelBytes(dataStore, null).slice();

    const noop = joinPlacedWallIn(useViewerStore, MODEL_ID, STOREY, walls.isolatedWall, []);
    assert.deepEqual(noop, { ok: true, joined: [], skipped: [] });
    assertCleanColdState(s0.mutationVersion, exportBefore);

    const skippedAll = joinPlacedWallIn(useViewerStore, MODEL_ID, STOREY, walls.isolatedWall, [walls.wallA]);
    assert.ok(skippedAll.ok);
    assert.deepEqual(skippedAll.joined, []);
    assert.equal(skippedAll.skipped.length, 1, 'non-meeting chain partner skipped');
    assertCleanColdState(s0.mutationVersion, exportBefore);

    const refusedReshape = reshapeWallsIn(useViewerStore, MODEL_ID, [{ wallId: walls.isolatedWall, start: [20, 20], end: [20, 20] }], {});
    assert.equal(refusedReshape.ok, false, 'zero-length reshape refused');
    assertCleanColdState(s0.mutationVersion, exportBefore);

    const joined = joinPlacedWallIn(useViewerStore, MODEL_ID, STOREY, walls.wallC, []);
    assert.ok(joined.ok, joined.ok ? '' : joined.reason);
    assert.deepEqual(joined.joined, [walls.wallA], 'wallC finds and joins imported wallA');
    assert.equal(useViewerStore.getState().mutationViews.size, 1, 'a real join registers the live view');
    assert.deepEqual(joinedPartnersOf(useViewerStore.getState(), MODEL_ID, [walls.wallC]), [walls.wallA], 'cold-to-live handoff sees the new join');

    const added = useViewerStore.getState().addWall(MODEL_ID, STOREY, { Start: [30, 0, 0], End: [34, 0, 0], Thickness: 0.2, Height: 3 });
    assert.ok('expressId' in added);
    assert.ok(modelWallAxes(MODEL_ID, STOREY).has(added.expressId), 'modelWallAxes switches to the live view after the first edit');
  });

  it('semanticSource and ifcGridSource rebuild when registerMutationView attaches a view without bumping mutationVersion', () => {
    const s0 = useViewerStore.getState();
    const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
    assert.equal(s0.mutationViews.size, 0);
    const versionBefore = s0.mutationVersion;
    assert.ok(s0.enterModelWorkspace());
    useViewerStore.getState().startCommand('wall.place');
    const runtime = getCommandRuntime();
    const plane = runtime.ctx?.workplane;
    assert.ok(plane, 'wall.place has a workplane');

    // Warm both semanticSource and ifcGridSource caches BEFORE any mutation view exists.
    const coldWallMiss = solveCommandSnap(runtime, plane, {
      cursor: [30.02, 0.02],
      metresPerPixel: 0.01,
      sources: modelSnapSources(MODEL_ID),
      mods: NO_MODIFIERS,
    });
    assert.notEqual(coldWallMiss?.winner?.source, 'semantic', 'no wall at (30, 0) before view is registered');
    const coldGridMiss = solveCommandSnap(runtime, plane, {
      cursor: [15.02, 15.02],
      metresPerPixel: 0.01,
      sources: modelSnapSources(MODEL_ID),
      mods: NO_MODIFIERS,
    });
    assert.notEqual(coldGridMiss?.winner?.source, 'ifc-grid', 'no grid intersection at (15, 15) before view is registered');

    // Build an off-store view carrying a new wall at (30, 0)->(34, 0) and a new grid crossing at (15, 15),
    // then register it via registerMutationView (which does NOT bump mutationVersion).
    const view = new MutablePropertyView(null, MODEL_ID);
    configureMutationView(view, dataStore);
    const editor = new StoreEditor(dataStore, view);
    const anchor = resolveSpatialAnchor(dataStore, STOREY, view);
    addWallToStore(editor, anchor, { Start: [30, 0, 0], End: [34, 0, 0], Thickness: 0.2, Height: 3 });
    addGridToStore(editor, anchor, {
      Position: [15, 15, 0],
      ...rectangularGridAxes({ UOffsets: [0], VOffsets: [0], Overhang: 2 }),
    });
    useViewerStore.getState().registerMutationView(MODEL_ID, view);
    assert.equal(useViewerStore.getState().mutationVersion, versionBefore, 'registerMutationView leaves mutationVersion unchanged');

    // Both snap sources must invalidate their pre-view cache immediately without a mutationVersion bump.
    const wallHit = solveCommandSnap(runtime, plane, {
      cursor: [30.02, 0.02],
      metresPerPixel: 0.01,
      sources: modelSnapSources(MODEL_ID),
      mods: NO_MODIFIERS,
    });
    assert.equal(wallHit?.winner?.source, 'semantic', 'semanticSource rebuilt after registerMutationView without mutationVersion bump');
    assert.equal(wallHit?.winner?.kind, 'endpoint');
    assert.ok(Math.abs(wallHit!.local[0] - 30) < 1e-6 && Math.abs(wallHit!.local[1] - 0) < 1e-6);

    const gridHit = solveCommandSnap(runtime, plane, {
      cursor: [15.02, 15.02],
      metresPerPixel: 0.01,
      sources: modelSnapSources(MODEL_ID),
      mods: NO_MODIFIERS,
    });
    assert.equal(gridHit?.winner?.source, 'ifc-grid', 'ifcGridSource rebuilt after registerMutationView without mutationVersion bump');
    assert.equal(gridHit?.winner?.kind, 'gridIntersection');
    assert.ok(Math.abs(gridHit!.local[0] - 15) < 1e-6 && Math.abs(gridHit!.local[1] - 15) < 1e-6);
  });

  it('cold design-grid reads work on a freshly opened model across ifcGridSource, usePlanGridAxes, and useSkippedGridAxes and match a live edit view', () => {
    const s0 = useViewerStore.getState();
    const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
    assert.equal(s0.mutationViews.size, 0);
    const exportBefore = editedModelBytes(dataStore, null).slice();
    assert.ok(s0.enterModelWorkspace());
    useViewerStore.setState({
      typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true },
    });
    useViewerStore.getState().startCommand('wall.place');
    const runtime = getCommandRuntime();
    const plane = runtime.ctx?.workplane ?? null;
    assert.ok(plane, 'wall.place has a workplane');

    // 1. ifcGridSource snaps to the imported (5, 5) grid crossing without registering edit state.
    const solved = solveCommandSnap(runtime, plane, {
      cursor: [5.02, 5.02],
      metresPerPixel: 0.01,
      sources: modelSnapSources(MODEL_ID),
      mods: NO_MODIFIERS,
    });
    assert.equal(solved?.winner?.source, 'ifc-grid', 'ifcGridSource snaps to imported grid on a freshly opened model');
    assert.equal(solved?.winner?.kind, 'gridIntersection', 'snapped to imported U1/VA grid intersection');
    assert.ok(Math.abs(solved!.local[0] - 5) < 1e-6 && Math.abs(solved!.local[1] - 5) < 1e-6);

    // 2. usePlanGridAxes and useSkippedGridAxes read imported straight axes + skipped curved/bent axis count cold.
    // Mount in separate components so one hook's store subscription cannot trigger re-renders for the other.
    let drawnAxes: readonly GridAxisSegment[] = [];
    let skipped = -1;
    let skippedAlt = -1;
    function PlanGridProbe(): null {
      drawnAxes = usePlanGridAxes();
      return null;
    }
    function SkippedGridProbe(): null {
      skipped = useSkippedGridAxes(runtime.command, runtime.gesture, plane, false);
      skippedAlt = useSkippedGridAxes(runtime.command, runtime.gesture, plane, true);
      return null;
    }
    render(
      <>
        <PlanGridProbe />
        <SkippedGridProbe />
      </>,
    );

    assert.deepEqual(drawnAxes.map((a) => `${a.family}${a.AxisTag}`), ['U1', 'VA', 'VB'], 'usePlanGridAxes reads imported straight axes cold');
    assert.equal(skipped, 1, 'useSkippedGridAxes reports bent/unreadable imported axis cold');
    assert.equal(skippedAlt, 0, 'Alt suspends snapping so skippedAxes reports 0');
    assertCleanColdState(s0.mutationVersion, exportBefore);

    // Respects entity hiding on a freshly opened model without registering edit state.
    const axisToHide = toGlobalIdFromModels(useViewerStore.getState().models, MODEL_ID, drawnAxes[0].axisId);
    act(() => { useViewerStore.setState({ hiddenEntities: new Set([axisToHide]) }); });
    assert.deepEqual(drawnAxes.map((a) => `${a.family}${a.AxisTag}`), ['VA', 'VB'], 'usePlanGridAxes filters hidden axis cold');
    act(() => { useViewerStore.setState({ hiddenEntities: new Set() }); });
    assertCleanColdState(s0.mutationVersion, exportBefore);

    // 3. Parity check: attaching an empty live edit view gives the exact same axes and skippedAxes count.
    const coldSnapshot = drawnAxes.map((a) => ({ axisId: a.axisId, family: a.family, AxisTag: a.AxisTag, a: a.a, b: a.b }));
    const liveView = new MutablePropertyView(null, MODEL_ID);
    configureMutationView(liveView, dataStore);
    act(() => { useViewerStore.getState().registerMutationView(MODEL_ID, liveView); });

    const liveGrids = storeyGrids(dataStore, liveView, STOREY);
    assert.equal(liveGrids.skippedAxes, skipped, 'live edit view reports identical skippedAxes count');
    assert.deepEqual(
      liveGrids.axes.map((a) => ({ axisId: a.axisId, family: a.family, AxisTag: a.AxisTag, a: a.a, b: a.b })),
      coldSnapshot,
      'live edit view reports identical grid axes as cold fresh-model read',
    );
    assert.deepEqual(
      drawnAxes.map((a) => ({ axisId: a.axisId, family: a.family, AxisTag: a.AxisTag, a: a.a, b: a.b })),
      coldSnapshot,
      'usePlanGridAxes with live view matches cold fresh-model read',
    );
    assert.equal(skipped, 1, 'useSkippedGridAxes with live view matches cold fresh-model read');

    // 4. Reactivity without a mutationVersion bump: registering an overlay that deletes the imported
    // grid must immediately update both usePlanGridAxes and useSkippedGridAxes, and clearing it
    // without bumping mutationVersion must restore the cold axes and skipped count.
    const versionBeforeViewSwap = useViewerStore.getState().mutationVersion;
    const deletedGridView = new MutablePropertyView(null, MODEL_ID);
    configureMutationView(deletedGridView, dataStore);
    const deleteEditor = new StoreEditor(dataStore, deletedGridView);
    for (const gridId of liveGrids.gridIds) deleteEditor.removeEntity(gridId);
    act(() => { useViewerStore.getState().registerMutationView(MODEL_ID, deletedGridView); });
    assert.equal(useViewerStore.getState().mutationVersion, versionBeforeViewSwap, 'registerMutationView did not bump mutationVersion');
    assert.equal(drawnAxes.length, 0, 'usePlanGridAxes reacts immediately to registered view without mutationVersion bump');
    assert.equal(skipped, 0, 'useSkippedGridAxes reacts immediately to registered view without mutationVersion bump');

    act(() => { useViewerStore.getState().clearMutationView(MODEL_ID); });
    assert.equal(useViewerStore.getState().mutationVersion, versionBeforeViewSwap, 'clearing empty-history view did not bump mutationVersion');
    assert.deepEqual(
      drawnAxes.map((a) => ({ axisId: a.axisId, family: a.family, AxisTag: a.AxisTag, a: a.a, b: a.b })),
      coldSnapshot,
      'usePlanGridAxes restores cold axes after clearing view without mutationVersion bump',
    );
    assert.equal(skipped, 1, 'useSkippedGridAxes restores cold skipped count after clearing view without mutationVersion bump');
  });
});
