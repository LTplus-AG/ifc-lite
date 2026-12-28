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
import { useViewerStore, type FederatedModel } from '@/store';
import { pickTopStorey } from '@/store/levelDisplay';
import { MODEL_ID, seedModelingSession } from '@/test/modeling-session-fixture';
import { wallMesh } from '@/test/room-walls-fixture';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { levelTargetOf } from '@/lib/level-targets';
import { ZERO_ROTATION } from '@/lib/model-placement/rotation';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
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
  useViewerStore.setState({ modelPlacement: emptyPlacementState() });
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

/** The model on screen, drawn with the RTC height `rtcZ` taken off. */
const drawnAt = (rtcZ: number): FederatedModel => {
  const model = s().models.get(MODEL_ID)!, geometry = model.geometryResult!;
  return { ...model, geometryResult: { ...geometry, coordinateInfo: { ...geometry.coordinateInfo, wasmRtcOffset: { x: 0, y: 0, z: rtcZ } } } };
};

describe('a storey without a placement is measured in the frame of the placed ones (#15348)', () => {
  /** The building and the RTC anchor at 400 m; only S0 is placed. */
  const openMixed = async (storeys: readonly PlacedStorey[] = [{ z: 0, elevation: 0 }, { z: null, elevation: 3 }]) => {
    const view = await open(storeys, { buildingZ: 400 });
    useViewerStore.setState({ models: new Map([[MODEL_ID, drawnAt(400)]]) });
    s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
    return view;
  };

  it('keeps the order and the 3 m between the two', async () => {
    await openMixed();
    assert.deepEqual(order(), [storeyId(0), storeyId(1)]);
    near(resolveWallTop(s(), MODEL_ID, storeyId(0), 0).Height, 3, 'a wall from S0 to S1');
    assert.equal(resolveWallTop(s(), MODEL_ID, storeyId(1), 0).above, null, 'nothing is above S1');
    near(topOfWalls(s(), MODEL_ID, storeyId(0)), 3, 'a roof');
    near(stairRise({ get: s, modelId: MODEL_ID, storeyId: storeyId(0), workplane: null }).rise, 3, 'a stair');
    const floors = [0, 1].map((index) => {
      const plane = buildStoreyWorkplane(s(), MODEL_ID, storeyId(index), 0);
      assert.ok(isWorkplane(plane));
      return plane.localToRender([0, 0, 0])[1];
    });
    near(floors[1] - floors[0], 3, 'the workplanes');
  });

  it('is the storey Solo starts on, and is hidden above S0', async () => {
    await openMixed();
    assert.deepEqual(pickTopStorey(), { modelId: MODEL_ID, expressId: storeyId(1) });
    assert.ok(s().enterModelWorkspace({ storeyId: storeyId(0) }));
    s().setStoreyContextMode('hide');
    assert.ok(storeyContextAboveIds(s())?.has(wallId(1)));
  });

  it('is lifted over S0 in Exploded, with and without edits', async () => {
    const view = await openMixed(), model = s().models.get(MODEL_ID)!;
    const meshes = [wallMesh(wallId(0), [0, 0], [4, 0], 0, 3), wallMesh(wallId(1), [0, 0], [4, 0], 3, 6)];
    const models = new Map([[MODEL_ID, { ...model, geometryResult: { ...model.geometryResult!, meshes } }]]);
    for (const [what, edits] of [['unedited', undefined], ['edited', view]] as const) {
      if (edits) edits.setPositionalAttribute(storeyId(1), 9, 3.5);
      const target = levelTargetOf(MODEL_ID, models, 5, edits, undefined);
      assert.ok(target, what);
      assert.equal(target.storeys.get(storeyId(0)), undefined, `${what}: S0 stays`);
      near(target.storeys.get(storeyId(1)), edits ? 1.5 : 2, `${what}: S1 to 5 m above S0`);
      near(target.entry?.offsets.get(wallId(1)), edits ? 1.5 : 2, `${what}: the wall on S1`);
    }
  });

  it('fits between two placed storeys whose Elevations count from different heights', async () => {
    await openMixed([{ z: 0, elevation: 0 }, { z: null, elevation: 3 }, { z: 8, elevation: 7 }]);
    assert.deepEqual(order(), [storeyId(0), storeyId(1), storeyId(2)]);
    near(resolveWallTop(s(), MODEL_ID, storeyId(0), 0).Height, 3, 'S0 to S1');
    near(resolveWallTop(s(), MODEL_ID, storeyId(1), 0).Height, 5, 'S1 to S2');
  });

  it('stays below a storey added this session when no storey of the file is placed', async () => {
    const view = await openMixed([{ z: null, elevation: 0 }, { z: null, elevation: 3 }]);
    // As the storey tool writes one: hung from the building, lifted by its Elevation.
    const point = view.createEntity('IfcCartesianPoint', [[0, 0, 6]]);
    const axis = view.createEntity('IfcAxis2Placement3D', [`#${point.expressId}`, null, null]);
    const placement = view.createEntity('IfcLocalPlacement', ['#13', `#${axis.expressId}`]);
    const added = view.createEntity('IfcBuildingStorey', ['0000000000000000000900', null, 'Roof', null, null, `#${placement.expressId}`, null, null, '.ELEMENT.', 6]);
    assert.deepEqual(order(), [storeyId(0), storeyId(1), added.expressId]);
    near(resolveWallTop(s(), MODEL_ID, storeyId(1), 0).Height, 3, 'S1 to the added storey');
  });
});

describe('Solo starts on the storey drawn highest across models (#15348)', () => {
  /** `a` is placed at `aZ` and drawn net of `aRtc`; `b` is drawn at 10 m. */
  const openTwo = async (aZ: number, aRtc: number, aligned: Partial<FederatedModel> = {}) => {
    await open([{ z: 0, elevation: 0 }], { buildingZ: aZ });
    const a = drawnAt(aRtc);
    await open([{ z: 0, elevation: 0 }], { buildingZ: 10 });
    const models = new Map<string, FederatedModel>([['a', { ...a, id: 'a', ...aligned }], ['b', { ...drawnAt(0), id: 'b' }]]);
    useViewerStore.setState({ models, mutationViews: new Map(), modelPlacement: emptyPlacementState() });
  };

  it('compares drawn heights, not world heights', async () => {
    await openTwo(400, 400);
    assert.equal(pickTopStorey()?.modelId, 'b', 'a is at 400 m and drawn at 0, b is drawn at 10');
    await openTwo(420, 400);
    assert.equal(pickTopStorey()?.modelId, 'a', 'a is drawn at 20');
  });

  it('does not count the building height twice for storeys that state heights above sea level', async () => {
    await open([{ z: null, elevation: 403 }, { z: null, elevation: 406 }], { buildingZ: 400 });
    const a = { ...drawnAt(0), id: 'a' };
    await open([{ z: 0, elevation: 0 }], { buildingZ: 500 });
    useViewerStore.setState({ models: new Map([['a', a], ['b', { ...drawnAt(0), id: 'b' }]]), mutationViews: new Map() });
    assert.equal(pickTopStorey()?.modelId, 'b', 'a ends at 406 m, b stands at 500');
  });

  it('counts a vertical move of a whole model', async () => {
    await openTwo(12, 0);
    assert.equal(pickTopStorey()?.modelId, 'a', 'before');
    const placement = { translation: [0, 0, -5] as [number, number, number], rotation: ZERO_ROTATION, locked: false };
    useViewerStore.setState({ modelPlacement: importPlacements(emptyPlacementState(), new Map([['a', placement]])) });
    assert.equal(pickTopStorey()?.modelId, 'b', 'a is moved down to 7');
  });

  it('counts the height a same-CRS alignment moved a model by', async () => {
    const reference = (orthogonalHeight: number) => spatialReferenceFromIfc({
      projectedCRS: { id: 2, name: 'EPSG:2056', verticalDatum: 'LN02' },
      mapConversion: { id: 3, sourceCRS: 1, targetCRS: 2, eastings: 2_600_000, northings: 1_200_000, orthogonalHeight, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      lengthUnitScale: 1,
    });
    await openTwo(20, 0);
    assert.equal(pickTopStorey()?.modelId, 'a', 'not aligned');
    const { coordinateInfo } = s().models.get('a')!.geometryResult!;
    await openTwo(20, 0, {
      federationAlignmentStatus: 'same-crs',
      alignmentSource: reference(-30),
      alignmentReference: { spatialReference: reference(0), coordinateInfo },
      preAlignment: { coordinateInfo, positions: [], normals: [], origins: [], geometryAabbs: [], instancedGeometryAabbs: undefined },
    });
    assert.equal(pickTopStorey()?.modelId, 'b', 'a is drawn at -10');
  });
});

describe('the storey above is higher, not level with this one (#15348)', () => {
  /** Two buildings with their ground floors at 400 m; the first has a storey 3 m up. */
  const LEVEL: PlacedStorey[] = [{ z: 0, elevation: 0 }, { z: 0, elevation: 0, building: 1 }, { z: 3, elevation: 3 }];

  it('passes over the ground floor of another building', async () => {
    await open(LEVEL, { buildingZ: 400 });
    s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
    for (const index of [0, 1]) {
      near(topOfWalls(s(), MODEL_ID, storeyId(index)), 3, `a roof on S${index}`);
      near(resolveWallTop(s(), MODEL_ID, storeyId(index), 0).Height, 3, `a wall on S${index}`);
      assert.ok(beamTopAttachment(s(), MODEL_ID, storeyId(index), 3), `a beam on S${index}`);
    }
    const wall = addWall(0, 2);
    const { setWallTop } = await import('@/components/viewer/model-inspector/WallTopRow');
    const { wallOffsets } = await import('@/components/viewer/model-inspector/wall-constraint-edits');
    assert.ok(setWallTop(MODEL_ID, wall, 'storeyAbove'));
    near(s().readWallEndpoints(MODEL_ID, wall)?.height, 3, 'the inspector');
    near(wallOffsets(MODEL_ID, wall)?.top, 0, 'its top offset');
  });

  it('takes floors up to 5 cm apart as level, at any height', async () => {
    for (const buildingZ of [0, 400]) {
      for (const gap of [0.049, 0.05, 0.051]) {
        const what = `${gap} m apart at ${buildingZ} m`;
        await open([{ z: 0, elevation: 0 }, { z: gap, elevation: gap }, { z: 3, elevation: 3 }], { buildingZ });
        s().setAuthoringDefaults({ wallTop: 'storeyAbove' });
        assert.equal(beamTopAttachment(s(), MODEL_ID, storeyId(0), 3) !== null, gap <= 0.05, `a beam 3 m up, ${what}`);
        assert.equal(beamTopAttachment(s(), MODEL_ID, storeyId(0), gap) !== null, gap > 0.05, `a beam at the next floor, ${what}`);
        if (gap <= 0.05) near(topOfWalls(s(), MODEL_ID, storeyId(0)), 3, `a roof, ${what}`);
      }
    }
  });

  it('gives a roof the default wall height when only level floors are left', async () => {
    await open(LEVEL.slice(0, 2), { buildingZ: 400 });
    assert.ok(topOfWalls(s(), MODEL_ID, storeyId(0)) > 1);
    assert.equal(resolveWallTop(s(), MODEL_ID, storeyId(0), 0).above, null);
  });
});
