/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedGpuParametricBucket, GpuDispatchHandle } from '@ifc-lite/renderer/gpu-tessellation';
import { chunkByByteBudget, dispatchColorBucket, resolveDispatchLimits } from './gpu-parametric-dispatch.js';

describe('gpu-parametric-dispatch', () => {
  it('chunks large swept disks by storage byte budget rather than fixed item count', () => {
    const limits = resolveDispatchLimits({ limits: { maxStorageBufferBindingSize: 1_000_000 } } as unknown as GPUDevice);
    assert.equal(limits.maxStorageBytes, 750_000);
    // 10 items of 300 KB each -> max 2 items per 750 KB chunk -> 5 chunks
    const items = Array.from({ length: 10 }, (_, i) => i);
    const chunks = chunkByByteBudget(items, () => 300_000, limits);
    assert.equal(chunks.length, 5);
    assert.deepEqual(chunks.map((c) => c.length), [2, 2, 2, 2, 2]);
  });

  it('binary-splits oversized packed slices and isolates per-kind dispatch errors', () => {
    const fakeHandle = (tag: string): GpuDispatchHandle => ({
      result: {
        vertexBuffer: { destroy() {} } as unknown as GPUBuffer,
        indexBuffer: { destroy() {} } as unknown as GPUBuffer,
        vertexCount: 3,
        indexCount: 3,
        spans: [{ entityId: 1, inputIndex: 0, vertexOffset: 0, vertexCount: 3, indexOffset: 0, indexCount: 3, boundsMin: [0, 0, 0], boundsMax: [1, 1, 1] }],
        fallbackIndices: [],
        destroy() {},
      },
      fallbackBuffer: null,
      ready: Promise.resolve(null),
      tag,
    } as unknown as GpuDispatchHandle);

    const bucket: DecodedGpuParametricBucket = {
      colorKey: '255_255_255_255',
      color: [1, 1, 1, 1],
      parametric: Array.from({ length: 4 }, (_, i) => ({
        entityId: i + 1,
        kind: 0,
        depth: 1,
        params: [1, 1, 0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number, number, number],
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
      })),
      arbitrary: [{
        entityId: 99,
        outer: [0, 0, 1, 0, 1, 1, 0, 1],
        depth: 1,
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      }],
      sweptDisk: [],
      revolved: [],
      surfaceSweep: [],
    };

    const paramSizes: number[] = [];
    const { handles, fallbackEntityIds } = dispatchColorBucket(
      bucket,
      {
        packParametricExtrusions: (slice) => ({
          count: slice.length,
          totalVertices: slice.length * 1000, // 4*1000*28 = 112KB > 60KB limit -> splits into 2+2 (56KB each <= 60KB)
          totalIndices: slice.length * 1000,
          fallbackIndices: [],
        } as never),
        packArbitraryExtrusions: (slice) => ({
          count: slice.length,
          totalVertices: 10,
          totalIndices: 12,
          fallbackIndices: [],
        } as never),
        packSweptDisks: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
        packRevolvedSolids: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
        packSurfaceCurveSweeps: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
      },
      {
        dispatchParametricExtrusions: (p) => {
          paramSizes.push(p.count);
          return fakeHandle('param');
        },
        dispatchArbitraryExtrusions: () => {
          throw new Error('simulated arbitrary dispatch failure');
        },
        dispatchSweptDisks: () => fakeHandle('disk'),
        dispatchRevolvedSolids: () => fakeHandle('rev'),
        dispatchSurfaceCurveSweeps: () => fakeHandle('surf'),
      },
      { maxStorageBytes: 60_000, maxItems: 100 },
    );

    assert.deepEqual(paramSizes, [2, 2], '4-item batch exceeding byte budget binary-splits into [2, 2]');
    assert.equal(handles.length, 2, 'arbitrary failure must not discard parametric handles in same color bucket');
    assert.deepEqual(fallbackEntityIds, [99], 'single-item dispatch throw reports rejected entityId for CPU fallback');
  });

  it('reports packer-rejected entityIds in fallbackEntityIds when count is 0 (#13182)', () => {
    const bucket: DecodedGpuParametricBucket = {
      colorKey: '255_255_255_255',
      color: [1, 1, 1, 1],
      parametric: [{
        entityId: 42,
        kind: 0,
        depth: 1,
        params: [1, 1, 0, 0, 0, 0, 0, 0],
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      }],
      arbitrary: [],
      sweptDisk: [],
      revolved: [],
      surfaceSweep: [],
    };
    let dispatched = 0;
    const result = dispatchColorBucket(
      bucket,
      {
        packParametricExtrusions: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [0] } as never),
        packArbitraryExtrusions: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
        packSweptDisks: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
        packRevolvedSolids: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
        packSurfaceCurveSweeps: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
      },
      {
        dispatchParametricExtrusions: () => { dispatched++; throw new Error('must not dispatch'); },
        dispatchArbitraryExtrusions: () => { throw new Error('unused'); },
        dispatchSweptDisks: () => { throw new Error('unused'); },
        dispatchRevolvedSolids: () => { throw new Error('unused'); },
        dispatchSurfaceCurveSweeps: () => { throw new Error('unused'); },
      },
      { maxStorageBytes: 60_000, maxItems: 100 },
    );
    assert.equal(dispatched, 0);
    assert.deepEqual(result.handles, []);
    assert.deepEqual(result.fallbackEntityIds, [42], 'packer rejection surfaces entityId rather than reading as success');
  });

  it('falls back only the failing half when a split chunk dispatches half 1 and half 2 throws in pack (#13182)', () => {
    const fakeHandle = (): GpuDispatchHandle => ({
      result: {
        vertexBuffer: { destroy() {} } as unknown as GPUBuffer,
        indexBuffer: { destroy() {} } as unknown as GPUBuffer,
        vertexCount: 3,
        indexCount: 3,
        spans: [],
        fallbackIndices: [],
        gpuTimeMs: null,
        destroy() {},
      },
      fallbackBuffer: null,
      ready: Promise.resolve(null),
      gpuTimePromise: Promise.resolve(null),
    });
    const bucket: DecodedGpuParametricBucket = {
      colorKey: '255_255_255_255',
      color: [1, 1, 1, 1],
      parametric: [1, 2, 3, 4].map((entityId) => ({
        entityId,
        kind: 0,
        depth: 1,
        params: [1, 1, 0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number, number, number],
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
      })),
      arbitrary: [],
      sweptDisk: [],
      revolved: [],
      surfaceSweep: [],
    };
    const result = dispatchColorBucket(
      bucket,
      {
        packParametricExtrusions: (slice) => {
          if (slice.length === 4) {
            return { count: 4, totalVertices: 4000, totalIndices: 4000, fallbackIndices: [] } as never;
          }
          if (slice[0]!.entityId === 3) {
            throw new Error('simulated pack failure on second half');
          }
          return { count: slice.length, totalVertices: 10, totalIndices: 12, fallbackIndices: [] } as never;
        },
        packArbitraryExtrusions: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
        packSweptDisks: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
        packRevolvedSolids: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
        packSurfaceCurveSweeps: () => ({ count: 0, totalVertices: 0, totalIndices: 0, fallbackIndices: [] } as never),
      },
      {
        dispatchParametricExtrusions: () => fakeHandle(),
        dispatchArbitraryExtrusions: () => fakeHandle(),
        dispatchSweptDisks: () => fakeHandle(),
        dispatchRevolvedSolids: () => fakeHandle(),
        dispatchSurfaceCurveSweeps: () => fakeHandle(),
      },
      { maxStorageBytes: 60_000, maxItems: 100 },
    );

    assert.equal(result.handles.length, 1, 'first split half stays dispatched on GPU');
    assert.deepEqual(result.handleEntityIds, [[1, 2]]);
    assert.deepEqual(result.fallbackEntityIds, [3, 4], 'already-dispatched first half must never be sent to CPU fallback');
  });
});
