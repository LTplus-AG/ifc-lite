/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `Renderer.loadGeometry` and `Renderer.addMeshes` emit one `console.warn`
 * per refused call stating how many shapes were not drawn, why, and pointing
 * to the returned `GpuUploadOutcome`, while keeping the returned value exact
 * and staying silent when everything draws cleanly.
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import type { RenderPipeline } from './pipeline.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
};

function triangle(expressId: number): MeshData {
  return {
    expressId,
    modelIndex: 0,
    color: [0.8, 0.8, 0.8, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

function makeRenderer(onCreateBuffer?: () => void) {
  const renderer = new Renderer({
    width: 256,
    height: 256,
    getBoundingClientRect: () => ({ width: 256, height: 256 }),
  } as unknown as HTMLCanvasElement);
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: ({ size }: GPUBufferDescriptor) => {
      onCreateBuffer?.();
      return { size, destroy() {} };
    },
    createBindGroup: () => ({}),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
  const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
  const internals = renderer as unknown as {
    device: {
      isInitialized(): boolean;
      getDevice(): GPUDevice;
      onDeviceLost(): void;
      init(): Promise<void>;
      destroy(): void;
    };
    pipeline: RenderPipeline;
    handleDeviceLost: (info: { message: string; reason: string }) => void;
  };
  internals.device = {
    isInitialized: () => true,
    getDevice: () => device,
    onDeviceLost: () => undefined,
    init: async () => { throw new Error('no WebGPU in node'); },
    destroy: () => undefined,
  };
  internals.pipeline = pipeline;
  return {
    renderer,
    lose: () => {
      const warn = mock.method(console, 'warn', () => undefined);
      const error = mock.method(console, 'error', () => undefined);
      try {
        internals.handleDeviceLost({ message: 'driver reset', reason: 'unknown' });
      } finally {
        warn.mock.restore();
        error.mock.restore();
      }
    },
  };
}

function captureRefusedWarnings(run: () => void): string[] {
  const warnings: string[] = [];
  const warnMock = mock.method(console, 'warn', (...args: unknown[]) => {
    const first = typeof args[0] === 'string' ? args[0] : '';
    if (first.startsWith('[Renderer] loadGeometry:') || first.startsWith('[Renderer] addMeshes:')) {
      warnings.push(first);
    }
  });
  const errorMock = mock.method(console, 'error', () => undefined);
  try {
    run();
  } finally {
    warnMock.mock.restore();
    errorMock.mock.restore();
  }
  return warnings;
}

describe('Renderer refused upload warnings', () => {
  it('stays silent when loadGeometry and addMeshes succeed', () => {
    const h = makeRenderer();
    const warnings = captureRefusedWarnings(() => {
      assert.deepStrictEqual(h.renderer.loadGeometry([triangle(1), triangle(2)]), { ok: true, value: undefined });
      assert.deepStrictEqual(h.renderer.addMeshes([triangle(3)], true), { ok: true, value: undefined });
    });
    assert.deepStrictEqual(warnings, []);
  });

  it('warns once per call on device-lost with count, reason, and outcome pointer', () => {
    const h = makeRenderer();
    h.lose();

    const loadWarnings = captureRefusedWarnings(() => {
      const outcome = h.renderer.loadGeometry([triangle(1), triangle(2), triangle(3)]);
      assert.deepStrictEqual(outcome, { ok: false, reason: 'device-lost' });
    });
    assert.equal(loadWarnings.length, 1);
    assert.match(loadWarnings[0], /loadGeometry: 3 shapes were not drawn because the GPU device is lost; check the returned GpuUploadOutcome/);

    const addWarnings = captureRefusedWarnings(() => {
      const single = h.renderer.addMeshes([triangle(4)], true);
      const batch = h.renderer.addMeshes([triangle(5), triangle(6)], true);
      assert.deepStrictEqual(single, { ok: false, reason: 'device-lost' });
      assert.deepStrictEqual(batch, { ok: false, reason: 'device-lost' });
    });
    assert.equal(addWarnings.length, 2, 'one warning per refused streamed call, not per shape');
    assert.match(addWarnings[0], /addMeshes: 1 shape was not drawn because the GPU device is lost; check the returned GpuUploadOutcome/);
    assert.match(addWarnings[1], /addMeshes: 2 shapes were not drawn because the GPU device is lost; check the returned GpuUploadOutcome/);
  });

  it('warns once per call when a GPU upload throws', () => {
    const boom = new RangeError('Array buffer allocation failed');
    const h = makeRenderer(() => { throw boom; });

    const loadWarnings = captureRefusedWarnings(() => {
      const outcome = h.renderer.loadGeometry([triangle(1), triangle(2)]);
      assert.deepStrictEqual(outcome, { ok: false, reason: 'error', error: boom, deviceLostAtTime: false });
    });
    assert.equal(loadWarnings.length, 1);
    assert.match(loadWarnings[0], /loadGeometry: 2 shapes were not drawn because the GPU upload failed \(Array buffer allocation failed\); check the returned GpuUploadOutcome/);

    const domBoom = new DOMException('invalid state', 'InvalidStateError');
    const hLoss = makeRenderer(() => { throw domBoom; });
    const lossWarnings = captureRefusedWarnings(() => {
      const outcome = hLoss.renderer.addMeshes([triangle(7), triangle(8)], true);
      assert.strictEqual(outcome.ok, false);
      if (!outcome.ok && outcome.reason === 'error') {
        assert.strictEqual(outcome.error, domBoom);
        assert.strictEqual(outcome.deviceLostAtTime, true);
      } else {
        assert.fail('expected error outcome');
      }
    });
    assert.equal(lossWarnings.length, 1);
    assert.match(lossWarnings[0], /addMeshes: 2 shapes were not drawn because the GPU device was lost during upload \(invalid state\); check the returned GpuUploadOutcome/);
  });
});
