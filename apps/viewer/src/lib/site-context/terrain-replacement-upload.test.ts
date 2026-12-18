/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Renderer } from '@ifc-lite/renderer';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { uploadTerrainReplacement } from './terrain-replacement-upload';

function geometry(height: number): GeometryResult {
  const mesh: MeshData = { expressId: 7, color: [1, 1, 1, 1], positions: new Float32Array([0,height,0,2,height,0,0,height,2]),
    normals: new Float32Array([0,1,0,0,1,0,0,1,0]), indices: new Uint32Array([0,1,2]) };
  const bounds = { min: { x: 0, y: height, z: 0 }, max: { x: 2, y: height, z: 2 } };
  return { meshes: [mesh], totalVertices: 3, totalTriangles: 1,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false } };
}
test('#13091 failed restore rolls back the real Scene without losing the previous surface', () => {
  const native = appearanceInstanceScene([]), previous = geometry(1), baseline = geometry(0);
  native.scene.appendToBatches(previous.meshes, native.device, native.pipeline, false);
  const renderer = new Renderer(document.createElement('canvas'));
  mock.method(renderer, 'getScene', () => native.scene);
  let calls = 0;
  mock.method(renderer, 'addMeshes', (meshes: MeshData[]) => {
    if (++calls === 1) return { ok: false as const, reason: 'device-lost' as const };
    native.scene.appendToBatches(meshes, native.device, native.pipeline, false);
    return { ok: true as const, value: undefined };
  });
  try {
    const result = uploadTerrainReplacement(renderer, 0, baseline, previous, baseline);
    assert.equal(result.ok, false);
    if (result.ok) assert.fail("Expected the failed restore to report rollback");
    assert.equal(result.queued, false, "A successful checked rollback must remain displayed instead of being deferred");
    assert.equal(native.scene.getMeshData(7)!.positions[1], 1);
    assert.ok(native.scene.getResidentGpuBytes().total > 0);
    assert.equal(native.scene.getMeshDataPieceList(7)!.length, 1, 'rollback cannot duplicate partial registrations');
  } finally { native.scene.clear(); mock.restoreAll(); }
});
