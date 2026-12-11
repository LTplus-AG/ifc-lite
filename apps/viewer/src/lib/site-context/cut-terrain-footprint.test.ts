/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { anchorFootprintMask, cutAnchorFootprintFromTerrain } from './cut-terrain-footprint';

afterEach(() => {
  useViewerStore.setState({ models: new Map(), siteContextModels: new Map() });
});

test('cutAnchorFootprintFromTerrain subtracts the anchor footprint from terrain while preserving draped texture metadata', async () => {
  const anchor = {
    ...fixtureModel('anchor-ifc'),
    geometryResult: {
      meshes: [],
      totalVertices: 0,
      totalTriangles: 0,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 8, z: 4 } },
        shiftedBounds: { min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 8, z: 4 } },
        hasLargeCoordinates: false,
      },
    },
  };
  const terrainMesh = {
    expressId: 1,
    ifcType: 'IfcGeographicElement',
    origin: [0, 0, 0] as [number, number, number],
    positions: new Float32Array([
      -50, 3, -50, 50, 3, -50, 50, 3, 50, -50, 3, 50,
    ]),
    normals: new Float32Array([
      0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    ]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    color: [0.8, 0.78, 0.72, 1] as [number, number, number, number],
    textureRef: { textureId: -7, url: 'esri.png', repeatS: false, repeatT: false },
  };
  const terrain = {
    ...fixtureModel('terrain-dsm'),
    geometryResult: {
      meshes: [terrainMesh],
      totalVertices: 4,
      totalTriangles: 2,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: -50, y: 3, z: -50 }, max: { x: 50, y: 3, z: 50 } },
        shiftedBounds: { min: { x: -50, y: 3, z: -50 }, max: { x: 50, y: 3, z: 50 } },
        hasLargeCoordinates: false,
      },
    },
  };

  useViewerStore.setState({
    models: new Map([['anchor-ifc', anchor], ['terrain-dsm', terrain]]),
    siteContextModels: new Map([['terrain-dsm', {
      kind: 'terrain', attribution: [], issues: [], complete: true, origin: [0, 0, 0],
    }]]),
  });

  const mask = anchorFootprintMask('anchor-ifc', 2);
  assert.ok(mask && mask.length === 2);
  const cut = await cutAnchorFootprintFromTerrain('anchor-ifc', 2);
  assert.equal(cut, true);

  const updated = useViewerStore.getState().models.get('terrain-dsm')?.geometryResult?.meshes ?? [];
  assert.equal(updated.length, 1);
  assert.ok(updated[0]!.indices.length > 6, 'clipped terrain should subdivide around the cutout');
  assert.equal(updated[0]!.textureRef?.textureId, -7, 'draped texture reference preserved');
  assert.ok(updated[0]!.uvs && updated[0]!.uvs.length === (updated[0]!.positions.length / 3) * 2, 'interpolated UVs preserved');
});
