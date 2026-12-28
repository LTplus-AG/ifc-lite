/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The placement point of an element is where its mesh stands, in every frame a model can be drawn in (#14949). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { useViewerStore, type FederatedModel } from '@/store';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { placementPoints } from './placement-point.js';

const state = () => useViewerStore.getState();
const pointOf = (id = WALL) => placementPoints(state(), WALL_MODEL)(id);
const near = (actual: readonly number[] | null, expected: readonly number[]) =>
  assert.ok(actual?.length === 3 && actual.every((v, i) => Math.abs(v - expected[i]) < 1e-9), `${actual} is not ${expected}`);
function change(patch: (model: FederatedModel) => Partial<FederatedModel>): void {
  const model = state().models.get(WALL_MODEL)!;
  useViewerStore.setState({ models: new Map([[WALL_MODEL, { ...model, ...patch(model) }]]) });
}
afterEach(() => modelRotationBaker.clear());

for (const { name, unit, scale } of WALL_UNITS) it(`has the edits, in metres, Y-up, from a ${name} file`, async () => {
  await seedRectangleWall(unit, scale);
  near(pointOf(), [2, 0, -1]);
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0.5]).ok);
  near(pointOf(), [3, 0.5, -1]);
});

it('follows the origin, the alignment and the heading the model is drawn with', async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1);
  change(({ geometryResult }) => ({ geometryResult: { ...geometryResult!, coordinateInfo: { ...geometryResult!.coordinateInfo,
    wasmRtcOffset: { x: 100, y: 200, z: 5 }, originShift: { x: 1, y: 2, z: 3 } } } }));
  near(pointOf(), [2 - 100 - 1, 0 - 5 - 2, -1 + 200 - 3]);
  change(() => ({ instanceAlignment: { frame: { map: (x: number, y: number, z: number) => [z + 7, y, -x] } } as never }));
  near(pointOf(), [196 + 7, -7, 99]);

  const geometry = state().models.get(WALL_MODEL)!.geometryResult!;
  modelRotationBaker.reconcile(new Map([[WALL_MODEL, { geometry, rotation: { angle: Math.PI / 2, pivot: [200, 0, 0] } as never }]]));
  near(pointOf(), [200 + 99, -7, -3]); // about x = 200, z = 0
});

it('is null where the file gives no simple placement', async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, (step) => step.replace('#51=IFCLOCALPLACEMENT(#41,#52);', '#51=IFCLOCALPLACEMENT(#99,#52);'));
  assert.equal(pointOf(), null);
  assert.equal(pointOf(20), null);
  assert.equal(placementPoints(state(), 'nothing')(WALL), null);
});
