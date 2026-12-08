/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { reshapeSceneKeepingPresentInstanced } from '@/components/viewer/geometry-rebuild';
import { ModelRotationBaker } from './rotation-bake.js';
import { degreesToRadians, type ModelRotation } from './rotation.js';
import { toRenderTranslation, type Translation } from './translation.js';

type Geometry = Pick<GeometryResult, 'meshes' | 'coordinateInfo' | 'instancedGeometryAabbs'>;

Object.assign(globalThis, { GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 } });

const device = {
  limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
  createBindGroup: () => ({}),
  createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
  queue: { writeBuffer() {}, submit() {} },
} as unknown as GPUDevice;
const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as Parameters<Scene['appendToBatches']>[2];

/** Three elements, each in its own local frame (`origin`) with geometry that is
 * not centred on it, the way the wasm pipeline emits placed IFC elements. */
function bridge(): Geometry {
  const element = (expressId: number, origin: [number, number, number], length: number): MeshData => {
    const positions = new Float32Array([2, 0, 1, 2 + length, 0, 1, 2 + length, 3, -1]);
    return { expressId, modelIndex: 0, color: [0.5, 0.5, 0.5, 1], origin, positions,
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) } as MeshData;
  };
  return {
    meshes: [element(1, [40, 0, -5], 12), element(2, [70, 2, -8], 30), element(3, [120, 0, -12], 8)],
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      shiftedBounds: { min: { x: 40, y: 0, z: -13 }, max: { x: 130, y: 5, z: -4 } },
      hasLargeCoordinates: false },
  } as unknown as Geometry;
}

const worldVertices = (mesh: MeshData): number[][] => {
  const out: number[][] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    out.push([0, 1, 2].map((axis) => mesh.positions[i + axis] + (mesh.origin?.[axis] ?? 0)));
  }
  return out;
};

describe('a model heading in the scene (#13079)', () => {
  it('turns every element about the one pivot after the re-upload, not about its own origin', () => {
    const geometry = bridge();
    const pristine = new Map(geometry.meshes.map((mesh) => [mesh.expressId, worldVertices(mesh)]));
    const scene = new Scene();
    scene.appendToBatches(geometry.meshes, device, pipeline, false);

    // The viewer's heading path: bake the vertices, push the heading to the
    // renderer, then the content-version bump reshapes and re-appends.
    const rotation: ModelRotation = { angle: degreesToRadians(60), pivot: [50, -3, 0] as Translation };
    const pivot = toRenderTranslation(rotation.pivot);
    assert.deepEqual(new ModelRotationBaker().reconcile(new Map([['m', { geometry, rotation }]])), ['m']);
    scene.setModelRotation(0, rotation.angle, pivot);
    reshapeSceneKeepingPresentInstanced(scene, new Set(), geometry.meshes);
    scene.appendToBatches(geometry.meshes, device, pipeline, false);

    const cos = Math.cos(rotation.angle), sin = Math.sin(rotation.angle);
    for (const [expressId, before] of pristine) {
      const pieces = scene.getMeshDataPieces(expressId, 0);
      assert.equal(pieces?.length, 1, `element ${expressId} is drawn`);
      const after = worldVertices(pieces![0]);
      before.forEach(([x, y, z], vertex) => {
        const dx = x - pivot[0], dz = z - pivot[2];
        const expected = [pivot[0] + dx * cos + dz * sin, y, pivot[2] - dx * sin + dz * cos];
        for (let axis = 0; axis < 3; axis += 1) {
          assert.ok(Math.abs(after[vertex][axis] - expected[axis]) < 1e-4,
            `element ${expressId} vertex ${vertex} axis ${axis}: drawn at ${after[vertex][axis]}, expected ${expected[axis]}`);
        }
      });
    }
  });
});
