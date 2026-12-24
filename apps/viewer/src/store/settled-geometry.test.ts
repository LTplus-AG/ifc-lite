/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { isReleasedMesh, meshGeometryCounts } from '@/lib/released-mesh-provenance';
import type { ViewerState } from './index.js';
import { captureSettledGeometry } from './settled-geometry.js';

const triangle = (expressId: number): MeshData => ({ expressId, ifcType: 'IfcWall', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });

it('#14908 shapes held while something moves: a released one keeps its counts, the others their place', () => {
  const released = triangle(1), resident = triangle(2);
  releaseCpuMeshBuffers([released]);
  const settled = captureSettledGeometry({ geometryResult: { meshes: [released, resident] } as unknown as GeometryResult, models: new Map() } as unknown as ViewerState);
  for (const mesh of [released, resident]) settled.preserveMeshBuffers(mesh, true);
  resident.positions[0] = 7;
  const [heldReleased, heldResident] = settled.geometryResult!.meshes;
  assert.ok(isReleasedMesh(heldReleased));
  assert.deepEqual(meshGeometryCounts(heldReleased), { triangles: 1, vertices: 3 });
  assert.equal(heldResident.positions[0], 0);
});
