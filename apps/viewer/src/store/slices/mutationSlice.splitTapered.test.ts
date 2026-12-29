/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { asExpressIdRef, readAttributes } from '@/lib/placement-core';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';

function created(result: { expressId: number } | { error: string }): number {
  assert.ok('expressId' in result, `builder failed: ${'error' in result ? result.error : ''}`);
  return result.expressId;
}

describe('viewer split projection and commit for tapered linear elements (#15604)', () => {
  beforeEach(() => seedModelingSession({ unit: 'metre' }));
  afterEach(() => useViewerStore.getState().exitModelWorkspace());

  it('readLinearElementSplitProjection resolves a tapered beam and split preserves both tapered halves', () => {
    const state = useViewerStore.getState();
    const beamId = created(state.addBeam(MODEL_ID, STOREY, {
      Start: [0, 0, 3],
      End: [6, 0, 3],
      Width: 0.2,
      Height: 0.2,
    }));
    const live = useViewerStore.getState();
    const dataStore = live.models.get(MODEL_ID)!.ifcDataStore!;
    const view = live.mutationViews.get(MODEL_ID)!;
    const editor = live.storeEditors.get(MODEL_ID)!;
    const beamAttrs = readAttributes(dataStore, view, editor, beamId)!;
    const shapeId = asExpressIdRef(beamAttrs[6])!;
    const reps = readAttributes(dataStore, view, editor, shapeId)![2] as unknown[];
    const shapeRepId = asExpressIdRef(reps[0])!;
    const items = readAttributes(dataStore, view, editor, shapeRepId)![3] as unknown[];
    const oldSolidId = asExpressIdRef(items[0])!;
    const oldSolid = readAttributes(dataStore, view, editor, oldSolidId)!;

    const endPt = editor.addEntity('IfcCartesianPoint', [[0, 0]]).expressId;
    const endPos = editor.addEntity('IfcAxis2Placement2D', [`#${endPt}`, null]).expressId;
    const endProfile = editor.addEntity('IfcRectangleProfileDef', ['.AREA.', null, `#${endPos}`, 0.4, 0.4]).expressId;
    const taperedSolid = editor.addEntity('IfcExtrudedAreaSolidTapered', [
      `#${asExpressIdRef(oldSolid[0])!}`,
      `#${asExpressIdRef(oldSolid[1])!}`,
      `#${asExpressIdRef(oldSolid[2])!}`,
      6,
      `#${endProfile}`,
    ]).expressId;
    editor.setPositionalAttribute(shapeRepId, 3, [`#${taperedSolid}`]);
    editor.removeEntity(oldSolidId);

    const s = useViewerStore.getState();
    assert.deepEqual(s.readSplitTarget(MODEL_ID, beamId), { ok: true, kind: 'linear' });
    const projection = s.readLinearElementSplitProjection(MODEL_ID, beamId, [4, 0.2, 3]);
    assert.ok(projection !== null, 'Split hover/multi-split projection must resolve tapered beams');
    assert.equal(projection.elementType, 'IfcBeam');
    assert.ok(Math.abs(projection.distance - 4) < 1e-9);
    assert.ok(Math.abs(projection.length - 6) < 1e-9);
    assert.ok(Math.abs(projection.cutPoint[0] - 4) < 1e-9);

    const split = useViewerStore.getState().splitLinearElementAtDistance(MODEL_ID, beamId, projection.distance);
    assert.ok(split.ok, split.ok ? '' : split.reason);
    if (!split.ok) return;

    const leftProj = useViewerStore.getState().readLinearElementSplitProjection(MODEL_ID, split.left.expressId, [2, 0, 3]);
    const rightProj = useViewerStore.getState().readLinearElementSplitProjection(MODEL_ID, split.right.expressId, [5, 0, 3]);
    assert.ok(leftProj && rightProj);
    assert.ok(Math.abs(leftProj.length - 4) < 1e-9);
    assert.ok(Math.abs(rightProj.length - 2) < 1e-9);

    const rightAttrs = readAttributes(dataStore, view, editor, split.right.expressId)!;
    const rightShape = readAttributes(dataStore, view, editor, asExpressIdRef(rightAttrs[6])!)!;
    const rightRep = readAttributes(dataStore, view, editor, asExpressIdRef((rightShape[2] as unknown[])[0])!)!;
    const rightSolidId = asExpressIdRef((rightRep[3] as unknown[])[0])!;
    assert.equal(editor.getEntityType(rightSolidId)?.toUpperCase(), 'IFCEXTRUDEDAREASOLIDTAPERED');
    const rightSolid = readAttributes(dataStore, view, editor, rightSolidId)!;
    const rightStartProf = readAttributes(dataStore, view, editor, asExpressIdRef(rightSolid[0])!)!;
    assert.ok(Math.abs((rightStartProf[3] as number) - 1 / 3) < 1e-9);
  });
});
