/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A batch attempt that fails leaves nothing on the session its retry uses (#15634). */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMPACT_TABLE_STRIDE as STRIDE, type CompactWireRef } from './compact-geometry.js';
import type { GeometryDiagnostics } from './diagnostics.js';
import { setCompactCellSize, takeSessionCompact } from './worker-compact.js';
import { takeSessionGpuParametric } from './worker-gpu-parametric.js';
import { collectMeshes, consumePartitioned, startSession, type PartitionedBatchResult } from './worker-mesh-session.js';

type Collection = Parameters<typeof collectMeshes>[1];

function session() {
  return startSession({
    type: 'stream-start', unitScale: 1, rtcX: 0, rtcY: 0, rtcZ: 0, needsShift: false,
    voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
    styleIds: new Uint32Array(), styleColors: new Uint8Array(),
  }, null);
}

function diagnostics(totalCsgFailures: number): GeometryDiagnostics {
  return {
    schemaVersion: 7, totalCsgFailures, productsWithFailures: 0, hostsWithOpenings: 0,
    classification: { rectangular: 0, diagonal: 0, nonRectangular: 0, total: 0 },
    failuresByReason: [], silentNoOps: 0,
    rectFast: { fired: 0, openingsCut: 0, deferHostNotBox: 0, deferNotThrough: 0, deferOffFace: 0, deferNearEdge: 0, deferNoOpenings: 0 },
    worstHosts: [],
  };
}

/** An IFGP header announcing one item. */
function oneParametricItem(): Uint8Array {
  const bytes = new Uint8Array(12);
  new DataView(bytes.buffer).setUint32(8, 1, true);
  return bytes;
}

/**
 * One flat mesh for `expressId`, one hashed entity (`expressId + 1`) without a
 * flat mesh, one GPU-parametric item, one CSG failure, and a compact encoder.
 */
function collection(expressId: number, overrides: object = {}): Collection {
  const fake = {
    length: 1,
    takeMesh: () => ({
      expressId, ifcType: 'IfcWall', free: () => undefined,
      positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: new Float32Array(4),
    }),
    geometryHashCount: 1, geometryHashIds: Uint32Array.of(expressId + 1), geometryHashValues: BigUint64Array.of(7n),
    takeGpuParametric: oneParametricItem,
    diagnostics: diagnostics(1),
    encodeCompact: () => ({
      meshCount: 1, records: new Uint8Array(12), indices: new Uint16Array(3), table: new Uint32Array(STRIDE),
      windows: new Float64Array(3), bounds: new Float64Array(6), cells: new Int32Array(3), free: () => undefined,
    }),
    free: () => undefined,
  };
  return Object.defineProperties(fake, Object.getOwnPropertyDescriptors(overrides)) as unknown as Collection;
}

function partitioned(expressId: number, overrides: Partial<PartitionedBatchResult> = {}): PartitionedBatchResult {
  return {
    takeMeshes: () => collection(expressId), takeShard: () => new Uint8Array(4), instancedOccurrences: 1, free: () => undefined,
    ...overrides,
  };
}

/** Everything the session would post next. */
function held(load: ReturnType<typeof session>) {
  return {
    meshes: load.pendingMeshes.map(({ expressId }) => expressId),
    shards: load.pendingInstancedShards.length,
    occurrences: load.pendingInstancedOccurrences,
    hashed: [...load.pendingInstancedGeometry.keys()],
    bytes: load.cumulativeMeshBytes,
    csgFailures: load.diagnostics?.totalCsgFailures ?? 0,
    parametricItems: takeSessionGpuParametric(load, []).gpuParametricItems ?? 0,
    compactPayloads: takeSessionCompact(load, []).compactBatches?.length ?? 0,
  };
}

const NOTHING = { meshes: [], shards: 0, occurrences: 0, hashed: [], bytes: 0, csgFailures: 0, parametricItems: 0, compactPayloads: 0 };
const boom = () => { throw new WebAssembly.RuntimeError('unreachable'); };

afterEach(() => setCompactCellSize(null));

describe('a failed batch attempt', () => {
  it.each([
    ['the shard read', { takeShard: boom }],
    ['the release of its handle', { free: boom }],
    ['the diagnostics read', { takeMeshes: () => collection(10, { get diagnostics() { return boom(); } }) }],
    ['the release of its meshes', { takeMeshes: () => collection(10, { free: boom }) }],
  ] satisfies Array<[string, Partial<PartitionedBatchResult>]>)('adds nothing when %s fails', (_what, overrides) => {
    setCompactCellSize(32);
    const load = session();
    expect(() => consumePartitioned(load, partitioned(10, overrides), -1)).toThrow('unreachable');
    expect(held(load)).toEqual(NOTHING);
  });

  it('adds nothing when a flat batch fails after its meshes were read', () => {
    setCompactCellSize(32);
    const load = session();
    expect(() => collectMeshes(load, collection(10, { get diagnostics() { return boom(); } }))).toThrow('unreachable');
    expect(held(load)).toEqual(NOTHING);
  });

  it('keeps what earlier batches added', () => {
    const load = session();
    consumePartitioned(load, partitioned(10), -1);
    expect(() => consumePartitioned(load, partitioned(20, { takeShard: boom }), -1)).toThrow('unreachable');
    expect(held(load)).toMatchObject({ meshes: [10], shards: 1, occurrences: 1, hashed: [11], csgFailures: 1, parametricItems: 1 });
  });
});

it('two batches of one post keep each mesh on its own compact payload', () => {
  setCompactCellSize(32);
  const load = session();
  collectMeshes(load, collection(10));
  expect(() => collectMeshes(load, collection(15, { free: boom }))).toThrow('unreachable');
  collectMeshes(load, collection(20));
  const refs = load.pendingMeshes.map((mesh) => (mesh as unknown as { compact: CompactWireRef }).compact);
  expect(refs).toEqual([{ batch: 0, row: 0 }, { batch: 1, row: 0 }]);
  expect(held(load)).toMatchObject({ meshes: [10, 20], csgFailures: 2, parametricItems: 2, compactPayloads: 2 });
});

it('adds a finished batch once, with every part of it', () => {
  const load = session();
  const release = vi.fn();
  consumePartitioned(load, partitioned(10, { free: release }), -1);
  expect(release).toHaveBeenCalledTimes(1);
  expect(held(load)).toEqual({
    meshes: [10], shards: 1, occurrences: 1, hashed: [11], bytes: 84, csgFailures: 1, parametricItems: 1, compactPayloads: 0,
  });
});
