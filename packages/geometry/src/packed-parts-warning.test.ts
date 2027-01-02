/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16104: an application that reads only `event.meshes` lost every packed part
 * without a message. Loads run through the real pool behind the public calls,
 * from a stand-in worker that posts what a geometry worker posts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type MeshData, type StreamingGeometryEvent } from './index.js';
import type { GeometryWorkerRequest } from './geometry-worker-protocol.js';
import { encodeInstancedShard } from './packed-instanced-encoder.js';

interface Batch { meshes: MeshData[]; instancedShards?: ArrayBuffer[]; instancedOccurrences?: number; gpuParametricItems?: number; gpuParametricBlobs?: ArrayBuffer[] }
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

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const mesh = (expressId: number): MeshData => ({
  expressId, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9).fill(1),
  indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
});
const ordinary = (...ids: number[]): Batch => ({ meshes: ids.map(mesh) });
const packed = (parts: number, ...ids: number[]): Batch => ({
  meshes: ids.map(mesh),
  instancedShards: [encodeInstancedShard(
    [{ positions: mesh(1).positions, normals: mesh(1).normals, indices: mesh(1).indices, origin: [0, 0, 0] }],
    Array.from({ length: parts }, (_, i) => ({
      templateIndex: 0, entityId: 100 + i, color: [1, 1, 1, 1] as const, transform: IDENTITY,
    })),
  )],
  instancedOccurrences: parts,
});

type Consume = (events: AsyncGenerator<StreamingGeometryEvent>) => Promise<void>;
async function load(input: Batch[], consume: Consume, signal?: AbortSignal) {
  batches = input;
  const processor = new GeometryProcessor({ workerFactory: () => new PoolWorker(), workerWasm: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0) });
  try {
    await consume(processor.processAdaptive(new TextEncoder().encode('#1=IFCWALL();'.padEnd(64 * 1024)), { sizeThreshold: 0, workerCountOverride: 1, signal }));
  } finally {
    processor.dispose();
  }
}
/** What the three outside viewers did: draw `event.meshes` and nothing else. */
const readMeshesOnly: Consume = async (events) => { for await (const event of events) if (event.type === 'batch') void event.meshes.length; };
const keepAll = (into: StreamingGeometryEvent[]): Consume => async (events) => { for await (const event of events) into.push(event); };

let warn: ReturnType<typeof vi.spyOn>;
const warnings = () => {
  vi.runAllTimers();
  return warn.mock.calls.map(([text]: unknown[]) => String(text)).filter((text: string) => text.includes('instancedShards'));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 4 });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('packed parts nobody takes (#16104)', () => {
  it('says once how many parts came packed and names both ways out', async () => {
    await load([packed(8, 1, 2), ordinary(3), packed(12)], readMeshesOnly);
    const said = warnings();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/\b20 repeated part/);
    expect(said[0]).toContain('enableInstancing: false');
    expect(said[0]).toContain('decodeInstancedShard');
  });

  it('warns when the whole model came packed', async () => {
    await load([packed(9)], readMeshesOnly);
    expect(warnings()).toHaveLength(1);
  });

  it('warns a consumer that stops at `complete`', async () => {
    await load([packed(8)], async (events) => { for await (const event of events) if (event.type === 'complete') break; });
    expect(warnings()).toHaveLength(1);
  });

  it('warns again for the next load', async () => {
    await load([packed(8)], readMeshesOnly);
    await load([packed(8)], readMeshesOnly);
    expect(warnings()).toHaveLength(2);
  });

  it('does not count parametric items as packed parts', async () => {
    await load([{ ...packed(8), gpuParametricItems: 5, gpuParametricBlobs: [new ArrayBuffer(0)] }], readMeshesOnly);
    expect(warnings()[0]).toMatch(/\b8 repeated part/);
  });

  it('is silent when every part is an ordinary mesh', async () => {
    await load([ordinary(1, 2), ordinary(3)], readMeshesOnly);
    expect(warnings()).toEqual([]);
  });

  it('is silent for a consumer that takes them as they come', async () => {
    let shards = 0;
    await load([packed(8, 1), packed(8)], async (events) => {
      for await (const event of events) if (event.type === 'batch') shards += event.instancedShards?.length ?? 0;
    });
    expect(shards).toBe(2);
    expect(warnings()).toEqual([]);
  });

  it('is silent for a consumer that keeps the events and takes them after the load and its dispose()', async () => {
    const kept: StreamingGeometryEvent[] = [];
    await load([packed(8)], keepAll(kept));
    vi.advanceTimersByTime(500);
    const batch = kept.find((event) => event.type === 'batch');
    expect(batch?.type === 'batch' && batch.instancedShards?.length).toBe(1);
    expect(warnings()).toEqual([]);
  });

  it('is silent when the events are posted on, as the viewer\'s small-file worker does', async () => {
    const posted: StreamingGeometryEvent[] = [];
    await load([packed(8)], async (events) => { for await (const event of events) if (event.type === 'batch') posted.push(structuredClone(event)); });
    expect(posted[0]).toMatchObject({ instancedShards: [expect.any(ArrayBuffer)] });
    expect(warnings()).toEqual([]);
  });

  it('is silent for a load that was aborted or left before its end', async () => {
    const controller = new AbortController();
    await load([packed(8), packed(8)], async (events) => { for await (const event of events) if (event.type === 'batch') controller.abort(); }, controller.signal);
    await load([packed(8), packed(8)], async (events) => { for await (const event of events) if (event.type === 'batch') break; });
    expect(warnings()).toEqual([]);
  });

  it('does not keep a Node process waiting', async () => {
    const started = vi.spyOn(globalThis, 'setTimeout');
    await load([packed(8)], readMeshesOnly);
    // The last timer of the load is the notice; the fakes carry Node's `hasRef`.
    const notice: unknown = started.mock.results.at(-1)?.value;
    expect(notice).toHaveProperty('hasRef');
    expect((notice as { hasRef(): boolean }).hasRef()).toBe(false);
  });

  it.each([['frozen', Object.freeze], ['sealed', Object.seal]])('can be read from a %s event, also by copying it', async (_name, close) => {
    const kept: StreamingGeometryEvent[] = [];
    await load([packed(8)], keepAll(kept));
    const batch = kept.find((event) => event.type === 'batch');
    if (batch?.type !== 'batch') throw new Error('no batch');
    close(batch);
    const { instancedShards } = batch;
    expect(instancedShards).toHaveLength(1);
    expect(batch.instancedShards).toBe(instancedShards);
    expect({ ...batch }.instancedShards).toBe(instancedShards);
    expect(structuredClone(batch)).toMatchObject({ instancedShards: [expect.any(ArrayBuffer)] });
    if (Object.isFrozen(batch)) expect(() => { batch.instancedShards = undefined; }).toThrow(TypeError);
    expect(warnings()).toEqual([]);
  });

  it('leaves an ordinary field that can be read twice, released and listed', async () => {
    const kept: StreamingGeometryEvent[] = [];
    await load([packed(8)], keepAll(kept));
    const batch = kept.find((event) => event.type === 'batch');
    if (batch?.type !== 'batch') throw new Error('no batch');
    expect(Object.keys(batch)).toContain('instancedShards');
    expect(batch.instancedShards).toBe(batch.instancedShards);
    batch.instancedShards = undefined;
    expect(batch.instancedShards).toBeUndefined();
  });
});
