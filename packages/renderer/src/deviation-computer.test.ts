/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { DeviationComputer } from './deviation/deviation-computer.js';
import type { DeviationComputeContext } from './deviation/deviation-computer.js';

// WebGPU enum globals referenced by DeviationPipeline's constructor / buffer
// usage flags (not defined in node) — same polyfill as paired-buffer-leak.test.ts.
(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUBufferUsage = {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

function fakeBuffer(): GPUBuffer & { destroyed: number } {
  const buf = {
    size: 0,
    destroyed: 0,
    destroy() {
      this.destroyed++;
    },
  };
  return buf as unknown as GPUBuffer & { destroyed: number };
}

/**
 * Fake `GPUDevice` sufficient for `DeviationPipeline` construction and
 * `DeviationComputer.compute()`. `onSubmittedWorkDoneImpl` lets each test
 * control whether the submitted-work promise resolves or rejects, so the
 * device-loss rejection path can be exercised directly.
 */
function makeFakeGpuDevice(opts: { onSubmittedWorkDoneImpl?: () => Promise<void> } = {}) {
  const encoder = {
    beginComputePass: () => ({
      setPipeline: () => {},
      setBindGroup: () => {},
      dispatchWorkgroups: () => {},
      end: () => {},
    }),
    finish: () => ({}),
  };
  const device = {
    createBindGroupLayout: () => ({} as GPUBindGroupLayout),
    createPipelineLayout: () => ({} as GPUPipelineLayout),
    createShaderModule: () => ({} as GPUShaderModule),
    createComputePipeline: () => ({} as GPUComputePipeline),
    createCommandEncoder: () => encoder as unknown as GPUCommandEncoder,
    createBindGroup: () => ({} as GPUBindGroup),
    createBuffer: () => fakeBuffer() as unknown as GPUBuffer,
    queue: {
      writeBuffer: () => {},
      submit: () => {},
      onSubmittedWorkDone:
        opts.onSubmittedWorkDoneImpl ?? (() => Promise.resolve()),
    },
  } as unknown as GPUDevice;
  return device;
}

function makeMesh(expressId: number) {
  return {
    expressId,
    modelIndex: 0,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

function makeCtx(device: GPUDevice, opts: { chunks?: number } = {}): DeviationComputeContext {
  const chunkCount = opts.chunks ?? 1;
  const chunks = Array.from({ length: chunkCount }, () => ({
    vertexBuffer: fakeBuffer() as unknown as GPUBuffer,
    deviationBuffer: fakeBuffer() as unknown as GPUBuffer,
    pointCount: 4,
  }));
  return {
    device: { getDevice: () => device } as unknown as DeviationComputeContext['device'],
    scene: {
      forEachMeshData: (visit: (md: unknown) => void) => {
        visit(makeMesh(1));
      },
    } as unknown as DeviationComputeContext['scene'],
    pointCloudRenderer: {
      getInternalNodes: () => [{ chunks, model: undefined }],
    } as unknown as DeviationComputeContext['pointCloudRenderer'],
    requestRender: () => {},
  };
}

describe('DeviationComputer.init(): idempotency across a missing destroy()', () => {
  it('RED/GREEN: a second init() without destroy() still processes chunks (BVH not silently skipped)', async () => {
    const computer = new DeviationComputer();
    const deviceA = makeFakeGpuDevice();
    computer.init(deviceA as unknown as GPUDevice);

    const ctx1 = makeCtx(deviceA);
    const r1 = await computer.compute({}, ctx1);
    assert.strictEqual(r1.chunksProcessed, 1, 'sanity: first compute against deviceA processes its chunk');

    // Re-init WITHOUT an intervening destroy() — e.g. a device-recreate
    // path in the Renderer. The mesh set (and therefore the fingerprint)
    // is identical to the first compute() call above.
    const deviceB = makeFakeGpuDevice();
    computer.init(deviceB as unknown as GPUDevice);

    const ctx2 = makeCtx(deviceB);
    const r2 = await computer.compute({}, ctx2);

    // Before the fix: the stale fingerprint from deviceA's compute matches
    // this mesh set, so uploadBvh() is skipped against the NEW pipeline
    // (deviceB), pipeline.dispatch() has no BVH and returns false for
    // every chunk, and the result silently reports zero chunks processed
    // — a plausible-looking "no deviation" instead of a loud failure.
    assert.strictEqual(r2.chunksProcessed, 1, 'second compute after re-init() must still process its chunk');
    assert.strictEqual(r2.pointsProcessed, 4, 'points must not be silently dropped after re-init()');
  });

  it('BOUNDING CONTROL: init() -> compute() -> destroy() -> init() -> compute() still works (normal lifecycle)', async () => {
    const computer = new DeviationComputer();
    const deviceA = makeFakeGpuDevice();
    computer.init(deviceA as unknown as GPUDevice);
    const r1 = await computer.compute({}, makeCtx(deviceA));
    assert.strictEqual(r1.chunksProcessed, 1);

    computer.destroy();

    const deviceB = makeFakeGpuDevice();
    computer.init(deviceB as unknown as GPUDevice);
    const r2 = await computer.compute({}, makeCtx(deviceB));
    assert.strictEqual(r2.chunksProcessed, 1, 'normal init/compute/destroy/init/compute lifecycle must keep working');
  });

  it('BOUNDING CONTROL: a second init() releases the previous pipeline (no GPU buffer leak)', async () => {
    const computer = new DeviationComputer();

    // Track every buffer deviceA's pipeline allocates so we can assert
    // the BVH buffers specifically get torn down by the re-init below.
    const createdOnA: Array<GPUBuffer & { destroyed: number }> = [];
    const deviceA = makeFakeGpuDevice();
    (deviceA as unknown as { createBuffer: () => GPUBuffer }).createBuffer = () => {
      const buf = fakeBuffer();
      createdOnA.push(buf);
      return buf as unknown as GPUBuffer;
    };
    computer.init(deviceA as unknown as GPUDevice);

    // Run a compute against deviceA so uploadBvh() actually allocates the
    // BVH GPU buffers (nodes + triangles) that init()'s teardown must free.
    const r1 = await computer.compute({}, makeCtx(deviceA));
    assert.strictEqual(r1.chunksProcessed, 1, 'sanity: compute against deviceA processed its chunk');
    // uploadBvh() creates exactly 2 buffers (nodes + triangles) before
    // dispatch()'s 1 transient params buffer; assert the count so a
    // future change to buffer creation order doesn't silently invalidate
    // which entries below are "the BVH buffers".
    assert.ok(createdOnA.length >= 2, `expected uploadBvh to have created at least 2 buffers on deviceA, got ${createdOnA.length}`);
    const [bvhNodesBuffer, bvhTrianglesBuffer] = createdOnA;
    assert.strictEqual(bvhNodesBuffer.destroyed, 0, 'sanity: BVH nodes buffer not yet destroyed before re-init');
    assert.strictEqual(bvhTrianglesBuffer.destroyed, 0, 'sanity: BVH triangles buffer not yet destroyed before re-init');

    const deviceB = makeFakeGpuDevice();
    // Re-init must not throw even though the previous pipeline is live.
    assert.doesNotThrow(() => computer.init(deviceB as unknown as GPUDevice));

    // The old pipeline's BVH buffers must have been torn down by the
    // re-init — exactly once each, so a double-destroy is also caught.
    assert.strictEqual(bvhNodesBuffer.destroyed, 1, 'old BVH nodes buffer must be destroyed exactly once by re-init()');
    assert.strictEqual(bvhTrianglesBuffer.destroyed, 1, 'old BVH triangles buffer must be destroyed exactly once by re-init()');
  });
});

describe('DeviationComputer.compute(): releaseTransientParams on the rejection path', () => {
  it('RED/GREEN: transient params buffers are released even when onSubmittedWorkDone() rejects (device loss)', async () => {
    const created: Array<GPUBuffer & { destroyed: number }> = [];
    const device = {
      createBindGroupLayout: () => ({} as GPUBindGroupLayout),
      createPipelineLayout: () => ({} as GPUPipelineLayout),
      createShaderModule: () => ({} as GPUShaderModule),
      createComputePipeline: () => ({} as GPUComputePipeline),
      createCommandEncoder: () => ({
        beginComputePass: () => ({
          setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {},
        }),
        finish: () => ({}),
      }) as unknown as GPUCommandEncoder,
      createBindGroup: () => ({} as GPUBindGroup),
      createBuffer: () => {
        const buf = fakeBuffer();
        created.push(buf);
        return buf as unknown as GPUBuffer;
      },
      queue: {
        writeBuffer: () => {},
        submit: () => {},
        onSubmittedWorkDone: () => Promise.reject(new Error('simulated device loss')),
      },
    } as unknown as GPUDevice;

    const computer = new DeviationComputer();
    computer.init(device);

    await assert.rejects(() => computer.compute({}, makeCtx(device)));

    // uploadBvh() creates 2 buffers (nodes + triangles); dispatch() creates
    // 1 transient params buffer per chunk (1 chunk here) = 3 total.
    assert.strictEqual(created.length, 3, 'sanity: BVH buffers (2) + one transient params buffer (1) were created');
    const paramsBuffer = created[2];
    assert.strictEqual(
      paramsBuffer.destroyed, 1,
      'the transient params buffer must be released even though onSubmittedWorkDone() rejected',
    );
  });

  it('BOUNDING CONTROL (happy path): transient params buffers are still released when the device does not fail', async () => {
    const created: Array<GPUBuffer & { destroyed: number }> = [];
    const device = {
      createBindGroupLayout: () => ({} as GPUBindGroupLayout),
      createPipelineLayout: () => ({} as GPUPipelineLayout),
      createShaderModule: () => ({} as GPUShaderModule),
      createComputePipeline: () => ({} as GPUComputePipeline),
      createCommandEncoder: () => ({
        beginComputePass: () => ({
          setPipeline: () => {}, setBindGroup: () => {}, dispatchWorkgroups: () => {}, end: () => {},
        }),
        finish: () => ({}),
      }) as unknown as GPUCommandEncoder,
      createBindGroup: () => ({} as GPUBindGroup),
      createBuffer: () => {
        const buf = fakeBuffer();
        created.push(buf);
        return buf as unknown as GPUBuffer;
      },
      queue: {
        writeBuffer: () => {},
        submit: () => {},
        onSubmittedWorkDone: () => Promise.resolve(),
      },
    } as unknown as GPUDevice;

    const computer = new DeviationComputer();
    computer.init(device);

    const result = await computer.compute({}, makeCtx(device));
    assert.strictEqual(result.chunksProcessed, 1);

    const paramsBuffer = created[2];
    assert.strictEqual(paramsBuffer.destroyed, 1, 'the transient params buffer must be released on the happy path too');
  });
});


describe('DeviationComputer workspace placement (#4226)', () => {
  it('rebuilds the uploaded BVH after a model move, but reuses it for unchanged positions', async () => {
    const created: Array<GPUBuffer & { destroyed: number }> = [];
    const device = makeFakeGpuDevice();
    device.createBuffer = () => { const buffer = fakeBuffer(); created.push(buffer); return buffer; };
    const uploads = new Map<GPUBuffer, Float32Array>();
    device.queue.writeBuffer = (buffer, _offset, data) => {
      if (data instanceof Float32Array) uploads.set(buffer, data.slice());
    };
    const computer = new DeviationComputer(); computer.init(device);
    const mesh = { ...makeMesh(1), origin: [0, 0, 0] as [number, number, number] };
    const ctx = makeCtx(device);
    ctx.scene = { forEachMeshData: (visit: (value: typeof mesh) => void) => visit(mesh) } as unknown as DeviationComputeContext['scene'];
    try {
      await computer.compute({}, ctx);
      const firstNodes = created[0], firstTriangles = created[1];
      await computer.compute({}, ctx);
      assert.equal(firstNodes.destroyed, 0); assert.equal(firstTriangles.destroyed, 0);
      mesh.origin = [100, 0, 0];
      await computer.compute({}, ctx);
      assert.equal(firstNodes.destroyed, 1, 'the old spatial BVH is evicted after translation');
      assert.equal(firstTriangles.destroyed, 1);
      const rebuilt = created.find((buffer) => buffer !== firstTriangles && uploads.get(buffer)?.length === 12)!;
      const triangle = uploads.get(rebuilt)!;
      // Triangles are uploaded relative to the mesh-anchored compute frame
      // (#10094 item 1): world x 100 minus the new anchor, the mesh origin 100.
      assert.equal(triangle[0], 0, 'rebuilt BVH triangle starts at the moved mesh, in the anchored frame');
      assert.equal(triangle[3], 1); assert.equal(triangle[6], 0);
    } finally { computer.destroy(); }
  });
});

describe('DeviationComputer shared precision frame (#10094 item 1)', () => {
  function fixture(offset: number) {
    const uploads: Float32Array[] = [];
    const device = makeFakeGpuDevice();
    device.queue.writeBuffer = (_buffer, _offset, data) => {
      if (data instanceof ArrayBuffer) uploads.push(new Float32Array(data).slice());
      else if (data instanceof Float32Array || data instanceof Uint32Array) {
        uploads.push(new Float32Array(data.buffer, data.byteOffset, data.length).slice());
      }
    };
    const placement = new Float64Array([
      0, 2, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0,
      offset + 0.13, offset, -offset, 1,
    ]);
    const secondPlacement = placement.slice();
    secondPlacement[12] += 0.003;
    const nodes = [placement, secondPlacement].map((matrix) => ({
      chunks: [{ vertexBuffer: fakeBuffer(), deviationBuffer: fakeBuffer(), pointCount: 1 }],
      placement: matrix,
      model: new Float32Array(matrix),
    }));
    // Face normal is +X; both query points lie inside the triangle's YZ face.
    const mesh = {
      ...makeMesh(1), origin: [offset + 0.12, offset, -offset],
      positions: new Float32Array([0, -1, -1, 0, 1, -1, 0, 0, 1]),
    };
    const ctx = makeCtx(device);
    ctx.scene = { forEachMeshData: (visit: (value: typeof mesh) => void) => visit(mesh) } as unknown as DeviationComputeContext['scene'];
    ctx.pointCloudRenderer = { getInternalNodes: () => nodes.values() } as unknown as DeviationComputeContext['pointCloudRenderer'];
    const computer = new DeviationComputer();
    computer.init(device);
    return { computer, ctx, uploads, placement, mesh };
  }

  // Evaluate the shader's matrix multiply with f32 rounding at each operation.
  function transform(model: Float32Array, p: number[]): number[] {
    const f = Math.fround;
    return [0, 1, 2].map((a) => f(f(f(f(model[a] * f(p[0]))
      + f(model[a + 4] * f(p[1]))) + f(model[a + 8] * f(p[2]))) + model[a + 12]));
  }

  it('keeps a 5 mm face distance within 1 mm at map scale and at small coordinates', async () => {
    const distances: number[][] = [];
    for (const offset of [0, 2_600_000]) {
      const { computer, ctx, uploads, mesh } = fixture(offset);
      try {
        const result = await computer.compute({}, ctx);
        const triangles = uploads.find((data) => data.length === 12)!;
        const bounds = uploads.find((data) => data.length === 8)!;
        const uniforms = uploads.filter((data) => data.length === 20);
        assert.equal(uniforms.length, 2, 'each cloud gets a transform into the same BVH frame');
        const runDistances = uniforms.map((model, i) => {
          const p = transform(model, [0, i === 0 ? 0.005 : 0.008, 0]);
          const distance = Math.fround(p[0] - triangles[0]) * triangles[9];
          assert.ok(Math.abs(distance - 0.005) < 0.001, `${offset}: got ${distance} m`);
          assert.ok(p[1] >= -0.01 && p[1] <= 0.01 && p[2] === 0, 'query lies inside face');
          return distance;
        });
        assert.ok(Math.abs(bounds[0]) < 1, 'BVH bounds are small too');
        distances.push(runDistances);
        assert.ok(Math.abs(result.bounds!.min[0] - mesh.origin[0]) < 1e-6, 'metadata retains world coordinates');
        assert.equal(result.bounds!.min[1], offset - 1);
        assert.equal(result.bounds!.max[2], -offset + 1);
      } finally { computer.destroy(); }
    }
    distances[0].forEach((distance, i) => {
      assert.ok(Math.abs(distance - distances[1][i]) < 1e-7, 'distance is translation-invariant');
    });
  });

  it('keeps the BVH when only a cloud moves, since the frame is anchored on the meshes', async () => {
    const { computer, ctx, uploads, placement } = fixture(2_600_000);
    try {
      const before = await computer.compute({}, ctx);
      uploads.length = 0;
      placement[12] += 0.002;
      const after = await computer.compute({}, ctx);
      assert.equal(uploads.filter((data) => data.length === 12).length, 0, 'a cloud move reuses the cached BVH');
      assert.deepEqual(after.bounds, before.bounds, 'world-space bounds do not move with a cloud');
    } finally { computer.destroy(); }
  });

  it('uses explicit opts.meshes and preserves the uploaded BVH and anchor across reuseBvh refreshes (#14770)', async () => {
    const { computer, ctx, uploads, mesh } = fixture(2_600_000);
    // Simulate a reopened OPFS scene whose flat meshes are not in Scene.forEachMeshData.
    ctx.scene = { forEachMeshData: () => {} } as unknown as DeviationComputeContext['scene'];
    try {
      const first = await computer.compute({ meshes: [mesh as unknown as import('@ifc-lite/geometry').MeshData] }, ctx);
      assert.equal(first.bvhTriangles, 1);
      assert.ok(Math.abs(first.bounds!.min[0] - mesh.origin[0]) < 1e-6);

      uploads.length = 0;
      const refreshed = await computer.compute({ reuseBvh: true }, ctx);
      assert.equal(refreshed.bvhTriangles, 1, 'reuseBvh keeps the BVH built from explicit meshes');
      assert.equal(uploads.filter((data) => data.length === 12).length, 0, 'reuseBvh does not rebuild the BVH');
      assert.deepEqual(refreshed.bounds, first.bounds, 'reuseBvh preserves the map-scale anchor');
      const uniforms = uploads.filter((data) => data.length === 20);
      assert.equal(uniforms.length, 2);
      assert.ok(Math.abs(uniforms[0][12] - 0.01) < 1e-4, 'reused dispatch keeps the anchored relative translation');
    } finally { computer.destroy(); }
  });

  it('rebuilds the BVH when a wall is remeshed keeping vertex 0, origin, IDs and lengths but moving its opposite end (#14770)', async () => {
    const { computer, ctx, uploads, mesh } = fixture(0);
    ctx.scene = { forEachMeshData: () => {} } as unknown as DeviationComputeContext['scene'];
    try {
      const first = await computer.compute({ meshes: [mesh as unknown as import('@ifc-lite/geometry').MeshData] }, ctx);
      assert.equal(first.bounds!.max[1], 1);

      // Keep vertex 0 (positions[0..2]), origin, expressId, modelIndex and buffer lengths identical;
      // move vertex 2 (opposite end of the wall) from y=1 to y=9.
      const remeshed = {
        ...mesh,
        positions: new Float32Array(mesh.positions),
        indices: new Uint32Array(mesh.indices),
      };
      remeshed.positions[7] = 9;
      uploads.length = 0;
      const second = await computer.compute({ meshes: [remeshed as unknown as import('@ifc-lite/geometry').MeshData] }, ctx);
      assert.ok(uploads.filter((data) => data.length === 12).length > 0, 'moving a non-zero vertex invalidates the fingerprint and rebuilds the BVH');
      assert.equal(second.bounds!.max[1], 9, 'rebuilt BVH reports the remeshed wall bounds');
    } finally { computer.destroy(); }
  });
});
