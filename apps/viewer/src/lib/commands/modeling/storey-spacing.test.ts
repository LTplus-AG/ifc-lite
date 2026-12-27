/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Storeys are ordered and measured by where their placements put them, not by
 * the Elevation they state (#15348). Every reader of the storey list is asked
 * here, on a file whose two disagree.
 */

import '@/test/setup-dom.js';
import '@/lib/placement-edit.boot';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { pickTopStorey } from '@/store/levelDisplay';
import { MODEL_ID, seedModelingSession } from '@/test/modeling-session-fixture';
import { wallMesh } from '@/test/room-walls-fixture';
import { levelTargetOf } from '@/lib/level-targets';
import { levelHeights } from '@/lib/push-pull/push-pull-snap';
import { readPushPullTarget } from '@/lib/push-pull/push-pull-target';
import { storeyWalls } from '@/lib/rooms/storey-rooms';
import { storeyContextAboveIds } from '@/lib/visibility/storey-context';
import { stairRise } from './commands/stair-place-geometry.js';
import { buildingPointId, placedStoreysStep, storeyId, wallId, type PlacedStorey } from './__fixtures__/placed-storeys.js';
import { topOfWalls } from './top-of-walls.js';
import { beamTopAttachment, resolveWallTop } from './wall-top.js';
import { buildStoreyWorkplane, isWorkplane } from './workplane.js';
import { modelStoreys } from './workspace-storeys.js';

const s = () => useViewerStore.getState();
const open = (storeys: readonly PlacedStorey[], options?: Parameters<typeof placedStoreysStep>[1]) =>
  seedModelingSession({ step: placedStoreysStep(storeys, options) });
const near = (actual: number | undefined | null, expected: number, what: string) =>
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 1e-6, `${what}: ${actual}, expected ${expected}`);
const order = () => modelStoreys(s(), MODEL_ID).map((storey) => storey.expressId);
const addWall = (index: number, Height: number): number => {
  const made = s().addWall(MODEL_ID, storeyId(index), { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height });
  assert.ok('expressId' in made, 'error' in made ? made.error : '');
  return made.expressId;
};

/** Placed 4 m apart, labelled 3 m apart. */
const SPACED: PlacedStorey[] = [{ z: 0, elevation: 0 }, { z: 4, elevation: 3 }, { z: 8, elevation: 6 }];
/** S0 is placed above S1, but states the lower Elevation. */
const CROSSED: PlacedStorey[] = [{ z: 3, elevation: 0 }, { z: 0, elevation: 403 }];

afterEach(() => {
  s().exitModelWorkspace();
  s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
});

describe('vertical storey spacing follows the placements (#15348)', () => {
  it('measures up to the storey above', async () => {
    await open(SPACED, { buildingZ: 400 });
    s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
    near(resolveWallTop(s(), MODEL_ID, storeyId(0), 0).Height, 4, 'a drawn wall');
    near(resolveWallTop(s(), MODEL_ID, storeyId(1), 0.5).Height, 3.5, 'a drawn wall that starts 0.5 m up');
    assert.equal(beamTopAttachment(s(), MODEL_ID, storeyId(0), 3), null, 'a beam 3 m up is not at the storey above');
    assert.ok(beamTopAttachment(s(), MODEL_ID, storeyId(0), 4), 'a beam 4 m up is');
    near(topOfWalls(s(), MODEL_ID, storeyId(0)), 4, 'the roof height over a storey without measurable walls');
    near(stairRise({ get: s, modelId: MODEL_ID, storeyId: storeyId(0), workplane: null }).rise, 4, 'a stair');
  });

  it('snaps and attaches an existing wall to the storey above', async () => {
    await open(SPACED);
    const wall = addWall(0, 2), target = readPushPullTarget(s(), MODEL_ID, wall);
    assert.ok(target);
    const levels = levelHeights(s(), target);
    assert.equal(levels.length, 2);
    near(levels[0], 4, 'push / pull, first level');
    near(levels[1], 8, 'push / pull, second level');
    const { setWallTop } = await import('@/components/viewer/model-inspector/WallTopRow');
    const { wallOffsets } = await import('@/components/viewer/model-inspector/wall-constraint-edits');
    assert.ok(setWallTop(MODEL_ID, wall, 'storeyAbove'));
    near(s().readWallEndpoints(MODEL_ID, wall)?.height, 4, 'the inspector');
    near(wallOffsets(MODEL_ID, wall)?.top, 0, 'its top offset from the level it reaches');
  });

  it('keeps the stated Elevation as the value to show', async () => {
    await open(SPACED, { buildingZ: 400 });
    assert.deepEqual(modelStoreys(s(), MODEL_ID).map((storey) => storey.elevation), [0, 3, 6]);
  });

  it('orders storeys by height when the Elevations say otherwise', async () => {
    await open(CROSSED);
    assert.deepEqual(order(), [storeyId(1), storeyId(0)]);
    assert.deepEqual(pickTopStorey(), { modelId: MODEL_ID, expressId: storeyId(0) }, 'Solo starts on the highest storey');
    assert.ok(s().enterModelWorkspace({ storeyId: storeyId(1) }));
    s().setStoreyContextMode('hide');
    assert.ok(storeyContextAboveIds(s())?.has(wallId(0)), 'the storey placed above is hidden');
  });

  it('lifts exploded storeys from where they are drawn', async () => {
    await open(SPACED.slice(0, 2));
    const model = s().models.get(MODEL_ID)!, mesh: MeshData = wallMesh(wallId(1), [0, 0], [4, 0], 4, 7);
    const models = new Map([[MODEL_ID, { ...model, geometryResult: { ...model.geometryResult!, meshes: [mesh] } }]]);
    const lift = (view?: Parameters<typeof levelTargetOf>[3]) => levelTargetOf(MODEL_ID, models, 5, view, undefined)?.entry?.offsets.get(wallId(1));
    near(lift(), 1, 'an unedited model: 5 m gap, drawn at 4 m');
    const view = s().mutationViews.get(MODEL_ID)!;
    view.setPositionalAttribute(storeyId(1) + 3, 0, [0, 0, 4.5]);
    near(lift(view), 0.5, 'after its placement was edited');
  });

  it('finds the walls of a storey for rooms at the height they are drawn', async () => {
    await open([{ z: 0, elevation: 0 }, { z: 3, elevation: 3 }], { buildingZ: 400 });
    const plane = buildStoreyWorkplane(s(), MODEL_ID, storeyId(1), 0);
    assert.ok(isWorkplane(plane));
    const drawn = [wallMesh(wallId(0), [0, 0], [4, 0], 400, 403), wallMesh(wallId(1), [0, 2], [4, 2], 403, 406)];
    const walls = storeyWalls(s(), MODEL_ID, storeyId(1), plane, drawn);
    assert.equal(walls.length, 1, 'only the wall of this storey');
    near(walls[0].centreline[0][1], 2, 'the upper wall');
  });
});

describe('placeholder storeys keep their Elevation spacing (#15348)', () => {
  it('storeys that share one placement are spaced by Elevation', async () => {
    await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3 }, { z: 0, elevation: 7 }], { buildingZ: 400 });
    s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
    assert.deepEqual(order(), [storeyId(0), storeyId(1), storeyId(2)]);
    near(resolveWallTop(s(), MODEL_ID, storeyId(1), 0).Height, 4, 'S1 to S2');
  });

  it('a placeholder moved up with its Elevation, as a re-level writes it, moves by that much', async () => {
    const view = await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3 }]);
    s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
    view.setPositionalAttribute(storeyId(1) + 3, 0, [0, 0, 0.5]);
    view.setPositionalAttribute(storeyId(1), 9, 3.5);
    near(resolveWallTop(s(), MODEL_ID, storeyId(0), 0).Height, 3.5, 'not the 0.5 m its placement moved');
  });

  it('measures from a placeholder up to a storey with its own placement', async () => {
    await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3 }, { z: 6, elevation: 9 }], { buildingZ: 400 });
    s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
    near(resolveWallTop(s(), MODEL_ID, storeyId(0), 0).Height, 3, 'S0 to S1');
    near(resolveWallTop(s(), MODEL_ID, storeyId(1), 0).Height, 3, 'S1 to S2, which is placed at 6 m and states 9 m');
  });

  it('finds the walls of a placeholder storey after its building moved', async () => {
    const view = await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3 }], { buildingZ: 400 });
    view.setPositionalAttribute(buildingPointId(0), 0, [0, 0, 410]);
    const plane = buildStoreyWorkplane(s(), MODEL_ID, storeyId(1), 0);
    assert.ok(isWorkplane(plane));
    const drawn = [wallMesh(wallId(0), [0, 0], [4, 0], 410, 413), wallMesh(wallId(1), [0, 2], [4, 2], 413, 416)];
    const walls = storeyWalls(s(), MODEL_ID, storeyId(1), plane, drawn);
    assert.equal(walls.length, 1, 'only the wall of this storey');
    near(walls[0].centreline[0][1], 2, 'the upper wall');
  });

  it('storeys without a placement are spaced by Elevation', async () => {
    await open([{ z: null, elevation: 0 }, { z: null, elevation: 3.2 }], { buildingZ: 400 });
    s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
    near(resolveWallTop(s(), MODEL_ID, storeyId(0), 0).Height, 3.2, 'S0 to S1');
  });
});
