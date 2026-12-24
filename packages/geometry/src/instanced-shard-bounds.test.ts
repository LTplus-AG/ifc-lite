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
import { CoordinateHandler } from './coordinate-handler.js';
import { scanInstancedShard } from './instanced-shard-bounds.js';
import * as decoder from './packed-instanced-decoder.js';
import { encodeInstancedShard } from './packed-instanced-encoder.js';

vi.mock('./packed-instanced-decoder.js', async (load) => ({ ...(await load<typeof import('./packed-instanced-decoder.js')>()) }));

interface Batch { meshes: MeshData[]; instancedShards?: ArrayBuffer[]; instancedOccurrences?: number }
let batches: Batch[] = [];
/** What the pre-pass reports as subtracted from the model (IFC Z-up); undefined when it moved nothing. */
let movedBy: [number, number, number] | undefined;
/** Pool workers that already took their share of `batches`, and how many there are. */
let served = 0, workerCount = 1;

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
        emit({ type: 'meta', rtcOffset: Float64Array.from(movedBy ?? [0, 0, 0]), needsShift: movedBy !== undefined, unitScale: 1 });
        emit({ type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(13) });
        emit({ type: 'styles', styleIds: new Uint32Array(), styleColors: new Uint8Array(),
          voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array() });
        emit({ type: 'jobs', jobs: Uint32Array.of(1, 0, 13) });
        emit({ type: 'complete', totalJobs: 1 });
      });
    }
    if (message.type === 'stream-end') {
      const own = served++;
      queueMicrotask(() => {
        const share = batches.filter((_, i) => i % workerCount === own);
        for (const batch of share) reply({ type: 'batch', ...batch });
        reply({ type: 'complete', totalMeshes: share.length });
      });
    }
  }
}

async function loadBounds(input: Batch[], options: { workers?: number; movedBy?: [number, number, number] } = {}) {
  batches = input;
  served = 0;
  workerCount = options.workers ?? 1;
  movedBy = options.movedBy;
  const processor = new GeometryProcessor({ workerFactory: () => new PoolWorker(), workerWasm: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0) });
  try {
    // Padded, because the pool gives a very small file one worker only.
    const source = new TextEncoder().encode('#1=IFCWALL();'.padEnd(64 * 1024));
    for await (const event of processor.processAdaptive(source, { sizeThreshold: 0, workerCountOverride: workerCount })) {
      if (event.type === 'complete') {
        expect(served).toBe(workerCount);
        return event.coordinateInfo.shiftedBounds;
      }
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

/** A tilted, off-centre solid: no vertex sits on a corner of its box. */
const SOLID = [0, 1, 1, 4, 0, 1, 3, 3, 0, 1, 2, 5, 2, 1, 4, 1, 0, 2];
const solids = (transforms: number[][], origin: [number, number, number] = [10, 0, 0]): Batch => ({
  meshes: [],
  instancedOccurrences: transforms.length,
  instancedShards: [encodeInstancedShard(
    [{ positions: new Float32Array(SOLID), normals: new Float32Array(SOLID.length), indices: new Uint32Array([0, 1, 2, 3, 4, 5]), origin }],
    transforms.map((transform, i) => ({ templateIndex: 0, entityId: 10 + i, color: [1, 1, 1, 1] as const, transform })),
  )],
});
/** The same box, from every vertex of every placed solid. */
function everyVertex(transforms: number[][], origin = [10, 0, 0]) {
  const out = { min: { x: Infinity, y: Infinity, z: Infinity }, max: { x: -Infinity, y: -Infinity, z: -Infinity } };
  for (const m of transforms.map((t) => new Float32Array(t))) {
    for (let i = 0; i < SOLID.length; i += 3) {
      const [a, b, c] = [SOLID[i] + origin[0], SOLID[i + 1] + origin[1], SOLID[i + 2] + origin[2]];
      const row = (r: number) => m[r] * a + m[r + 1] * b + m[r + 2] * c + m[r + 3];
      const at = { x: row(0), y: row(8), z: 0 - row(4) };
      for (const k of ['x', 'y', 'z'] as const) {
        out.min[k] = Math.min(out.min[k], at[k]);
        out.max[k] = Math.max(out.max[k], at[k]);
      }
    }
  }
  return out;
}
/** Turned by `angle` about IFC Z, then moved. */
const turned = (angle: number, x: number, y: number, z: number) => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [c, -s, 0, x, s, c, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
};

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

  it.each([
    ['mirrored', [-1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]],
    ['scaled differently per axis', [2, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 3, 7, 0, 0, 0, 1]],
    ['mirrored, scaled and turned', [-1.5, -1, 0, 5, 1, -0.5, 0, 2, 0.25, 0, 2, 0, 0, 0, 0, 1]],
    ['axes swapped', [0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1]],
  ])('measures an occurrence that is %s', async (_name, transform) => {
    expect(await loadBounds([solids([transform])])).toEqual(everyVertex([transform]));
  });

  it('measures a quarter turn with f32 noise like any other turn', async () => {
    // cos(90 degrees) is 6e-17 and not 0, so two axes have a tiny second term.
    const transforms = [turned(Math.PI / 2, 3, 4, 5), turned(Math.PI, -30, 0, 0)];
    expect(await loadBounds([solids(transforms)])).toEqual(everyVertex(transforms));
  });

  it('gives the box over every vertex when most turned occurrences lie inside it', async () => {
    const transforms = Array.from({ length: 200 }, (_, i) =>
      turned(i * 0.7, 60 * Math.sin(i * 1.3), 60 * Math.cos(i * 2.1), 20 * Math.sin(i * 0.9)));
    const expected = everyVertex(transforms);
    expect(await loadBounds([solids(transforms)])).toEqual(expected);
    expect(await loadBounds([solids([...transforms].reverse())])).toEqual(expected);
    // Also when the box so far came from other shards.
    expect(await loadBounds([solids(transforms.slice(0, 90)), solids(transforms.slice(90))])).toEqual(expected);
  });

  describe('in a shard with a very large number of placed vertices', () => {
    const c = Math.fround(Math.SQRT1_2);
    /** 60,000 vertices on the diagonal from (0, 0) to (10, 10), turned by 45 degrees at each `x`. */
    const diagonals = (count: number, x: (i: number) => number, edit?: (positions: Float32Array) => void): Batch => {
      const positions = new Float32Array(180_000);
      for (let i = 0; i < 60_000; i++) positions[i * 3] = positions[i * 3 + 1] = (10 * i) / 59_999;
      edit?.(positions);
      return {
        meshes: [], instancedOccurrences: count,
        instancedShards: [encodeInstancedShard(
          [{ positions, normals: new Float32Array(positions.length), indices: new Uint32Array([0, 1, 2]), origin: [0, 0, 0] }],
          Array.from({ length: count }, (_, i) => ({ templateIndex: 0, entityId: i + 1, color: [1, 1, 1, 1] as const,
            transform: [c, -c, 0, x(i), c, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })),
        )],
      };
    };
    const moved = { movedBy: [2_600_000, 1_200_000, 0] as [number, number, number] };

    it('counts by box corners', async () => {
      // Turned, the diagonal runs along one axis, while the box corners reach 7.07 to each side of it.
      expect((await loadBounds([diagonals(1, () => 0)])).max.x).toBeCloseTo(0, 5);
      expect((await loadBounds([diagonals(1_000, () => 0)])).max.x).toBeCloseTo(10 * c, 5);
    });

    it('reads the vertices of an occurrence whose box reaches across 100 km', async () => {
      // The vertices lie at 99,997; the box corners reach from 99,989.9 to 100,004.1.
      const { min, max } = await loadBounds([diagonals(1_000, (i) => (i < 5 ? 99_997 : 0))], moved);
      expect(max.x).toBeCloseTo(99_997, 2);
      expect(min.x).toBeCloseTo(-10 * c, 4);
      expect(min.z).toBeCloseTo(-20 * c, 4);
    });

    it('leaves out an occurrence whose whole box lies beyond 100 km', async () => {
      const { max } = await loadBounds([diagonals(1_000, (i) => (i === 500 ? 500_000 : 0))], moved);
      expect(max.x).toBeCloseTo(10 * c, 5);
    });

    it.each([['one shard', 1], ['two shards', 2]])('does not take a box corner within 100 km for a vertex there: %s', async (_name, parts) => {
      // Every vertex lies at x = 100,003; the turned boxes reach from 99,995.9 to 100,010.1.
      const { min, max } = await loadBounds(Array.from({ length: parts }, () => diagonals(1_000 / parts, () => 100_003)), moved);
      expect(Math.abs(min.x - 100_003)).toBeLessThan(7.1);
      expect(max.x).toBeGreaterThan(100_002.9);
      expect(max.x).toBeLessThan(100_010.1);
    });

    it('keeps the finite vertices of a template that holds a corrupt one', async () => {
      const { max } = await loadBounds([diagonals(1_000, () => 0, (positions) => { positions[30] = Number.NaN; })]);
      expect(max.x).toBeCloseTo(10 * c, 5);
    });
  });

  it.each([2, 3])('gives the box of one worker with %i workers', async (workers) => {
    const transforms = Array.from({ length: 30 }, (_, i) => turned(i * 0.7, i * 3, -i, i % 7));
    // Which local origin a mesh gets depends on the worker that builds it; f32 rounds each split differently.
    const walls = (split: (i: number) => number): Batch[] => Array.from({ length: 6 }, (_, i) => ({
      meshes: [{ ...flat().meshes[0], origin: [split(i), 0, 0],
        positions: new Float32Array([0.1 - split(i), 0, 0, 120.3 + i / 3 - split(i), 1, 1, 0.1 - split(i), 2, 0]) }],
    }));
    const instances = [0, 1, 2].map((k) => solids(transforms.filter((_, i) => i % 3 === k)));
    const one = await loadBounds([...walls(() => 0), ...instances]);
    const many = await loadBounds([...instances, ...walls((i) => 40.7 * (i % workers))], { workers });
    for (const side of ['min', 'max'] as const) {
      for (const k of ['x', 'y', 'z'] as const) expect(many[side][k]).toBeCloseTo(one[side][k], 4);
    }
    expect(one.max.x).toBeGreaterThan(121);
  });

  describe('in a model moved to the origin', () => {
    const moved = { movedBy: [2_600_000, 1_200_000, 0] as [number, number, number] };
    const inside = [turned(0.3, 5, 5, 0), turned(1.1, -20, 8, 3), turned(2, 0, 0, 1)];
    const far = turned(0.4, 2_600_000, 1_200_000, 0);

    it('leaves out an occurrence beyond 100 km and keeps the rest, in every order', async () => {
      const expected = everyVertex(inside);
      expect(await loadBounds([solids([...inside, far])], moved)).toEqual(expected);
      expect(await loadBounds([solids([far, ...inside])], moved)).toEqual(expected);
      expect(await loadBounds([solids([far]), solids(inside)], moved)).toEqual(expected);
    });

    it('reports where the geometry is when all of it lies beyond 100 km', async () => {
      expect(await loadBounds([solids([far])], moved)).toEqual(everyVertex([far]));
    });
  });

  describe('without reading vertices it cannot use', () => {
    /** Ten solids turned about x = 500,000, whose vertices count how often they are read. */
    const counted = () => {
      let reads = 0;
      const read = decoder.readInstancedShardTables;
      vi.spyOn(decoder, 'readInstancedShardTables').mockImplementation((payload) => {
        const tables = read(payload);
        for (const template of tables.templates) {
          template.positions = new Proxy(template.positions, {
            get: (target, key) => { if (typeof key === 'string' && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, target); },
          });
        }
        return tables;
      });
      return () => reads;
    };
    const far = Array.from({ length: 10 }, (_, i) => turned(0.3 + i / 10, 500_000, 0, 0));
    /** Reading a template once for its box: each vertex is tested and then measured. */
    const once = SOLID.length * 2;

    it('leaves out occurrences that lie wholly beyond the limit by their box', () => {
      const reads = counted();
      const { bounds, dropped } = scanInstancedShard(solids(far).instancedShards![0], 100_000);
      expect(bounds.min.x).toBe(Infinity);
      expect(dropped).toBe(true);
      expect(reads()).toBeLessThanOrEqual(once);
    });

    it('reads a model that was not moved for one box only', () => {
      const reads = counted();
      scanInstancedShard(solids(far).instancedShards![0]);
      const single = reads();
      const handler = new CoordinateHandler();
      handler.setWasmMetadata(1, null);
      handler.processInstancedShards(solids(far).instancedShards!);
      expect(reads() - single).toBe(single);
      expect(handler.getFinalCoordinateInfo().shiftedBounds).toEqual(everyVertex(far));
    });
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
