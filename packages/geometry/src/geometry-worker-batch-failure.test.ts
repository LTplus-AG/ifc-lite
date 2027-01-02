/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the geometry worker posts when a batch fails: a retried batch is posted
 * once (#15634), and a sparse source that cannot be read fails the load instead
 * of ending it as an empty success (#15635).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeshData } from './types.js';
import { unpackBatchMeshes } from './worker-batch-meshes.js';

const wasm = vi.hoisted(() => {
  const partitioned = vi.fn();
  /** Records a run reports as missed, given its number of jobs. */
  const control = { misses: (_jobs: number): number[] => [] };
  class MockIfcAPI {
    private lastJobs = 0;
    private readonly installed = new Set<number>();
    processGeometryBatchPartitioned(_data: Uint8Array, jobs: Uint32Array) { return partitioned(jobs); }
    processGeometryBatchPartitionedSparse(jobs: Uint32Array) { this.lastJobs = jobs.length / 3; return partitioned(jobs); }
    sparseBegin() {}
    sparseSetInverseEdges() {}
    sparseExpand(ids: Uint32Array) { return ids.filter((id) => !this.installed.has(id)); }
    sparseInstall(spans: Uint32Array) { for (let i = 0; i < spans.length; i += 3) this.installed.add(spans[i]); }
    sparseMarkAbsent(ids: Uint32Array) { ids.forEach((id) => this.installed.add(id)); }
    sparseTakeMisses() { return Uint32Array.from(control.misses(this.lastJobs)); }
    sparseStats() { return Float64Array.of(0); }
    sparseInvalidateDerived() {}
    sparseReset() {}
    sparseEnd() {}
    free() {}
  }
  return { partitioned, control, MockIfcAPI };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null, default: async () => undefined, initSync: () => undefined,
  setGeometryProgressCallback: () => undefined, IfcAPI: wasm.MockIfcAPI,
}));

type Posted = { type: string; message?: string; totalMeshes?: number };
const posted: Posted[] = [];
const saved: Record<string, unknown> = {};
let importCounter = 0;

async function send(data: unknown): Promise<void> {
  (self as unknown as Worker).onmessage!({ data } as MessageEvent);
  // A macrotask boundary drains every queued microtask the handler chained.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const SOURCE = '#1=A();#2=B();#3=C();';

async function startLoad(): Promise<void> {
  const sharedBuffer = new SharedArrayBuffer(SOURCE.length);
  new Uint8Array(sharedBuffer).set(new TextEncoder().encode(SOURCE));
  await send({ type: 'init', wasmModule: {} as WebAssembly.Module });
  await send({
    type: 'stream-start', sharedBuffer, unitScale: 1, rtcX: 0, rtcY: 0, rtcZ: 0, needsShift: false,
    voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
    styleIds: new Uint32Array(), styleColors: new Uint8Array(),
  });
}

/** `starts` are the file offsets of #1, #2 and #3. */
async function startSparseLoad(starts = [0, 7, 14]): Promise<void> {
  await startLoad();
  const sharedBuffer = new SharedArrayBuffer(SOURCE.length);
  await send({
    type: 'set-sparse-source', sharedBuffer, preamble: Uint8Array.of(1), budgetBytes: 1024 * 1024,
    inverseTargets: new Uint32Array(), inverseReferrers: new Uint32Array(),
    indexIds: Uint32Array.of(1, 2, 3), indexStarts: Uint32Array.from(starts), indexLengths: Uint32Array.of(7, 7, 7),
  });
}

const chunk = (...ids: number[]) => send({ type: 'stream-chunk', jobsFlat: Uint32Array.from(ids.flatMap((id) => [id, 0, 7])) });

const errors = () => posted.filter(({ type }) => type === 'error').map(({ message }) => message);
const complete = () => posted.find(({ type }) => type === 'complete');
const postedMeshes = () => posted.filter(({ type }) => type === 'batch')
  .flatMap((message) => unpackBatchMeshes(message as unknown as { meshes: MeshData[] }).map(({ expressId }) => expressId));

/** The output of a batch over `jobs`: #10 is a flat mesh, every other element one instanced occurrence. */
function output(jobs: Uint32Array, takeShard?: () => Uint8Array) {
  const ids = Array.from({ length: jobs.length / 3 }, (_, i) => jobs[i * 3]);
  const instanced = ids.filter((id) => id !== 10).length;
  return {
    takeMeshes: () => !ids.includes(10) ? undefined : {
      length: 1, geometryHashCount: 0, free: () => undefined,
      takeMesh: () => ({
        expressId: 10, ifcType: 'IfcWindow', free: () => undefined, positions: new Float32Array(9),
        normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: new Float32Array(4),
      }),
    },
    takeShard: takeShard ?? (() => new Uint8Array(instanced * 4)),
    instancedOccurrences: instanced,
    free: () => undefined,
  };
}

const trap = () => { throw new WebAssembly.RuntimeError('unreachable'); };

beforeEach(async () => {
  posted.length = 0;
  wasm.control.misses = () => [];
  wasm.partitioned.mockReset();
  wasm.partitioned.mockImplementation((jobs: Uint32Array) => output(jobs));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const g = globalThis as Record<string, unknown>;
  for (const key of ['self', 'postMessage', 'onmessage']) saved[key] = g[key];
  g.self = globalThis;
  g.postMessage = (message: Posted) => { posted.push(message); };
  importCounter += 1;
  await import('./geometry.worker.js?batch-failure=' + importCounter);
});

afterEach(() => {
  vi.restoreAllMocks();
  const g = globalThis as Record<string, unknown>;
  for (const [key, value] of Object.entries(saved)) if (value === undefined) delete g[key]; else g[key] = value;
});

it('#15634: a mesh read before the shard trapped is posted once after the split', async () => {
  wasm.partitioned.mockImplementationOnce((jobs: Uint32Array) => output(jobs, trap));
  await startLoad();
  await chunk(10, 20);
  await send({ type: 'stream-end' });

  expect(wasm.partitioned.mock.calls.map(([jobs]) => jobs.length / 3)).toEqual([2, 1, 1]);
  expect(postedMeshes()).toEqual([10]);
  expect(complete()?.totalMeshes).toBe(2);
  expect(errors()).toEqual([]);
});

describe('#15635: a sparse source that cannot be completed', () => {
  it('fails the load when one element still misses a record after every retry', async () => {
    wasm.control.misses = () => [2];
    await startSparseLoad();
    await chunk(1);
    expect(errors()).toEqual([expect.stringMatching(/entity #1: .*still misses 1 record\(s\) after 4 retries \(first #2\)/)]);
  });

  it('fails the load when a record lies outside the file', async () => {
    await startSparseLoad([0, 700, 14]);
    await chunk(2);
    expect(errors()).toEqual([expect.stringMatching(/entity #2: .*#2 at 700\+7 out of bounds/)]);
  });

  it('completes when the two halves of a split batch succeed', async () => {
    wasm.control.misses = (jobs) => jobs > 1 ? [2] : [];
    await startSparseLoad();
    await chunk(1, 3);
    await send({ type: 'stream-end' });
    expect(errors()).toEqual([]);
    expect(complete()?.totalMeshes).toBe(2);
  });

  it('still leaves out an element whose geometry traps', async () => {
    wasm.partitioned.mockImplementation((jobs: Uint32Array) => jobs[0] === 1 && jobs.length === 3 ? trap() : output(jobs));
    await startSparseLoad();
    await chunk(1);
    await chunk(3);
    await send({ type: 'stream-end' });
    expect(errors()).toEqual([]);
    expect(complete()?.totalMeshes).toBe(1);
  });
});
