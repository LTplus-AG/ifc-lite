/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Colours per triangle and a texture name the shape they belong to, not the
 * other way round. Each everyday action that re-meshes an imported element
 * must send them to the mesher along with the shape, or the element comes back
 * in one colour. That the mesher then gives the load's meshes is
 * `scripts/lib/wasm-remesh-contracts.mjs`.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { MESH_WALL, MODEL_ID, fixtureStep, seedModelingSession } from '@/test/modeling-session-fixture';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher';
import type { SnapResult } from '@/lib/snap/types';
import '@/lib/commands/modeling/builtin.js';
import { commandPointerDown, commandPointerMove, getCommandRuntime } from '@/lib/commands/modeling/runtime.js';

/** The imported mesh wall as a 6 × 0.2 × 3 m box with a palette and a texture. */
const STEP = fixtureStep({})
  .replace(/#136=.*;/, '#136=IFCCARTESIANPOINTLIST3D(((0.,-0.1,0.),(6.,-0.1,0.),(6.,0.1,0.),(0.,0.1,0.),(0.,-0.1,3.),(6.,-0.1,3.),(6.,0.1,3.),(0.,0.1,3.)));')
  .replace(/#137=.*;/, `#137=IFCTRIANGULATEDFACESET(#136,$,.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8)),$);
#700=IFCCOLOURRGBLIST(((1.,0.,0.),(0.,0.,1.)));
#701=IFCINDEXEDCOLOURMAP(#137,$,#700,(1,1,1,1,1,1,2,2,2,2,2,2));
#702=IFCIMAGETEXTURE(.T.,.T.,$,$,$,'brick.png');
#703=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));
#704=IFCINDEXEDTRIANGLETEXTUREMAP((#702),#137,#703,((1,2,3),(1,2,3),(1,2,3),(1,2,3),(1,2,3),(1,2,3),(1,2,3),(1,2,3),(1,2,3),(1,2,3),(1,2,3),(1,2,3)));`);

let mesher: ReturnType<typeof installScriptedMesher>;

/** A click at session-workplane local (x, y). */
function click(x: number, y: number): void {
  const plane = getCommandRuntime().ctx?.workplane;
  assert.ok(plane, 'the session has a workplane');
  const at: SnapResult = { local: [x, y], render: plane.localToRender([x, y, 0]), winner: null, guides: [], locked: false };
  commandPointerMove(at);
  commandPointerDown(at);
}

/** The mesher was asked for `target` and got its shape, its palette and its texture. */
async function assertSentWithPresentation(target: number): Promise<void> {
  await settleRemesh();
  const request = mesher.requests.find((sent) => sent.targets.includes(target));
  assert.ok(request, `#${target} is re-meshed`);
  const text = new TextDecoder().decode(request.buffer);
  for (const record of ['#137=IFCTRIANGULATEDFACESET(', '#701=IFCINDEXEDCOLOURMAP(#137,', '#700=IFCCOLOURRGBLIST(',
    '#704=IFCINDEXEDTRIANGLETEXTUREMAP((#702),#137,', '#702=IFCIMAGETEXTURE(', '#703=IFCTEXTUREVERTEXLIST(']) {
    assert.ok(text.includes(record), `${record} is sent`);
  }
}

describe('an imported wall keeps its colours per triangle and its texture', () => {
  beforeEach(async () => {
    await seedModelingSession({ step: STEP });
    mesher = installScriptedMesher();
    const geometry = useViewerStore.getState().models.get(MODEL_ID)!.geometryResult!;
    geometry.coordinateInfo.wasmRtcFrame = { x: 0, y: 0, z: 0, needsShift: false };
  });
  afterEach(() => {
    useViewerStore.getState().exitModelWorkspace();
    mesher.restore();
  });

  it('when it is moved', async () => {
    const s = useViewerStore.getState();
    s.setSelectedEntityIds([toGlobalIdFromModels(s.models, MODEL_ID, MESH_WALL)]);
    s.startCommand('element.move');
    click(0, 5);
    click(1, 7);
    await assertSentWithPresentation(MESH_WALL);
  });

  it('when it is copied', async () => {
    const copy = useViewerStore.getState().duplicateEntity(MODEL_ID, MESH_WALL);
    assert.ok('expressId' in copy);
    await assertSentWithPresentation(copy.expressId);
  });

  // With the door in it the wall has one colour, as on a load: a cut rebuilds
  // the corners the maps name. Without the door they must be there again.
  it('when a door placed in it is undone', async () => {
    useViewerStore.getState().startCommand('door.place');
    click(3, 5);
    await settleRemesh();
    const cut = mesher.requests.splice(0).find((sent) => sent.targets.includes(MESH_WALL));
    assert.match(new TextDecoder().decode(cut?.buffer), /=IFCRELVOIDSELEMENT\([^;]*,#130,/, 'the door cut the wall');
    useViewerStore.getState().undo(MODEL_ID);
    await assertSentWithPresentation(MESH_WALL);
    assert.doesNotMatch(new TextDecoder().decode(mesher.requests[0].buffer), /IFCRELVOIDSELEMENT/, 'the wall is whole again');
  });
});
