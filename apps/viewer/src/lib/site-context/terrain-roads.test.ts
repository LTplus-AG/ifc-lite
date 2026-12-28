/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which borders of the plan's road areas are drawn: the outline of the road, not the borders inside it. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import proj4 from 'proj4';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import type { PlanPoint, StreetscapeFeature } from './streetscape-plan';
import { layRoadsOnTerrain } from './terrain-roads';

type Metres = [east: number, north: number];
type Ring = Metres[];

const EAST = 388_000, NORTH = 3_950_000;
const BOX = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const COORDINATES: CoordinateInfo = { shiftedBounds: BOX, originalBounds: BOX, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
const spatialReference = spatialReferenceFromIfc({
  mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: EAST, northings: NORTH, orthogonalHeight: 0 },
  projectedCRS: { id: 3, name: 'EPSG:32654', mapUnitScale: 1 }, lengthUnitScale: 1, coordinateInfo: COORDINATES,
});
const utm = proj4('+proj=utm +zone=54 +datum=WGS84 +units=m +no_defs', 'EPSG:4326');
const plan = ([x, y]: Metres): PlanPoint => { const [lon, lat] = utm.forward([EAST + x, NORTH + y]); return [lon, lat]; };
const FLAT = { positions: Float32Array.of(-60, 0, -60, -60, 0, 60, 60, 0, -60, 60, 0, 60), indices: Uint32Array.of(0, 1, 2, 1, 3, 2) };

const area = (id: string, ...rings: Ring[]): StreetscapeFeature =>
  ({ id, onGround: true, geometry: { type: 'Polygon', coordinates: rings.map(ring => ring.map(plan)) } });

/** The lines drawn for `features`, as segments in metres. */
async function drawn(features: StreetscapeFeature[]): Promise<[Metres, Metres][]> {
  assert.ok(spatialReference, 'the project is georeferenced');
  const { localVertices: v, origin } = await layRoadsOnTerrain({
    bounds: [...plan([-50, -50]), ...plan([50, 50])],
    layers: [{ kind: 'road', features, status: 'received', reasons: [], attribution: [] }],
  }, [FLAT], { spatialReference, coordinateInfo: COORDINATES }, new AbortController().signal);
  return Array.from({ length: v.length / 6 }, (_, i) => [0, 3].map(end =>
    [origin[0] + v[i * 6 + end], -(origin[2] + v[i * 6 + end + 2])] as Metres) as [Metres, Metres]);
}

const NEAR = 0.02;
/** How many of the drawn lines pass through the middle of the line from `a` to `b`. */
function through(lines: [Metres, Metres][], a: Metres, b: Metres): number {
  const x = a[0] + (b[0] - a[0]) * 0.47, y = a[1] + (b[1] - a[1]) * 0.47;
  return lines.filter(([p, q]) => {
    const dx = q[0] - p[0], dy = q[1] - p[1], length = Math.hypot(dx, dy);
    if (length < 1e-9) return false;
    const along = ((x - p[0]) * dx + (y - p[1]) * dy) / length;
    return along >= 0 && along <= length && Math.abs((x - p[0]) * dy - (y - p[1]) * dx) / length < NEAR;
  }).length;
}
const sides = (ring: Ring) => ring.slice(1).map((to, i) => [ring[i], to] as const);
const square = (x: number, y: number, size = 10): Ring => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
const reversed = (ring: Ring): Ring => [...ring].reverse();

/** Road areas of the Dutch BGT (CC0) around a square kerb island: the lane, and a strip on each side. */
const LANE: Ring = [[0.475, 0.166], [-0.831, 4.025], [-7.035, -2.819], [-6.037, -5.108], [0.475, 0.166]];
const ISLAND: Ring = [[-3.074, -0.046], [-2.564, -0.643], [-3.029, -1.039], [-3.538, -0.442], [-3.074, -0.046]];
const SOUTH: Ring = [[0.87, -1], [0.475, 0.166], [-6.037, -5.108], [-5.542, -6.244], [0.87, -1]];
const WEST: Ring = [[-0.831, 4.025], [-1.277, 5.341], [-7.538, -1.666], [-7.035, -2.819], [-0.831, 4.025]];

describe('the outline of the roads on the terrain', () => {
  const real = [area('lane', LANE, ISLAND), area('south', SOUTH), area('west', WEST)];

  it('leaves out the borders between neighbouring areas, in real data', async () => {
    const lines = await drawn(real);
    assert.equal(through(lines, [0.475, 0.166], [-6.037, -5.108]), 0, 'between the lane and the southern strip');
    assert.equal(through(lines, [-0.831, 4.025], [-7.035, -2.819]), 0, 'between the lane and the western strip');
  });

  it('keeps the outer outline and the hole nobody fills, in real data', async () => {
    const lines = await drawn(real);
    for (const [a, b] of [...sides(ISLAND), [LANE[0], LANE[1]], [LANE[2], LANE[3]], [SOUTH[0], SOUTH[1]], [SOUTH[2], SOUTH[3]], [SOUTH[3], SOUTH[4]],
      [WEST[0], WEST[1]], [WEST[1], WEST[2]], [WEST[2], WEST[3]]] as const) {
      assert.equal(through(lines, a, b), 1, `${a} to ${b}`);
    }
  });

  for (const [turned, second] of [['the same way', square(10, 0)], ['the other way', reversed(square(10, 0))]] as const) {
    it(`leaves out a shared border where both areas are listed ${turned} round`, async () => {
      const lines = await drawn([area('a', square(0, 0)), area('b', second)]);
      assert.equal(through(lines, [10, 0], [10, 10]), 0, 'the shared border');
      assert.equal(through(lines, [0, 0], [0, 10]), 1, 'the outer one');
      assert.equal(through(lines, [20, 0], [20, 10]), 1, 'the outer one of the other area');
    });
  }

  it('draws an area listed twice like one', async () => {
    const lines = await drawn([area('a', square(0, 0)), area('again', reversed(square(0, 0)))]);
    for (const [a, b] of sides(square(0, 0))) assert.equal(through(lines, a, b), 1, `${a} to ${b}`);
  });

  it('leaves out the border of a hole that another area fills', async () => {
    for (const hole of [square(3, 3, 4), reversed(square(3, 3, 4))]) {
      const lines = await drawn([area('a', square(0, 0), hole), area('fill', square(3, 3, 4))]);
      for (const [a, b] of sides(hole)) assert.equal(through(lines, a, b), 0, `the hole, ${a} to ${b}`);
      for (const [a, b] of sides(square(0, 0))) assert.equal(through(lines, a, b), 1, `outside, ${a} to ${b}`);
    }
  });

  it('sees two borders a few millimetres apart as one, but not two 10 cm apart', async () => {
    // At several places, because corners are looked up in a grid and must be found across its lines.
    for (const shift of [0.004, -0.004]) for (const at of [0, 0.003, 0.006, 0.009, 0.012, 0.015, 0.018]) {
      const lines = await drawn([area('a', square(at, at)), area('b', square(at + 10 + shift, at + shift))]);
      assert.equal(through(lines, [at + 10, at], [at + 10, at + 10]), 0, `${shift} m apart, at ${at} m`);
    }
    const apart = await drawn([area('a', square(0, 0)), area('b', square(10.1, 0))]);
    assert.equal(through(apart, [10, 0], [10, 10]), 1);
    assert.equal(through(apart, [10.1, 0], [10.1, 10]), 1);
  });

  it('keeps the border to a road that is not on the ground', async () => {
    const lines = await drawn([area('a', square(0, 0)), { ...area('bridge', square(10, 0)), onGround: false }]);
    assert.equal(through(lines, [10, 0], [10, 10]), 1);
  });

  it('does not bring back a border its source has left out, nor drop a centre line on a shared one', async () => {
    const cut = { ...area('cut', square(0, 0)), outline: [[[0, 0], [10, 0]] as Metres[]].map(line => line.map(plan)) };
    assert.equal(through(await drawn([cut]), [10, 0], [10, 10]), 0);
    const centre: StreetscapeFeature = { id: 'line', onGround: true, geometry: { type: 'LineString', coordinates: [[10, 0] as Metres, [10, 10] as Metres].map(plan) } };
    assert.equal(through(await drawn([area('a', square(0, 0)), area('b', square(10, 0)), centre]), [10, 0], [10, 10]), 1);
  });

  it('draws what two unequal areas do not share', async () => {
    // A T-junction: the longer border has no corner where the shorter ones meet, so it stays.
    const lines = await drawn([area('long', square(0, 0, 20)), area('b', square(20, 0)), area('c', square(20, 10))]);
    assert.equal(through(lines, [20, 10], [30, 10]), 0, 'b and c share this one');
    assert.ok(through(lines, [20, 0], [20, 20]) > 0, 'a border split differently is still drawn');
  });
});
