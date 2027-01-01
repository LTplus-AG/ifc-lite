/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import { collectMeshesViaPrePass, processStreamingBytes } from './geometry-wasm-streaming.js';
import { remeshOnApi } from './remesh/remesh-core.js';

function fakeCollection(expressIds: number[]) {
  const meshes = expressIds.map((expressId) => ({
    expressId,
    ifcType: 'IfcWall',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: new Float32Array([1, 1, 1, 1]),
    origin: new Float32Array([0, 0, 0]),
    free: vi.fn(),
  }));
  return {
    length: meshes.length,
    get: (i: number) => meshes[i],
    diagnostics: { totalCsgFailures: 0 },
    free: vi.fn(),
  };
}

function makeMultiProjectPrePass(lengthScales: Float64Array, planeAngles: Float64Array) {
  return {
    jobs: Uint32Array.of(10, 0, 10, 20, 10, 20, 30, 20, 30),
    totalJobs: 3,
    unitScale: lengthScales[0]!,
    planeAngleToRadians: planeAngles[0]!,
    rtcOffset: new Float64Array([0, 0, 0]),
    needsShift: false,
    voidKeys: new Uint32Array(),
    voidCounts: new Uint32Array(),
    voidValues: new Uint32Array(),
    styleIds: new Uint32Array(),
    styleColors: new Uint8Array(),
    projectUnits: {
      jobIds: Uint32Array.of(20, 30),
      jobClasses: Uint32Array.of(1, 2),
      lengthScales,
      planeAngles,
    },
  };
}

describe('multi-project unit batching (#14634)', () => {
  it('collectMeshesViaPrePass splits jobs by project unit class and skips refused NaN classes', () => {
    const calls: Array<{ ids: number[]; unitScale: number; angle: number | undefined }> = [];
    const api = {
      buildPrePassOnce: vi.fn(() =>
        makeMultiProjectPrePass(
          Float64Array.of(1.0, 0.001, Number.NaN),
          Float64Array.of(1.0, Math.PI / 180, 1.0),
        ),
      ),
      processGeometryBatch: vi.fn(
        (
          _buf: Uint8Array,
          jobs: Uint32Array,
          unitScale: number,
          _rx: number,
          _ry: number,
          _rz: number,
          _shift: boolean,
          _vk: Uint32Array,
          _vc: Uint32Array,
          _vv: Uint32Array,
          _si: Uint32Array,
          _sc: Uint8Array,
          angle: number | undefined,
        ) => {
          const ids: number[] = [];
          for (let i = 0; i < jobs.length; i += 3) ids.push(jobs[i]!);
          calls.push({ ids, unitScale, angle });
          return fakeCollection(ids);
        },
      ),
      clearPrePassCache: vi.fn(),
    };
    const bridge = {
      getApi: () => api,
      retireTrappedApi: () => false,
    };

    const result = collectMeshesViaPrePass(
      bridge as never,
      new CoordinateHandler(),
      new Uint8Array([1, 2, 3]),
    );

    expect(calls).toEqual([
      { ids: [10], unitScale: 1.0, angle: 1.0 },
      { ids: [20], unitScale: 0.001, angle: Math.PI / 180 },
    ]);
    expect(result.meshes.map((m) => m.expressId)).toEqual([10, 20]);
  });

  it('processStreamingBytes splits each job slice by project unit class', async () => {
    const calls: Array<{ ids: number[]; unitScale: number; angle: number | undefined }> = [];
    const api = {
      buildPrePassOnce: vi.fn(() =>
        makeMultiProjectPrePass(
          Float64Array.of(1.0, 0.001, 0.3048),
          Float64Array.of(Math.PI / 180, 1.0, Math.PI / 180),
        ),
      ),
      processGeometryBatch: vi.fn(
        (
          _buf: Uint8Array,
          jobs: Uint32Array,
          unitScale: number,
          _rx: number,
          _ry: number,
          _rz: number,
          _shift: boolean,
          _vk: Uint32Array,
          _vc: Uint32Array,
          _vv: Uint32Array,
          _si: Uint32Array,
          _sc: Uint8Array,
          angle: number | undefined,
        ) => {
          const ids: number[] = [];
          for (let i = 0; i < jobs.length; i += 3) ids.push(jobs[i]!);
          calls.push({ ids, unitScale, angle });
          return fakeCollection(ids);
        },
      ),
      clearPrePassCache: vi.fn(),
    };
    const bridge = {
      getApi: () => api,
      retireTrappedApi: () => false,
    };

    const emitted: number[] = [];
    for await (const ev of processStreamingBytes(
      bridge as never,
      new CoordinateHandler(),
      false,
      new Uint8Array([1, 2, 3]),
      50,
    )) {
      if (ev.type === 'batch') emitted.push(...ev.meshes.map((m) => m.expressId));
    }

    expect(calls).toEqual([
      { ids: [10], unitScale: 1.0, angle: Math.PI / 180 },
      { ids: [20], unitScale: 0.001, angle: 1.0 },
      { ids: [30], unitScale: 0.3048, angle: Math.PI / 180 },
    ]);
    expect(emitted).toEqual([10, 20, 30]);
  });

  it('processStreamingBytes reports unitRefused for a refused later project without suppressing valid classes', async () => {
    const calls: Array<{ ids: number[]; unitScale: number; angle: number | undefined }> = [];
    const api = {
      buildPrePassOnce: vi.fn(() => ({
        ...makeMultiProjectPrePass(
          Float64Array.of(1.0, Number.NaN, 0.001),
          Float64Array.of(1.0, 1.0, Math.PI / 180),
        ),
        unitRefused: false,
      })),
      processGeometryBatch: vi.fn(
        (
          _buf: Uint8Array,
          jobs: Uint32Array,
          unitScale: number,
          _rx: number,
          _ry: number,
          _rz: number,
          _shift: boolean,
          _vk: Uint32Array,
          _vc: Uint32Array,
          _vv: Uint32Array,
          _si: Uint32Array,
          _sc: Uint8Array,
          angle: number | undefined,
        ) => {
          const ids: number[] = [];
          for (let i = 0; i < jobs.length; i += 3) ids.push(jobs[i]!);
          calls.push({ ids, unitScale, angle });
          return fakeCollection(ids);
        },
      ),
      clearPrePassCache: vi.fn(),
    };
    const bridge = {
      getApi: () => api,
      retireTrappedApi: () => false,
    };

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const eventTypes: string[] = [];
    const emitted: number[] = [];
    for await (const ev of processStreamingBytes(
      bridge as never,
      new CoordinateHandler(),
      false,
      new Uint8Array([1, 2, 3]),
      50,
    )) {
      eventTypes.push(ev.type);
      if (ev.type === 'unitRefused') expect(ev.partial).toBe(true);
      if (ev.type === 'batch') emitted.push(...ev.meshes.map((m) => m.expressId));
    }

    expect(eventTypes.filter(type => type === 'unitRefused')).toHaveLength(1);
    expect(calls).toEqual([
      { ids: [10], unitScale: 1.0, angle: 1.0 },
      { ids: [30], unitScale: 0.001, angle: Math.PI / 180 },
    ]);
    expect(emitted).toEqual([10, 30]);
    expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/length unit.*1 product.*#20/i)]);
    warn.mockRestore();
  });

  it('warns on a synchronous result when every length unit is unusable (#16104)', () => {
    const api = {
      buildPrePassOnce: () => ({
        ...makeMultiProjectPrePass(Float64Array.of(NaN, NaN, NaN), Float64Array.of(1, 1, 1)),
        unitRefused: true,
      }),
      clearPrePassCache: vi.fn(),
    };
    const bridge = { getApi: () => api, retireTrappedApi: () => false };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(collectMeshesViaPrePass(bridge as never, new CoordinateHandler(), Uint8Array.of(1)).meshes).toEqual([]);
    expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/length unit.*no geometry/i)]);
    warn.mockRestore();
    expect(api.clearPrePassCache).toHaveBeenCalledOnce();
  });

  it('remeshOnApi splits target jobs by project unit class', () => {
    const calls: Array<{ ids: number[]; unitScale: number; angle: number | undefined }> = [];
    const api = {
      buildPrePassOnce: vi.fn(() =>
        makeMultiProjectPrePass(
          Float64Array.of(1.0, 0.001, 1.0),
          Float64Array.of(1.0, Math.PI / 180, 1.0),
        ),
      ),
      processGeometryBatch: vi.fn(
        (
          _buf: Uint8Array,
          jobs: Uint32Array,
          unitScale: number,
          _rx: number,
          _ry: number,
          _rz: number,
          _shift: boolean,
          _vk: Uint32Array,
          _vc: Uint32Array,
          _vv: Uint32Array,
          _si: Uint32Array,
          _sc: Uint8Array,
          angle: number | undefined,
        ) => {
          const ids: number[] = [];
          for (let i = 0; i < jobs.length; i += 3) ids.push(jobs[i]!);
          calls.push({ ids, unitScale, angle });
          return fakeCollection(ids);
        },
      ),
      clearPrePassCache: vi.fn(),
    };

    const res = remeshOnApi(api as never, {
      buffer: new Uint8Array([1, 2, 3]),
      targets: Uint32Array.of(10, 20),
      frame: { x: 0, y: 0, z: 0, needsShift: false },
      styleIds: new Uint32Array(),
      styleColors: new Uint8Array(),
    });

    expect(calls).toEqual([
      { ids: [10], unitScale: 1.0, angle: 1.0 },
      { ids: [20], unitScale: 0.001, angle: Math.PI / 180 },
    ]);
    expect(res.meshes.map((m) => m.expressId)).toEqual([10, 20]);
  });
});
