/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import { Scene } from './scene.js';

Object.assign(globalThis, { GPUBufferUsage: { COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64 } });
const limits: Partial<GPUSupportedLimits> = { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 };
const queue: Partial<GPUQueue> = {
  label: 'bounds',
  writeBuffer: () => undefined, writeTexture: () => undefined, submit: () => undefined,
  copyExternalImageToTexture: () => undefined, onSubmittedWorkDone: () => Promise.resolve(undefined),
};
const mockDevice: Partial<GPUDevice> = {
  limits: limits as GPUSupportedLimits,
  createBuffer: ({ size }: GPUBufferDescriptor) => {
    const buffer: Partial<GPUBuffer> = {
      size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {},
    };
    return buffer as GPUBuffer;
  },
  queue: queue as GPUQueue,
};
const device = mockDevice as GPUDevice;

type RecordInput = DecodedInstancedShard['instances'][number];
function record(entityId: number, angle = 0, tilt = 0, dx = 0): RecordInput {
  const c = Math.cos(angle), s = Math.sin(angle), a = Math.cos(tilt), b = Math.sin(tilt);
  return {
    entityId, templateIndex: 0, color: [1, 1, 1, 1],
    transform: Float32Array.of(c, -s*a, s*b, dx, s, c*a, -c*b, 0, 0, b, a, 0, 0, 0, 0, 1),
  };
}

// Non-rectangular prism with a duplicate and an interior point on a vertical edge.
const prism = Float32Array.of(0,0,0, 2,0,0, 0,1,0, 0,0,.4, 2,0,.4, 0,1,.4, 0,0,.2, 0,0,0);
function upload(scene: Scene, instances: RecordInput[], model = 0, points = prism, keyed = false) {
  scene.addInstancedShard(device, {
    templates: [{ positions: points, normals: new Float32Array(points.length), origin: [0, 0, 0],
      indices: Uint32Array.of(0,2,1, 3,4,5, 0,1,4, 0,4,3, 1,2,5, 1,5,4, 2,0,3, 2,3,5) }],
    instances, carriesItemIds: false, templateKeys: keyed ? ['prism'] : undefined,
  }, model);
}

it('keeps each record’s f64 anchor even beyond f32 high/low precision (#5049, #6393)', () => {
  const scene = new Scene();
  const second: [number, number, number] = [6_378_137.123456789, 1_234_567.987654321, 5_600_000.000000001];
  upload(scene, [{ ...record(9), offset: [5_000_000.125, -2, -10] }, { ...record(4), offset: second }],
    0, Float32Array.from(prism, x => x * .005));
  const first = scene.getEntityBoundingBox(9)!;
  assert.equal(first.min.x, 5_000_000.125);
  assert.equal(first.max.x, 5_000_000.135);
  const box = scene.getEntityBoundingBox(4)!;
  assert.deepEqual([box.min.x, box.min.y, box.max.z], [second[0], second[2], -second[1]]);
  assert.equal(scene.getInstancedTemplates()[0].bounds?.min[0], first.min.x);
});

// Independent oracle: apply the IFC row-major transform and then the Y-up swap.
// Keep large translations in the flat mesh origin, never inside its f32 vertices.
function flatPiece(r: RecordInput) {
  const m = r.transform, positions = new Float32Array(prism.length);
  for (let i = 0; i < prism.length; i += 3) {
    const x = prism[i], y = prism[i + 1], z = prism[i + 2];
    positions[i] = m[0]*x + m[1]*y + m[2]*z;
    positions[i + 1] = m[8]*x + m[9]*y + m[10]*z;
    positions[i + 2] = -(m[4]*x + m[5]*y + m[6]*z);
  }
  const [u, v, w] = r.offset ?? [0, 0, 0];
  const origin: [number, number, number] = [m[3] + u, m[11] + w, -m[7] - v];
  return { expressId: r.entityId, ifcType: 'IfcBeam', positions, origin, color: r.color,
    normals: new Float32Array(positions.length), indices: Uint32Array.of(0, 1, 2) };
}

function checkFaces(scene: Scene, records: RecordInput[]) {
  const flat = new Scene();
  for (const r of records) flat.addMeshData(flatPiece(r));
  for (const id of new Set(records.map(r => r.entityId))) {
    const expected = flat.getEntityBoundingBox(id);
    assert.ok(expected);
    for (const box of [scene.getEntityBoundingBox(id), scene.getInstancedEntityBounds(id)]) {
      assert.ok(box);
      for (const side of ['min', 'max'] as const) for (const axis of ['x', 'y', 'z'] as const) {
        assert.ok(Math.abs(box[side][axis] - expected[side][axis]) <= .001,
          `${id} ${side}.${axis} = ${box[side][axis]}, flat = ${expected[side][axis]}`);
      }
    }
  }
}

it('matches flat vertices within 1 mm for repeated and multi-axis placements, including keyed appends (#16115)', () => {
  const records = [record(1, Math.PI / 4), record(2, .71, -.42, 8), record(2, .71, -.42, 15),
    record(3, Math.PI / 2), record(4), ...Array.from({ length: 15 }, (_, i) => record(10 + i, i * .1, i * .15))];
  for (const keyed of [false, true]) {
    const scene = new Scene();
    upload(scene, records.slice(0, 2), 0, prism, keyed);
    upload(scene, records.slice(2), 0, prism, keyed);
    checkFaces(scene, records);
    assert.ok(Math.abs(scene.getEntityBoundingBox(1)!.min.z + Math.SQRT2) < 1e-6);
    scene.releaseGeometryData();
    checkFaces(scene, records);
  }
});

it('shrinks shared ids to surviving rotated points and reprojects after release (#16115)', () => {
  const scene = new Scene();
  const r: RecordInput = { ...record(5, .43, .8), offset: [5_000_000.125, 0, 0] };
  upload(scene, [r], 1);
  upload(scene, [record(5, -.3, 0, -20)], 2);
  scene.releaseGeometryData();
  assert.equal(scene.getAllInstancedMeshData().length, 0);
  scene.removeInstancedTemplatesForModel(2);
  checkFaces(scene, [r]);
  scene.setModelRotation(1, -.65, [5_000_000.125, 0, 0]);
  checkFaces(scene, [{ ...record(5, -.22, .8), offset: r.offset }]);
});

it('excludes the missing corner from rectangle selection and released picking without a warm-up query (#16115)', () => {
  // Screen (100 + 50*x, 100 - 50*z), depth (y + 1)/2.
  const view = Float32Array.of(.5,0,0,0, 0,0,.5,0, 0,.5,0,0, 0,0,.5,1);
  for (const mode of ['live', 'release']) {
    const scene = new Scene();
    upload(scene, [record(7, Math.PI / 4)]);
    if (mode === 'release') scene.releaseGeometryData();
    const pick = (z: number) => scene.raycast({ x: .7, y: 2, z }, { x: 0, y: -1, z: 0 });
    assert.equal(pick(-1.8), null, mode);
    assert.equal(pick(-.8)?.expressId, 7, mode);
    assert.equal(scene.selectRect(133, 188, 137, 192, 200, 200, view).size, 0, mode);
    assert.deepEqual([...scene.selectRect(133, 138, 137, 142, 200, 200, view)], [7], mode);
    assert.ok(scene.getInstancedTemplates()[0].bounds!.min[2] < -2, 'draw envelope remains conservative');
  }
});

it('projects only surviving model points and a released flat piece for hidden snapshots (#16115)', (t) => {
  const scene = new Scene();
  upload(scene, [record(7, Math.PI / 4)], 1);
  upload(scene, [record(7, 0, -1, -20)], 2);
  scene.addMeshData({ ...flatPiece(record(7, 0, 0, 8)), modelIndex: 3 });
  scene.releaseGeometryData();
  t.mock.method(scene.snapshots, 'directHiddenModelIndices', () => new Set([2]));
  const pick = (x: number, z: number) => scene.raycast({ x, y: 2, z }, { x: 0, y: -1, z: 0 });
  assert.equal(pick(-19, 0), null);
  assert.equal(pick(.7, -1.8), null);
  assert.equal(pick(5, -.2), null);
  assert.equal(pick(.7, -.8)?.expressId, 7);
  assert.equal(pick(9, -.2)?.expressId, 7);
});

it('resolves a cold released union through scene iteration and extends it on a late append (#16115)', () => {
  const scene = new Scene();
  const a = record(2, Math.PI / 4), b = record(2, .31, -.42, 3), c = record(2, -.67, .39, 9);
  upload(scene, [a], 1, prism, true);
  upload(scene, [b], 1, prism, true);
  const flat = new Scene();
  flat.addMeshData(flatPiece(a));
  flat.addMeshData(flatPiece(b));
  scene.releaseGeometryData();
  const expected = flat.getEntityBoundingBox(2)!;
  const whole = scene.getBounds()!;
  for (const side of ['min', 'max'] as const) for (const axis of ['x', 'y', 'z'] as const) {
    assert.ok(Math.abs(whole[side][axis] - expected[side][axis]) <= .001);
  }
  upload(scene, [c], 2);
  checkFaces(scene, [a, b, c]);
});
