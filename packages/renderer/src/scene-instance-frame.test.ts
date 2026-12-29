/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14862: federation alignment moves a model's instanced occurrences too. The
 * invariant throughout: an occurrence's vertex, wherever it is read from, stands
 * where the alignment's point map takes the vertex the file placed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';
import { emptyInstanceExtent, sourceDisplacement, type InstanceFrame, type InstancePointMap } from './instance-frame.js';
import { materializeShardOccurrences } from './scene-instance-materialization.js';
import { measureShardInstances } from './scene-instance-measure.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 8, INDEX: 16, VERTEX: 32 };
const device = {
  limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
  queue: { writeBuffer() {} },
} as unknown as GPUDevice;

const MODEL = 3;
/** A beam and a turned copy of it, on a template with an origin of its own. */
const shard = (size = 1): DecodedInstancedShard => ({
  carriesItemIds: false,
  templates: [{ positions: new Float32Array([0, 0, 0, 4 * size, 0, 0, 4 * size, 0.3, 0.5, 0, 0.3, 0.5]),
    normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), origin: [2, 3, 1] }],
  instances: [
    { templateIndex: 0, entityId: 41, color: [1, 1, 1, 1], transform: new Float32Array([1, 0, 0, 20, 0, 1, 0, 30, 0, 0, 1, 0, 0, 0, 0, 1]) },
    { templateIndex: 0, entityId: 42, color: [1, 1, 1, 1], transform: new Float32Array([0, -1, 0, 55, 1, 0, 0, -12, 0, 0, 1, 3, 0, 0, 0, 1]) },
  ],
});
/** 30 degrees about the vertical, a map scale, and an offset no f32 holds to the millimetre. */
const affine = (dx = 2_600_123.456, angle = Math.PI / 6): InstanceFrame => ({ map: (x, y, z) => {
  const c = Math.cos(angle) * 0.9996, s = Math.sin(angle) * 0.9996;
  return [c * x + s * z + dx, 0.9996 * y + 412.789, -s * x + c * z - 1_199_876.543];
} });

const vertices = (pieces: readonly MeshData[]) => pieces.flatMap((m) => Array.from({ length: m.positions.length / 3 },
  (_, i) => [0, 1, 2].map((a) => m.positions[i * 3 + a] + (m.origin?.[a] ?? 0))));
const scene = (s = shard()) => { const out = new Scene(); out.addInstancedShard(device, s, MODEL); return out; };
const drawn = (s: Scene, id = 41) => vertices(s.getInstancedMeshDataPieces(id)!);
const mapped = (points: number[][], map: InstancePointMap) => points.map(([x, y, z]) => [...map(x, y, z)!]);
function near(actual: number[][], expected: number[][], tolerance: number, what: string): void {
  assert.equal(actual.length, expected.length);
  actual.forEach((p, i) => p.forEach((v, a) => assert.ok(Math.abs(v - expected[i][a]) <= tolerance, `${what}: vertex ${i} axis ${a}: ${v} for ${expected[i][a]}`)));
}

describe('the frame of a model\'s instanced occurrences (#14862)', () => {
  it('moves them as the map moves their vertices, before or after they arrive', () => {
    const frame = affine(), source = [41, 42].map((id) => drawn(scene(), id));
    const after = scene();
    assert.equal(after.setModelInstanceFrame(MODEL, frame), true);
    assert.equal(after.setModelInstanceFrame(MODEL, frame), false, 'the same frame changes nothing');
    const before = new Scene();
    before.setModelInstanceFrame(MODEL, frame);
    before.addInstancedShard(device, shard(), MODEL);
    for (const [i, id] of [41, 42].entries()) {
      near(drawn(after, id), mapped(source[i], frame.map), 1e-5, 'moved after upload');
      assert.deepEqual(drawn(before, id), drawn(after, id));
    }
    const copies = materializeShardOccurrences(shard(), MODEL, 'x:', (id) => id === 41, undefined, frame);
    assert.deepEqual(vertices(copies), drawn(after), 'copies made from the bytes stand where the scene draws them');
  });

  it('writes the moved records to the graphics card', () => {
    /** A scene and what its buffers hold on the card. */
    const onCard = () => {
      const held: ArrayBuffer[] = [], out = new Scene();
      const card = { ...device,
        createBuffer: ({ size }: GPUBufferDescriptor) => { const data = new ArrayBuffer(size); held.push(data); return { size, data, getMappedRange: () => data, unmap() {}, destroy() {} }; },
        queue: { writeBuffer: ({ data }: { data: ArrayBuffer }, at: number, from: ArrayBuffer | ArrayBufferView) => {
          new Uint8Array(data, at).set(ArrayBuffer.isView(from) ? new Uint8Array(from.buffer, from.byteOffset, from.byteLength) : new Uint8Array(from));
        } } } as unknown as GPUDevice;
      return { out, card, held: () => held.map((data) => [...new Uint8Array(data)]) };
    };
    const after = onCard(), before = onCard(), frame = affine();
    after.out.addInstancedShard(after.card, shard(), MODEL);
    const unmoved = after.held();
    after.out.setModelInstanceFrame(MODEL, frame);
    before.out.setModelInstanceFrame(MODEL, frame);
    before.out.addInstancedShard(before.card, shard(), MODEL);
    assert.notDeepEqual(after.held(), unmoved);
    assert.deepEqual(after.held(), before.held(), 'as if they had arrived in the frame');
  });

  it('takes the bounds along, for this model only', () => {
    const s = scene(), frame = affine();
    s.addInstancedShard(device, { ...shard(), instances: [{ ...shard().instances[0], entityId: 91 }] }, MODEL + 1);
    const other = s.getInstancedEntityBounds(91);
    s.setModelInstanceFrame(MODEL, frame);
    const box = s.getInstancedEntityBounds(41)!;
    for (const [x, y, z] of drawn(s)) {
      assert.ok(x >= box.min.x - 1e-3 && x <= box.max.x + 1e-3 && y >= box.min.y - 1e-3 && y <= box.max.y + 1e-3 && z >= box.min.z - 1e-3 && z <= box.max.z + 1e-3);
    }
    assert.deepEqual(s.getInstancedEntityBounds(91), other);
  });

  it('starts from the file again for every frame, and ends exactly where it began', () => {
    const s = scene(), source = drawn(s);
    for (let i = 0; i < 50; i++) s.setModelInstanceFrame(MODEL, affine(2_600_000 + i * 777.7, i));
    s.setModelInstanceFrame(MODEL, affine());
    near(drawn(s), mapped(source, affine().map), 1e-5, 'the last frame alone counts');
    s.setModelInstanceFrame(MODEL, null);
    assert.deepEqual(drawn(s), source);
  });

  it('turns and moves the model where the frame put it', () => {
    const s = scene(), frame = affine(100), source = drawn(s);
    s.setModelRotation(MODEL, Math.PI / 2, [100, 0, 50]);
    s.setModelTranslation(MODEL, [7, 1, -2]);
    s.setModelInstanceFrame(MODEL, frame);
    near(drawn(s), mapped(source, frame.map).map(([x, y, z]) => [100 + (z - 50) + 7, y + 1, 50 - (x - 100) - 2]), 1e-4, 'frame, then heading, then offset');
    s.setModelRotation(MODEL, 0, [0, 0, 0]);
    s.setModelTranslation(MODEL, [0, 0, 0]);
    near(drawn(s), mapped(source, frame.map), 1e-5, 'both undone');
  });

  it('keeps an element the user moved, across a new frame and back', () => {
    const s = scene(), source = drawn(s), quarter: InstanceFrame = { map: (x, y, z) => [z + 1000, y, -x] };
    s.setModelInstanceFrame(MODEL, quarter);
    s.translateInstancedEntity(41, [0, 0, -5]); // 5 m along the source's +x
    s.setModelInstanceFrame(MODEL, null);
    near(drawn(s), source.map(([x, y, z]) => [x + 5, y, z]), 1e-4, 'the move turned back with the model');
    assert.deepEqual(drawn(s, 42), drawn(scene(), 42), 'its neighbour did not move');
  });

  it('reads where one element stands without reading its neighbours', () => {
    const { templates, instances: [first] } = shard(), count = 500, s = scene({ carriesItemIds: false, templates,
      instances: Array.from({ length: count }, (_, i) => ({ ...first, entityId: 100 + i, transform: first.transform.map((v, at) => at === 3 ? v + i : v) as Float32Array })) });
    const first7 = s.getInstancedEntitySource(107)!;
    s.setModelInstanceFrame(MODEL, { map: (x, y, z) => [z + 1000, y, -x] });
    s.translateInstancedEntity(107, [0, 0, -5]); // 5 m along the source's +x
    s.translateInstancedEntity(108, [0, 0, -2]);
    const read = DataView.prototype.getFloat32;
    let reads = 0;
    DataView.prototype.getFloat32 = function (...args) { reads++; return read.apply(this, args); };
    try { near([s.getInstancedEntitySource(107)!], [[first7[0] + 5, first7[1], first7[2]]], 1e-4, 'its own move is in it'); }
    finally { DataView.prototype.getFloat32 = read; }
    assert.ok(reads <= 12, `${reads} numbers read for one of ${count}`);
    near([s.getInstancedEntitySource(108)!], [[first7[0] + 1 + 2, first7[1], first7[2]]], 1e-4, 'the neighbour keeps its move');
  });

  it('survives a lost graphics device', () => {
    const s = scene(), frame = affine();
    s.setModelInstanceFrame(MODEL, frame);
    const before = drawn(s);
    assert.equal(s.prepareDeviceRecovery().ok, true);
    s.discardGpuResourcesForRecovery();
    s.restoreGpuResourcesAfterRecovery(device, {} as RenderPipeline);
    assert.deepEqual(drawn(s), before);
  });

  it('measures a map from the source, whatever frame is shown, and names the parts it bends too far', () => {
    // x is stretched by its own square: the sagitta over a part grows with the square of its length.
    const bend: InstancePointMap = (x, y, z) => [x + x * x * 1e-6, y, z];
    const s = scene(shard(50)); // 200 m along x, and along z for the turned one
    s.setModelInstanceFrame(MODEL, affine());
    const extent = s.measureModelInstances(MODEL, bend, 0.001);
    assert.equal(extent.count, 2);
    assert.deepEqual([...extent.oversized], [41], 'the part across the bend; the one along it stays affine');
    assert.ok(Math.abs(extent.maxError - 100 ** 2 * 1e-6) < 1e-3, `${extent.maxError}`);
    const bytes = emptyInstanceExtent();
    measureShardInstances(bytes, shard(50), bend, 0.001);
    assert.deepEqual(bytes, extent, 'the same answer before the upload');
    assert.equal(s.measureModelInstances(MODEL, () => null, 0.001).unmapped, 2);
    assert.equal(s.measureModelInstances(MODEL + 1, bend, 0.001).count, 0);
    s.removeMeshesForEntity(41);
    assert.equal(s.measureModelInstances(MODEL, bend, 0.001).oversized.size, 0, 'a part replaced by a mesh is not measured again');
  });

  it('sees a bend that is zero at every corner of the part', () => {
    const saddle: InstancePointMap = (x, y, z) => [x + 1e-6 * (x * x - z * z), y, z];
    const s = shard();
    s.templates = [{ ...s.templates[0], origin: [0, 0, 0], positions: new Float32Array([-50, -50, 0, 50, -50, 0, 50, 50, 0, -50, 50, 0]) }];
    s.instances = [{ ...s.instances[0], transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }];
    const extent = scene(s).measureModelInstances(MODEL, saddle, 0.001);
    assert.ok(Math.abs(extent.maxError - 0.0025) < 1e-6, `2.5 mm in the middle of an edge, not ${extent.maxError}`);
    assert.deepEqual([...extent.oversized], [41]);
  });

  it('measures a keyed template that is still open from its exact anchors', () => {
    const far = shard(), s = new Scene();
    far.instances = [{ ...far.instances[0], transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }];
    far.templates = [{ ...far.templates[0], origin: [2_600_000.13, 1_200_000.07, 400.01] }];
    far.templateKeys = ['beam'];
    s.addInstancedShard(device, far, MODEL);
    assert.equal(s.keyedInstancing.openSlots, 1);
    const same: InstancePointMap = (x, y, z) => [x, y, z], extent = s.measureModelInstances(MODEL, same, 0.001);
    assert.ok(Math.abs(extent.min[0] - 2_600_000.13) < 1e-6, `${extent.min[0]}`);
  });

  it('asks the map little for many small parts, and still places them within a millimetre', () => {
    // Curved about as much as a reprojection to Web Mercator.
    const curve = (x: number, z: number) => [x + 1.3e-7 * (x * x - z * z), z + 2.6e-7 * x * z];
    let calls = 0;
    const map: InstancePointMap = (x, y, z) => { calls++; const [e, n] = curve(x, z); return [e, y, n]; };
    const many = shard(), [first] = many.instances, count = 10_000;
    many.instances = Array.from({ length: count }, (_, i) => ({ ...first, entityId: i + 1,
      transform: new Float32Array([1, 0, 0, (i % 100) * 3, 0, 1, 0, Math.floor(i / 100) * 3, 0, 0, 1, 0, 0, 0, 0, 1]) }));
    const s = scene(many), source = [1, 5050, count].map((id) => drawn(s, id));
    const extent = s.measureModelInstances(MODEL, map, 0.001);
    s.setModelInstanceFrame(MODEL, { map });
    assert.ok(calls < 4 * count, `${calls} calls`);
    assert.equal(extent.oversized.size, 0);
    assert.ok(extent.maxError > 0 && extent.maxError < 0.0005, `${extent.maxError}`);
    [1, 5050, count].forEach((id, i) => near(drawn(s, id), mapped(source[i], map), extent.maxError + 1e-5, `part ${id}`));
  });
});

it('finds the way back of a long move through a curved map (#14907)', () => {
  const map = (x: number, y: number, z: number) => [x + 1e-7 * x * x, y, z] as const;
  const [x] = sourceDisplacement(map, [1000, 0, 0], [100.021, 0, 0]);
  assert.ok(Math.abs(x - 100) < 1e-6, `${x} m`); // 100.001 with the derivative alone
});

it('takes a move back through a map that scales everything down', () => {
  for (const scale of [1e-4, 1, 1e4]) {
    const map = (x: number, y: number, z: number) => [scale * x, scale * y, scale * z] as const;
    const moved = sourceDisplacement(map, [10, 20, 30], [3 * scale, 2 * scale, scale]);
    [3, 2, 1].forEach((v, axis) => assert.ok(Math.abs(moved[axis] - v) < 1e-6, `${scale}: ${moved}`));
  }
  const flat = (x: number, _y: number, z: number) => [x, 0, z] as const;
  assert.deepEqual(sourceDisplacement(flat, [0, 0, 0], [1, 2, 3]), [1, 2, 3], 'no way back from a flat map');
});
