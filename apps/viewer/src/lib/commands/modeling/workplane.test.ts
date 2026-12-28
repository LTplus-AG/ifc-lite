/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Storey workplane composition (charter #6232, WP2): the reposition
 * placement and a same-CRS alignment sit on top of the storey/RTC/shift frame,
 * the map inverts exactly, a ray lands on the plane, and a reprojected model
 * is refused. The floor height comes from the storey's placement chain (#15348).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore, type FederatedModel } from '@/store';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { buildingPointId, placedStoreysStep, storeyId, type PlacedStorey } from './__fixtures__/placed-storeys.js';
import type { Vec3 } from './types.js';
import { buildStoreyWorkplane, composeStoreyWorkplane, isWorkplane } from './workplane.js';
import type { StoreyWorkplaneFrame } from './workplane.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { degreesToRadians, ZERO_ROTATION } from '@/lib/model-placement/rotation';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import type { MeshData } from '@ifc-lite/geometry';

const close = (a: readonly number[], b: readonly number[], what: string) =>
  assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-9), `${what}: ${a} vs ${b}`);

const FRAME: StoreyWorkplaneFrame = {
  modelId: 'm',
  spec: { kind: 'storey', storeyId: 1, offset: 0.5 },
  // Storey turned 90° with its origin at world (10, 20).
  plan: { origin: [10, 20], axisX: [0, 1] },
  elevation: 3,
  coordinateInfo: { originShift: { x: 1, y: 2, z: 3 }, wasmRtcOffset: { x: 100, y: 200, z: 30 } },
  alignment: null,
  placement: { translation: [0, 0, 0], rotation: { angle: 0, pivot: [0, 0, 0] } },
};

describe('storey workplane (#6232 WP2)', () => {
  it('maps storey-local through plan frame, RTC, Y-up swap and origin shift', () => {
    const plane = composeStoreyWorkplane(FRAME);
    // local (1, 0) → world plan (10, 21); − rtc → (−90, −179); Y-up → x −90, z 179; − shift → (−91, 3.5 − 2, 176)
    close(plane.localToRender([1, 0, 0]), [-91, 1.5, 176], 'forward');
    close(plane.renderToLocal([-91, 1.5, 176]), [1, 0, 0], 'inverse');
  });

  it('applies the model placement on top, and still inverts', () => {
    const moved = composeStoreyWorkplane({
      ...FRAME,
      placement: { translation: [5, -2, 1], rotation: { angle: Math.PI / 3, pivot: [4, 4, 0] } },
      alignment: { m00: 0, m01: 0, m02: -1, tx: 7, m10: 0, m11: 1, m12: 0, ty: 0, m20: 1, m21: 0, m22: 0, tz: -3 },
    });
    for (const p of [[0, 0, 0], [3.5, -2, 0], [-1, 7, 1.2]] as Vec3[]) {
      close(moved.renderToLocal(moved.localToRender(p)), p, `round trip ${p}`);
    }
    // The placement changed the answer.
    assert.notDeepEqual(moved.localToRender([1, 0, 0]), composeStoreyWorkplane(FRAME).localToRender([1, 0, 0]));
  });

  it('intersects a ray with the plane and reports the local point', () => {
    const plane = composeStoreyWorkplane(FRAME);
    const target = plane.localToRender([2, -3, 0]);
    const hit = plane.intersectRay({ origin: [target[0] + 4, target[1] + 10, target[2] - 1], direction: [-4, -10, 1] });
    assert.ok(hit);
    close(hit.local, [2, -3], 'local');
    close(hit.render, target, 'render');
    assert.equal(plane.intersectRay({ origin: [0, 100, 0], direction: [1, 0, 0] }), null, 'parallel ray misses');
    assert.equal(plane.intersectRay({ origin: [0, 100, 0], direction: [0, 1, 0] }), null, 'ray pointing away misses');
  });

  it('refuses a reprojected model and a missing one', async () => {
    await seedModelingSession();
    const s = useViewerStore.getState();
    assert.ok(isWorkplane(buildStoreyWorkplane(s, MODEL_ID, STOREY, 0)), 'the plain model has a workplane');
    const model = s.models.get(MODEL_ID)!;
    useViewerStore.setState({ models: new Map([[MODEL_ID, { ...model, federationAlignmentStatus: 'reprojected' }]]) });
    const refused = buildStoreyWorkplane(useViewerStore.getState(), MODEL_ID, STOREY, 0);
    assert.ok('refused' in refused && /reprojected/.test(refused.refused.reason));
    assert.ok('refused' in buildStoreyWorkplane(useViewerStore.getState(), 'nope', STOREY, 0));
  });

  it('keeps a same-CRS aligned workplane valid when the model is turned (#14913)', async () => {
    await seedModelingSession();
    const s0 = useViewerStore.getState();
    const base = s0.models.get(MODEL_ID)!;
    const baseGeometry = base.geometryResult;
    assert.ok(baseGeometry, 'session model has geometryResult');
    const rawPos = new Float32Array([2, 0, -1, 8, 0, -1, 8, 3, -1]);
    const shiftedPos = new Float32Array([7, 0, -1, 13, 0, -1, 13, 3, -1]); // +5 m easting alignment into anchor frame
    const mesh: MeshData = {
      expressId: 101,
      ifcType: 'IfcWall',
      modelIndex: 0,
      positions: shiftedPos.slice(),
      normals: new Float32Array(rawPos.length),
      indices: new Uint32Array([0, 1, 2]),
      color: [1, 1, 1, 1],
    };
    const anchorMesh: MeshData = { ...mesh, expressId: 99, positions: rawPos.slice() };
    const bounds = { min: { x: 2, y: 0, z: -1 }, max: { x: 8, y: 3, z: -1 } };
    const coordInfo = {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { ...bounds.min }, max: { ...bounds.max } },
      shiftedBounds: { min: { ...bounds.min }, max: { ...bounds.max } },
      hasLargeCoordinates: false,
    };
    const anchor: FederatedModel = {
      ...base,
      id: 'anchor-ref',
      loadedAt: 1,
      federationAlignmentStatus: 'anchor',
      geometryResult: { ...baseGeometry, meshes: [anchorMesh], coordinateInfo: { ...coordInfo } },
    };
    const aligned: FederatedModel = {
      ...base,
      loadedAt: 2,
      federationAlignmentStatus: 'same-crs',
      preAlignment: {
        coordinateInfo: { ...coordInfo },
        positions: [rawPos.slice()],
        normals: [mesh.normals.slice()],
        origins: [undefined],
        geometryAabbs: [undefined],
        instancedGeometryAabbs: undefined,
      },
      geometryResult: { ...baseGeometry, meshes: [mesh], coordinateInfo: { ...coordInfo } },
    };
    const prevModels = s0.models;
    const prevPlacement = s0.modelPlacement;
    const prevGeoref = s0.georefMutations;
    const anchorCrs = {
      projectedCRS: { name: 'EPSG:2056', verticalDatum: 'LN02' },
      mapConversion: { eastings: 2_600_000, northings: 1_200_000, orthogonalHeight: 0, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      explicitMapConversion: ['eastings', 'northings', 'orthogonalHeight'] as const,
    };
    const alignedCrs = {
      projectedCRS: { name: 'EPSG:2056', verticalDatum: 'LN02' },
      mapConversion: { eastings: 2_600_005, northings: 1_200_000, orthogonalHeight: 0, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
      explicitMapConversion: ['eastings', 'northings', 'orthogonalHeight'] as const,
    };
    modelRotationBaker.clear();
    try {
      // Baseline at 0° must already resolve (proves the refusal at 23° comes from the baked turn).
      useViewerStore.setState({
        models: new Map([['anchor-ref', anchor], [MODEL_ID, aligned]]),
        modelPlacement: emptyPlacementState(),
        georefMutations: new Map([['anchor-ref', anchorCrs], [MODEL_ID, alignedCrs]]),
      });
      const wpZero = buildStoreyWorkplane(useViewerStore.getState(), MODEL_ID, STOREY, 0);
      assert.ok(isWorkplane(wpZero), `unturned same-CRS baseline must resolve: ${'refused' in wpZero ? wpZero.refused.reason : 'ok'}`);

      const rotation = { angle: degreesToRadians(23), pivot: [6, 1.5, 0] as [number, number, number] };
      useViewerStore.setState({
        modelPlacement: importPlacements(emptyPlacementState(), new Map([[MODEL_ID, { translation: [0, 0, 0], rotation, locked: false }]])),
      });
      modelRotationBaker.reconcile(new Map([[MODEL_ID, { geometry: aligned.geometryResult, rotation }]]));

      const wp = buildStoreyWorkplane(useViewerStore.getState(), MODEL_ID, STOREY, 0);
      assert.ok(isWorkplane(wp), `turned same-CRS model workplane must not be refused: ${'refused' in wp ? wp.refused.reason : 'ok'}`);
    } finally {
      modelRotationBaker.reconcile(new Map([[MODEL_ID, { geometry: aligned.geometryResult, rotation: ZERO_ROTATION }]]));
      modelRotationBaker.clear();
      useViewerStore.setState({ models: prevModels, modelPlacement: prevPlacement, georefMutations: prevGeoref });
    }
  });
});

describe('storey workplane height comes from the placement chain (#15348)', () => {
  /** Where the floor of storey `index` is drawn: the render point of its local origin. */
  const floorOf = (index: number): Vec3 => {
    const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL_ID, storeyId(index), 0);
    assert.ok(isWorkplane(plane), 'refused' in plane ? plane.refused.reason : '');
    return plane.localToRender([0, 0, 0]);
  };
  const open = (storeys: readonly PlacedStorey[], options?: Parameters<typeof placedStoreysStep>[1]) =>
    seedModelingSession({ step: placedStoreysStep(storeys, options) });
  /** The offsets the loader took off the vertices. */
  const setOffsets = (originShiftY: number, rtcZ: number) => {
    const s = useViewerStore.getState(), model = s.models.get(MODEL_ID)!, geometry = model.geometryResult!;
    const coordinateInfo = { ...geometry.coordinateInfo, originShift: { x: 0, y: originShiftY, z: 0 }, wasmRtcOffset: { x: 0, y: 0, z: rtcZ } };
    useViewerStore.setState({ models: new Map([[MODEL_ID, { ...model, geometryResult: { ...geometry, coordinateInfo } }]]) });
  };

  for (const unit of ['metre', 'millimetre'] as const) {
    it(`draws on a storey 3 m up a building placed at 400 m, in a ${unit} file`, async () => {
      await open([{ z: 3, elevation: 3 }], { buildingZ: 400, unit });
      close(floorOf(0), [0, 403, 0], 'floor');
    });
  }

  it('ignores an Elevation written above sea level when the placement is relative', async () => {
    await open([{ z: 3, elevation: 403 }]);
    close(floorOf(0), [0, 3, 0], 'floor');
  });

  it('takes the RTC height and the origin shift off the placement height', async () => {
    // The shape of rvt01: Elevation 4.7, the storey placed 4.2 m above the RTC anchor.
    await open([{ z: 4.7, elevation: 4.7 }], { buildingZ: 14.23 });
    setOffsets(0, 14.73);
    close(floorOf(0), [0, 4.2, 0], 'RTC only');
    setOffsets(1.5, 14.73);
    close(floorOf(0), [0, 2.7, 0], 'RTC and origin shift');
  });

  it('follows a placement edited in this session', async () => {
    const view = await open([{ z: 3, elevation: 3 }], { buildingZ: 400 });
    view.setPositionalAttribute(storeyId(0) + 3, 0, [0, 0, 4]);
    close(floorOf(0), [0, 404, 0], 'positional edit of the point');
    const point = view.createEntity('IfcCartesianPoint', [[0, 0, 5]]);
    view.setAttribute(storeyId(0) + 2, 'Location', `#${point.expressId}`);
    close(floorOf(0), [0, 405, 0], 'named edit to a new point');
  });

  it('falls back to Elevation for a storey without a placement', async () => {
    await open([{ z: null, elevation: 3 }], { buildingZ: 400 });
    setOffsets(1, 400);
    close(floorOf(0), [0, 2, 0], 'Elevation net of the origin shift only, as before');
  });

  it('draws a storey without a placement over the storey that has one', async () => {
    const mixed: PlacedStorey[] = [{ z: 0, elevation: 0 }, { z: null, elevation: 3 }];
    await open(mixed, { buildingZ: 400 });
    close([floorOf(0)[1], floorOf(1)[1]], [400, 403], 'no RTC');
    setOffsets(0, 400);
    close([floorOf(0)[1], floorOf(1)[1]], [0, 3], 'RTC at the building');
    setOffsets(1.5, 390);
    close([floorOf(0)[1], floorOf(1)[1]], [8.5, 11.5], 'RTC below the building, and an origin shift');
  });

  it('reads what the Elevation counts from off the placed storeys of the same building', async () => {
    await open([{ z: 0, elevation: 403 }, { z: null, elevation: 406 }]);
    close([floorOf(0)[1], floorOf(1)[1]], [0, 3], 'Elevations above sea level');
    await open([{ z: 0, elevation: 100, building: 1 }, { z: 0, elevation: 0 }, { z: null, elevation: 3 }], { buildingZ: 400 });
    close([floorOf(0)[1], floorOf(1)[1], floorOf(2)[1]], [400, 400, 403], 'the second building states heights 100 m up');
  });

  it('stands storeys without a placement on their building when none of them is placed', async () => {
    await open([{ z: 0, elevation: 0 }, { z: null, elevation: 3, building: 1 }, { z: null, elevation: 6, building: 1 }], { buildingZ: 400 });
    close([floorOf(0)[1], floorOf(1)[1], floorOf(2)[1]], [400, 403, 406], 'over the second building');
  });

  it('reads the Elevations of a building without a placed storey as the ones that stand near it', async () => {
    for (const [what, lower] of [['counted from the building', 3], ['above sea level', 403], ['above sea level, from a basement', 398]] as const) {
      await open([{ z: null, elevation: lower }, { z: null, elevation: lower + 3 }], { buildingZ: 400 });
      const floor = lower < 100 ? 400 + lower : lower;
      close([floorOf(0)[1], floorOf(1)[1]], [floor, floor + 3], `${what}, no RTC`);
      setOffsets(0, 400);
      close([floorOf(0)[1], floorOf(1)[1]], [floor - 400, floor - 397], `${what}, RTC at the building`);
    }
  });

  it('takes nothing from an unrelated building for a storey whose building is not placed either', async () => {
    /** The file with the placement of building `id` left out. */
    const openUnplaced = (id: number, storeys: readonly PlacedStorey[]) => seedModelingSession({
      step: placedStoreysStep(storeys, { buildingZ: 400 }).replace(new RegExp(`(#${id}=IFCBUILDING\\([^#]*)#${id + 1}`), '$1$$'),
    });
    await openUnplaced(12, [{ z: null, elevation: 3 }]);
    close([floorOf(0)[1]], [3], 'alone');
    await openUnplaced(510, [{ z: 0, elevation: 0 }, { z: null, elevation: 3, building: 1 }]);
    close([floorOf(0)[1], floorOf(1)[1]], [400, 3], 'beside a building placed at 400 m');
  });

  it('moves a storey without a placement by the step its Elevation is edited by', async () => {
    // In the file S1 is as close to S0, 400 m below its Elevation, as to S2, 401 m below.
    const view = await open([{ z: 0, elevation: 0 }, { z: null, elevation: 3.5 }, { z: 8, elevation: 7 }], { buildingZ: 400 });
    close([floorOf(1)[1]], [403.5], 'as parsed');
    for (const elevation of [3.51, 6, 3.49]) {
      view.setPositionalAttribute(storeyId(1), 9, elevation);
      close([floorOf(1)[1]], [400 + elevation], `edited to ${elevation}`);
    }
    view.setPositionalAttribute(buildingPointId(0), 0, [0, 0, 410]);
    close([floorOf(0)[1], floorOf(1)[1], floorOf(2)[1]], [410, 413.49, 418], 'and the building raised by 10 m, counted once');
  });

  it('moves a storey without a placement with its building, and not when another storey is relabelled', async () => {
    const view = await open([{ z: 0, elevation: 0 }, { z: null, elevation: 3 }], { buildingZ: 400 });
    view.setPositionalAttribute(buildingPointId(0), 0, [0, 0, 410]);
    close([floorOf(0)[1], floorOf(1)[1]], [410, 413], 'the building raised by 10 m');
    view.setPositionalAttribute(storeyId(0), 9, 1);
    close([floorOf(0)[1], floorOf(1)[1]], [410, 413], 'the Elevation of S0 edited');
    view.setPositionalAttribute(storeyId(1), 9, 3.5);
    close([floorOf(0)[1], floorOf(1)[1]], [410, 413.5], 'its own Elevation edited');
  });

  it('spreads placeholder storeys that share one placement by their Elevation', async () => {
    await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3 }]);
    close([floorOf(0)[1], floorOf(1)[1]], [0, 3], 'at the origin');
    await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3 }], { buildingZ: 400 });
    close([floorOf(0)[1], floorOf(1)[1]], [400, 403], 'over the building they share');
    await open([{ z: 0, elevation: 400 }, { z: 0, elevation: 403 }], { buildingZ: 400 });
    close([floorOf(0)[1], floorOf(1)[1]], [400, 403], 'Elevations that already include the building height');
  });

  it('keeps a storey with its own placement where it is drawn, next to placeholders', async () => {
    // S2 states 9 but is placed at 6: the same difference as the placeholder S1.
    await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3 }, { z: 6, elevation: 9 }], { buildingZ: 400 });
    close([floorOf(0)[1], floorOf(1)[1], floorOf(2)[1]], [400, 403, 406], 'S2 is not lifted to 409');
  });

  it('moves placeholder storeys with the building they stand on', async () => {
    const view = await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3 }], { buildingZ: 400 });
    view.setPositionalAttribute(buildingPointId(0), 0, [0, 0, 410]);
    close([floorOf(0)[1], floorOf(1)[1]], [410, 413], 'the building raised by 10 m');
    view.setPositionalAttribute(storeyId(1) + 3, 0, [0, 0, 0.5]);
    close([floorOf(0)[1], floorOf(1)[1]], [410, 413.5], 'and the placement of S1 by 0.5 m');
    view.setPositionalAttribute(storeyId(1), 9, 3.5);
    close([floorOf(0)[1], floorOf(1)[1]], [410, 413.5], 'its Elevation, written by the same re-level, adds nothing');
  });

  it('does not stack the ground floors of separate buildings at one height', async () => {
    await open([{ z: 0, elevation: 0 }, { z: 0, elevation: 3, building: 1 }], { buildingZ: 400 });
    close([floorOf(0)[1], floorOf(1)[1]], [400, 400], 'the second building states 3');
  });

  it('does not take the datum of placeholders from another building', async () => {
    await open([{ z: 4, elevation: 104, building: 1 }, { z: 0, elevation: 3 }, { z: 0, elevation: 6 }], { buildingZ: 400 });
    close([floorOf(0)[1], floorOf(1)[1], floorOf(2)[1]], [404, 403, 406], 'the second building states heights 100 m up');
  });
});
