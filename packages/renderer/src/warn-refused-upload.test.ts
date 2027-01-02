/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `Renderer.loadGeometry` and `Renderer.addMeshes` emit one `console.warn`
 * per refused call naming the size of the call, why it failed, and pointing
 * to the returned `GpuUploadOutcome`, while preserving the returned outcome
 * (for any thrown value) and emitting no warnings when everything draws cleanly.
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import type { RenderPipeline } from './pipeline.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
};

function triangle(expressId: number, color: [number, number, number, number] = [0.8, 0.8, 0.8, 1]): MeshData {
  return {
    expressId,
    modelIndex: 0,
    color,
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

/** Captures every `console.warn` emitted during `run`, without filtering by prefix. */
function captureWarnings(run: () => void): string[] {
  const warnings: string[] = [];
  const warnMock = mock.method(console, 'warn', (...args: unknown[]) => {
    warnings.push(args.map((arg) => (typeof arg === 'string' ? arg : String(arg))).join(' '));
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
  it('emits no warnings when loadGeometry and addMeshes succeed', () => {
    const h = makeRenderer();
    const warnings = captureWarnings(() => {
      assert.deepStrictEqual(h.renderer.loadGeometry([triangle(1), triangle(2)]), { ok: true, value: undefined });
      assert.deepStrictEqual(h.renderer.addMeshes([triangle(3)], true), { ok: true, value: undefined });
    });
    assert.deepStrictEqual(warnings, []);
  });

  it('warns once per call on device-lost with call size, reason, and outcome pointer', () => {
    const h = makeRenderer();
    h.lose();

    const loadWarnings = captureWarnings(() => {
      const outcome = h.renderer.loadGeometry([triangle(1), triangle(2), triangle(3)]);
      assert.deepStrictEqual(outcome, { ok: false, reason: 'device-lost' });
    });
    assert.equal(loadWarnings.length, 1);
    assert.match(loadWarnings[0], /loadGeometry \(3 shapes\): GPU upload skipped because the GPU device is lost; check the returned GpuUploadOutcome/);

    const addWarnings = captureWarnings(() => {
      const single = h.renderer.addMeshes([triangle(4)], true);
      const batch = h.renderer.addMeshes([triangle(5), triangle(6)], true);
      assert.deepStrictEqual(single, { ok: false, reason: 'device-lost' });
      assert.deepStrictEqual(batch, { ok: false, reason: 'device-lost' });
    });
    assert.equal(addWarnings.length, 2, 'one warning per refused streamed call, not per shape');
    assert.match(addWarnings[0], /addMeshes \(1 shape\): GPU upload skipped because the GPU device is lost; check the returned GpuUploadOutcome/);
    assert.match(addWarnings[1], /addMeshes \(2 shapes\): GPU upload skipped because the GPU device is lost; check the returned GpuUploadOutcome/);
  });

  it('emits one combined warning on synchronous device loss while still latching loss and notifying listeners', () => {
    const domBoom = new DOMException('invalid state', 'InvalidStateError');
    const h = makeRenderer(() => { throw domBoom; });
    const lostEvents: Array<{ message: string; reason: string }> = [];
    h.renderer.onDeviceLost((info) => { lostEvents.push(info); });

    const warnings = captureWarnings(() => {
      const outcome = h.renderer.addMeshes([triangle(7), triangle(8)], true);
      assert.strictEqual(outcome.ok, false);
      if (!outcome.ok && outcome.reason === 'error') {
        assert.strictEqual(outcome.error, domBoom);
        assert.strictEqual(outcome.deviceLostAtTime, true);
      } else {
        assert.fail('expected error outcome');
      }
    });

    assert.equal(warnings.length, 1, 'synchronous device loss must emit one combined warning, not two');
    assert.match(
      warnings[0],
      /addMeshes \(2 shapes\): GPU upload failed because the GPU device was lost during upload \(invalid state\) — halting rendering until re-init; check the returned GpuUploadOutcome/,
    );
    assert.strictEqual(h.renderer.isDeviceLost(), true);
    assert.deepStrictEqual(lostEvents, [{ message: 'invalid state', reason: 'gpu-upload-exception' }]);
  });

  it('counts the shapes of the call even when a device-lost listener empties the array', () => {
    for (const method of ['loadGeometry', 'addMeshes'] as const) {
      const h = makeRenderer(() => { throw new DOMException('invalid state', 'InvalidStateError'); });
      const batch = [triangle(1), triangle(2)];
      h.renderer.onDeviceLost(() => { batch.length = 0; });
      const warnings = captureWarnings(() => {
        if (method === 'loadGeometry') h.renderer.loadGeometry(batch);
        else h.renderer.addMeshes(batch, true);
      });
      assert.equal(batch.length, 0);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], new RegExp(`${method} \\(2 shapes\\)`));
    }
  });

  it('retains the exact outcome when the upload throws an unstringifiable value like Object.create(null)', () => {
    const nullProto = Object.create(null) as unknown;
    const hNull = makeRenderer(() => { throw nullProto; });
    const nullWarnings = captureWarnings(() => {
      const outcome = hNull.renderer.loadGeometry([triangle(1), triangle(2)]);
      assert.strictEqual(outcome.ok, false);
      if (!outcome.ok && outcome.reason === 'error') {
        assert.strictEqual(outcome.error, nullProto);
        assert.strictEqual(outcome.deviceLostAtTime, false);
      } else {
        assert.fail('expected error outcome');
      }
    });
    assert.equal(nullWarnings.length, 1);
    assert.match(nullWarnings[0], /loadGeometry \(2 shapes\): GPU upload failed; check the returned GpuUploadOutcome/);

    const throwingToString = { toString() { throw new Error('cannot stringify'); } };
    const hThrow = makeRenderer(() => { throw throwingToString; });
    const throwWarnings = captureWarnings(() => {
      const outcome = hThrow.renderer.addMeshes([triangle(3)], true);
      assert.strictEqual(outcome.ok, false);
      if (!outcome.ok && outcome.reason === 'error') {
        assert.strictEqual(outcome.error, throwingToString);
        assert.strictEqual(outcome.deviceLostAtTime, false);
      } else {
        assert.fail('expected error outcome');
      }
    });
    assert.equal(throwWarnings.length, 1);
    assert.match(throwWarnings[0], /addMeshes \(1 shape\): GPU upload failed; check the returned GpuUploadOutcome/);
  });

  it('names call size and failure reason without claiming all shapes were undrawn when a second streaming color group fails', () => {
    const boom = new RangeError('Array buffer allocation failed');
    // Throw as soon as the first streaming color group has been published to the scene.
    let h!: ReturnType<typeof makeRenderer>;
    h = makeRenderer(() => {
      if (h.renderer.getScene().getBatchedMeshes().length > 0) throw boom;
    });
    const red = triangle(10, [1, 0, 0, 1]);
    const blue = triangle(11, [0, 0, 1, 1]);

    const warnings = captureWarnings(() => {
      const outcome = h.renderer.addMeshes([red, blue], true);
      assert.deepStrictEqual(outcome, { ok: false, reason: 'error', error: boom, deviceLostAtTime: false });
    });

    assert.equal(warnings.length, 1);
    assert.ok(h.renderer.getScene().getBatchedMeshes().length > 0, 'first streaming color group remains published in scene');
    assert.match(warnings[0], /addMeshes \(2 shapes\): GPU upload failed \(Array buffer allocation failed\); check the returned GpuUploadOutcome/);
    assert.doesNotMatch(warnings[0], /were not drawn/);
  });
});
