/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createBimContext } from '@ifc-lite/sdk';
import type { MeshData } from '@ifc-lite/geometry';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

it('#16113 bim.model.bounds places a repeated element of a far model where the file does', async (t) => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial, true));
  const model = fixtureModel('far', { entities: [10, 20, 30].map((expressId) => ({ expressId, type: 'IfcColumn' })) });
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  // Mesh positions are shifted towards the origin; the boxes of repeated elements are absolute. Both are Y-up.
  const flat = (expressId: number): MeshData => ({ expressId, positions: Float32Array.of(1, 2, -3, 2, 5, -4, 1, 5, -3),
    normals: new Float32Array(9), indices: Uint32Array.of(0, 1, 2), color: [1, 1, 1, 1] });
  model.geometryResult = { meshes: [flat(10), flat(30)], totalVertices: 6, totalTriangles: 2,
    coordinateInfo: { originShift: { x: 10, y: 20, z: 30 }, wasmRtcOffset: { x: 1_600_000, y: 1_200_000, z: 400 },
      hasLargeCoordinates: true, originalBounds: box, shiftedBounds: box },
    instancedGeometryAabbs: new Map([
      [20, { min: [1_600_011, 422, -1_199_974], max: [1_600_012, 425, -1_199_973] }],
      [30, { min: [1_600_013, 425, -1_199_974], max: [1_600_014, 427, -1_199_973] }],
    ]) };
  useViewerStore.setState(fixtureModels(model));
  const bim = createBimContext({ backend: new LocalBackend(useViewerStore) });
  const read = (expressId: number) => bim.model.bounds({ modelId: 'far', expressId });

  const wanted = { min: [1_600_011, 1_199_973, 422], max: [1_600_012, 1_199_974, 425] };
  assert.deepEqual(await read(10), wanted, 'drawn from its own mesh');
  assert.deepEqual(await read(20), wanted, 'the same place, drawn as a repeated shape');
  assert.deepEqual(await read(30), { min: wanted.min, max: [1_600_014, 1_199_974, 427] }, 'partly drawn as a repeated shape');
});
