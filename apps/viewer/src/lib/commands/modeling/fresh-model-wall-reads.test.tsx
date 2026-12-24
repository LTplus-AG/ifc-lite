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
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { editedModelBytes } from '@/lib/export/edited-model-bytes';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import { PlanView } from '@/components/viewer/plan/PlanView';
import { PLAN_CUT_DEBOUNCE_MS } from '@/components/viewer/plan/usePlanCut';
import { WorkplaneScene } from '@/components/viewer/model/WorkplaneScene';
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

  const bytes = editedModelBytes(useViewerStore.getState().models.get(MODEL_ID)!.ifcDataStore!, view);
  await seedModelingSession({ step: new TextDecoder().decode(bytes) });
  useViewerStore.setState({ mutationViews: new Map(), storeEditors: new Map() });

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
    const exportBefore = editedModelBytes(dataStore, null);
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
    const exportBefore = editedModelBytes(dataStore, null);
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
    const exportBefore = editedModelBytes(dataStore, null);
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
    const exportBefore = editedModelBytes(dataStore, null);

    const partners = joinedPartnersOf(useViewerStore.getState(), MODEL_ID, [walls.wallA]);
    assert.deepEqual(partners, [walls.wallB], 'finds imported joined partner wallB');
    assertCleanColdState(s0.mutationVersion, exportBefore);
  });

  it('joinPlacedWallIn finds imported partner walls on a freshly opened model, and no-op registers no edit state', () => {
    const s0 = useViewerStore.getState();
    const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
    assert.equal(s0.mutationViews.size, 0);
    const exportBefore = editedModelBytes(dataStore, null);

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
});
