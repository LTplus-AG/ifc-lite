/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Austrian terrain comes in EPSG:3035, whose grid is turned against every system Austrian projects use:
 * by 4.8 degrees in Vienna, which is 42 m at 500 m. The expected positions are PROJ's (cs2cs), not proj4js's.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { siteContextMeshes, siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import { alignGeometryToReference } from './federationAlign';

type Point = readonly [number, number];
const VIENNA: Point[] = [[4794226, 2808768], [4794726, 2809268], [4800000, 2811400]];
const BREGENZ: Point[] = [[4301934, 2709964], [4302434, 2709464]];
const HEIGHTS = [170.25, 165.5, 160];
const NO_BOUNDS = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
const FRAME = { shiftedBounds: NO_BOUNDS, originalBounds: NO_BOUNDS, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };

/** Terrain vertices at `points`, as the viewer holds them before it puts them under a project. */
function terrainAt(points: Point[], verticalCrs = 'EPSG:9274') {
  const doc = { crs: 'EPSG:3035', verticalCrs, origin: [...points[0], 150] as [number, number, number] };
  const positions = new Float32Array(points.flatMap(([e, n], i) => [e - points[0][0], n - points[0][1], HEIGHTS[i] - 150]));
  const meshes = siteContextMeshes(doc, { kind: 'terrain', features: [{
    id: 'terrain:test', name: 'Ground', ifcType: 'IfcGeographicElement', origin: doc.origin, attributes: {}, provenance: {},
    mesh: { positions, normals: new Float32Array(points.flatMap(() => [0, 0, 1])), indices: new Uint32Array([0, 1, points.length - 1]) },
  }], attribution: [], issues: [], complete: true });
  return { source: { spatialReference: siteContextSpatialReference(doc, 'terrain') },
    geometry: { meshes, totalTriangles: 1, totalVertices: points.length, coordinateInfo: structuredClone(FRAME) } };
}

/** A project turned by 30 degrees on its map, with its zero at 171 m. */
const project = (crs: string, [eastings, northings]: Point, verticalDatum?: string) => ({
  spatialReference: spatialReferenceFromIfc({
    coordinateInfo: FRAME, lengthUnitScale: 1, projectedCRS: { id: 3, name: crs, mapUnitScale: 1, ...(verticalDatum ? { verticalDatum } : {}) },
    mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings, orthogonalHeight: 171,
      xAxisAbscissa: Math.cos(Math.PI / 6), xAxisOrdinate: Math.sin(Math.PI / 6), scale: 1 },
  }),
});

for (const { crs, points, expected } of [
  { crs: 'EPSG:25833', points: VIENNA, expected: [[602012.6319, 5340385.8353], [602544.5676, 5340850.2582], [607947.4690, 5342615.4319]] },
  { crs: 'EPSG:3416', points: VIENNA, expected: [[625810.2883, 483168.6043], [626332.2386, 483644.2274], [631696.4287, 485523.7562]] },
  { crs: 'EPSG:25833', points: BREGENZ, expected: [[104457.2226, 5274449.4984], [104924.3724, 5273917.2966]] },
  { crs: 'EPSG:3416', points: BREGENZ, expected: [[130004.2575, 406564.6069], [130481.8662, 406043.5558]] },
] satisfies Array<{ crs: string; points: Point[]; expected: Point[] }>) {
  test(`Austrian terrain in ${points === VIENNA ? 'Vienna' : 'Bregenz'} lands under a turned project in ${crs}, to the millimetre`, async () => {
    const { source, geometry } = terrainAt(points);
    const at: Point = [expected[0][0] - 40, expected[0][1] + 25];
    assert.equal(await alignGeometryToReference(geometry, source, project(crs, at, 'EVRF2000 Austria')), 'reprojected');
    const { positions, origin = [0, 0, 0] } = geometry.meshes[0];
    expected.forEach(([east, north], i) => {
      const [x, up, south] = [0, 1, 2].map(axis => origin[axis] + positions[i * 3 + axis]);
      // From the project's own axes back onto its map.
      const [cos, sin] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
      const placed = [at[0] + cos * x + sin * south, at[1] + sin * x - cos * south];
      assert.ok(Math.hypot(placed[0] - east, placed[1] - north) < 0.002, `${placed} is not ${east},${north}`);
      assert.ok(Math.abs(up + 171 - HEIGHTS[i]) < 0.001, `height ${up + 171}`);
    });
  });
}

test('Austrian terrain converted to the heights of the project lands under it, and under no other', async () => {
  for (const [terrain, datum, status] of [
    ['EPSG:5778', 'EPSG:5778', 'reprojected'], ['EPSG:5778', 'GHA height', 'reprojected'], ['EPSG:8881', 'Wiener Null', 'reprojected'],
    ['EPSG:5778', 'Wiener Null', 'failed'], ['EPSG:5778', 'EVRF2000 Austria', 'failed'],
  ] as const) {
    const { source, geometry } = terrainAt(VIENNA, terrain);
    assert.equal(await alignGeometryToReference(geometry, source, project('EPSG:25833', [602000, 5340400], datum)), status, `${terrain} under ${datum}`);
  }
});

test('Austrian terrain is not put under a project with other heights or none', async () => {
  for (const datum of ['EPSG:5778', 'Wiener Null', 'EPSG:3855', undefined]) {
    const { source, geometry } = terrainAt(VIENNA);
    const before = structuredClone(geometry.meshes[0].positions);
    assert.equal(await alignGeometryToReference(geometry, source, project('EPSG:25833', [602000, 5340400], datum)), 'failed', `${datum}`);
    assert.deepEqual(geometry.meshes[0].positions, before);
  }
});
