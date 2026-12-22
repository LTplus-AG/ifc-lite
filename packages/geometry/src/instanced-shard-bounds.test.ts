/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14443: an element drawn only as GPU instances never becomes a flat mesh, so
 * the model's bounds left it out. Batches run through the real pool here, from
 * a stand-in worker that posts what a geometry worker posts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type MeshData } from './index.js';
import type { GeometryWorkerRequest } from './geometry-worker-protocol.js';
import { encodeInstancedShard } from './packed-instanced-encoder.js';

interface Batch { meshes: MeshData[]; instancedShards?: ArrayBuffer[]; instancedOccurrences?: number }
let batches: Batch[] = [];

class PoolWorker extends EventTarget implements Worker {
  onmessage: Worker['onmessage'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  onerror: Worker['onerror'] = null;
  terminate = vi.fn();

  postMessage(message: GeometryWorkerRequest) {
    const reply = (value: unknown) => this.onmessage?.(new MessageEvent('message', { data: value }));
    if (message.type === 'prepass-streaming') {
      queueMicrotask(() => {
        const emit = (event: object) => reply({ type: 'prepass-stream', event });
        emit({ type: 'meta', rtcOffset: new Float64Array(3), needsShift: false, unitScale: 1 });
        emit({ type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(13) });
        emit({ type: 'styles', styleIds: new Uint32Array(), styleColors: new Uint8Array(),
          voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array() });
        emit({ type: 'jobs', jobs: Uint32Array.of(1, 0, 13) });
        emit({ type: 'complete', totalJobs: 1 });
      });
    }
    if (message.type === 'stream-end') {
      queueMicrotask(() => {
        for (const batch of batches) reply({ type: 'batch', ...batch });
        reply({ type: 'complete', totalMeshes: batches.length });
      });
    }
  }
}

async function loadBounds(input: Batch[]) {
  batches = input;
  const processor = new GeometryProcessor({ workerFactory: () => new PoolWorker(), workerWasm: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0) });
  try {
    const source = new TextEncoder().encode('#1=IFCWALL();');
    for await (const event of processor.processAdaptive(source, { sizeThreshold: 0, workerCountOverride: 1 })) {
      if (event.type === 'complete') return event.coordinateInfo.shiftedBounds;
    }
    throw new Error('the load did not complete');
  } finally {
    processor.dispose();
  }
}

/** The unit box from (0,0,0) to (1,1,1), Y-up. */
const flat = (): Batch => ({
  meshes: [{
    expressId: 1, positions: new Float32Array([0, 0, 0, 1, 1, 1, 0, 1, 0]), normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
  }],
});

/** A shard placing one triangle at each transform (row-major, IFC Z-up). */
const shard = (...transforms: number[][]): Batch => ({
  meshes: [],
  instancedOccurrences: transforms.length,
  instancedShards: [encodeInstancedShard(
    [{ positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0]), normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]), origin: [10, 0, 0] }],
    transforms.map((transform, i) => ({ templateIndex: 0, entityId: 10 + i, color: [1, 1, 1, 1] as const, transform })),
  )],
});
const at = (x: number, y: number, z: number) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

beforeEach(() => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 4 });
  vi.stubGlobal('SharedArrayBuffer', undefined);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('bounds of GPU-instanced occurrences (#14443)', () => {
  // Template x 10..12, y 0..1, z 0; moved by (100, 20, 30) and swapped to Y-up.
  const expected = { min: { x: 0, y: 0, z: -21 }, max: { x: 112, y: 30, z: 1 } };

  it('counts an instance outside all flat geometry, in either batch order', async () => {
    expect(await loadBounds([flat(), shard(at(100, 20, 30))])).toEqual(expected);
    expect(await loadBounds([shard(at(100, 20, 30)), flat()])).toEqual(expected);
  });

  it('counts every occurrence of a model without any flat mesh', async () => {
    expect(await loadBounds([shard(at(0, 0, 0), at(-50, 0, 5))])).toEqual({
      min: { x: -40, y: 0, z: -1 }, max: { x: 12, y: 5, z: 0 },
    });
  });

  it('measures a turned instance by its vertices, not by its turned box', async () => {
    // 45 degrees about IFC Z: the box corner (12, 1) would reach y = 13 * cos 45.
    const c = Math.fround(Math.SQRT1_2);
    const bounds = await loadBounds([shard([c, -c, 0, 0, c, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])]);
    expect(bounds.max.x).toBeCloseTo(12 * c, 5);
    expect(bounds.min.z).toBeCloseTo(-12 * c, 5);
  });

  it('leaves out an occurrence placed at a garbage position', async () => {
    const bounds = await loadBounds([flat(), shard(at(1e30, 0, 0), at(Number.NaN, 0, 0))]);
    expect(bounds.max).toEqual({ x: 1, y: 1, z: 1 });
  });

  it('keeps the rest of the load when a shard cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken: Batch = { meshes: [], instancedOccurrences: 1, instancedShards: [new ArrayBuffer(7)] };
    expect(await loadBounds([broken, flat(), shard(at(100, 20, 30))])).toEqual(expected);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unreadable instanced shard'), expect.any(Error));
  });
});
