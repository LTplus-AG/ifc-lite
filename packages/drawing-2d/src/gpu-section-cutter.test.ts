/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { GPUSectionCutter } from './gpu-section-cutter.js';
import { SECTION_CUT_SHADER } from './gpu-section-cut-shader.js';
import { createPlaneData } from './gpu-section-cut-buffers.js';
import { intersectTrianglePlane, viewedSide } from './plane-side.js';
import type { SectionPlaneConfig, Vec3 } from './types.js';

const SHADER_EPSILON = 1e-7;

const GPU_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
} as const;

const GPU_MAP_MODE = {
  READ: 0x0001,
  WRITE: 0x0002,
} as const;

interface MockBuffer {
  bytes: Uint8Array;
  size: number;
  destroyed: boolean;
  mapAsync: () => Promise<void>;
  getMappedRange: (offset?: number, size?: number) => ArrayBuffer;
  unmap: () => void;
  destroy: () => void;
}

function makeMesh(expressId: number, positions: number[], indices: number[]): MeshData {
  return {
    expressId,
    ifcType: 'IfcWall',
    modelIndex: 0,
    positions: new Float32Array(positions),
    normals: new Float32Array(positions.length),
    indices: new Uint32Array(indices),
    color: [0.8, 0.8, 0.8, 1],
  };
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

function project2D(p: Vec3, axisU: number, axisV: number, flipU: number): { x: number; y: number } {
  const coords = [p.x, p.y, p.z];
  return { x: coords[axisU] * flipU, y: coords[axisV] };
}

function edgeIntersection(a: Vec3, b: Vec3, da: number, db: number): Vec3 {
  const t = da / (da - db);
  return lerpVec3(a, b, t);
}

/**
 * Execute one triangle invocation matching the active kernel in
 * `SECTION_CUT_SHADER` (side-transition kernel or legacy edge-hit kernel).
 */
function runShaderInvocation(
  shaderSource: string,
  v0: Vec3,
  v1: Vec3,
  v2: Vec3,
  nx: number,
  ny: number,
  nz: number,
  distance: number,
  axisU: number,
  axisV: number,
  flipU: number,
): { p0: Vec3; p1: Vec3; p0_2d: { x: number; y: number }; p1_2d: { x: number; y: number } } | null {
  const d0 = v0.x * nx + v0.y * ny + v0.z * nz - distance;
  const d1 = v1.x * nx + v1.y * ny + v1.z * nz - distance;
  const d2 = v2.x * nx + v2.y * ny + v2.z * nz - distance;

  const usesSideTransitions =
    /let\s+viewed\s*=\s*-plane\.flipU\s*;/.test(shaderSource) &&
    /fn\s+sideTransitionPoint\s*\(/.test(shaderSource) &&
    !/if\s*\(\s*count\s*<\s*2u\s*\)/.test(shaderSource);

  const points: Vec3[] = [];
  if (usesSideTransitions) {
    const viewed = -flipU;
    const s0 = d0 * viewed > SHADER_EPSILON;
    const s1 = d1 * viewed > SHADER_EPSILON;
    const s2 = d2 * viewed > SHADER_EPSILON;
    if (s0 === s1 && s1 === s2) return null;

    const transition = (a: Vec3, b: Vec3, da: number, db: number, sa: boolean): Vec3 => {
      if (sa) {
        if (Math.abs(db) <= SHADER_EPSILON) return b;
      } else if (Math.abs(da) <= SHADER_EPSILON) {
        return a;
      }
      return edgeIntersection(a, b, da, db);
    };
    if (s0 !== s1) points.push(transition(v0, v1, d0, d1, s0));
    if (s1 !== s2) points.push(transition(v1, v2, d1, d2, s1));
    if (s2 !== s0) points.push(transition(v2, v0, d2, d0, s2));
  } else {
    const pos = Number(d0 > SHADER_EPSILON) + Number(d1 > SHADER_EPSILON) + Number(d2 > SHADER_EPSILON);
    const neg = Number(d0 < -SHADER_EPSILON) + Number(d1 < -SHADER_EPSILON) + Number(d2 < -SHADER_EPSILON);
    if (pos === 3 || neg === 3 || (pos === 0 && neg === 0)) return null;

    if ((d0 > SHADER_EPSILON) !== (d1 > SHADER_EPSILON)) {
      points.push(edgeIntersection(v0, v1, d0, d1));
    } else if (Math.abs(d0) < SHADER_EPSILON) {
      points.push(v0);
    }

    if ((d1 > SHADER_EPSILON) !== (d2 > SHADER_EPSILON)) {
      points.push(edgeIntersection(v1, v2, d1, d2));
    } else if (Math.abs(d1) < SHADER_EPSILON && points.length < 2) {
      points.push(v1);
    }

    if (points.length < 2) {
      if ((d2 > SHADER_EPSILON) !== (d0 > SHADER_EPSILON)) {
        points.push(edgeIntersection(v2, v0, d2, d0));
      } else if (Math.abs(d2) < SHADER_EPSILON && points.length < 2) {
        points.push(v2);
      }
    }
  }

  if (points.length < 2) return null;
  const p0_2d = project2D(points[0], axisU, axisV, flipU);
  const p1_2d = project2D(points[1], axisU, axisV, flipU);
  const dx = p1_2d.x - p0_2d.x;
  const dy = p1_2d.y - p0_2d.y;
  if (!(dx * dx + dy * dy >= SHADER_EPSILON * SHADER_EPSILON)) return null;
  return { p0: points[0], p1: points[1], p0_2d, p1_2d };
}

function createMockGpuDevice() {
  let shaderSource = '';
  const bindings = new Map<number, MockBuffer>();
  const planeTriangleCounts: number[] = [];

  const createBuffer = (desc: GPUBufferDescriptor): MockBuffer => {
    const bytes = new Uint8Array(desc.size);
    const buf: MockBuffer = {
      bytes,
      size: desc.size,
      destroyed: false,
      mapAsync: async () => {},
      getMappedRange: (offset = 0, size?: number) => {
        const end = size === undefined ? bytes.byteLength : offset + size;
        return bytes.slice(offset, end).buffer;
      },
      unmap: () => {},
      destroy: () => {
        buf.destroyed = true;
      },
    };
    return buf;
  };

  const dispatchCompute = (workgroupCount: number) => {
    const triBuf = bindings.get(0);
    const planeBuf = bindings.get(1);
    const segBuf = bindings.get(2);
    const countBuf = bindings.get(3);
    if (!triBuf || !planeBuf || !segBuf || !countBuf) {
      throw new Error('Missing compute bindings');
    }

    const planeView = new DataView(planeBuf.bytes.buffer, planeBuf.bytes.byteOffset, planeBuf.bytes.byteLength);
    const nx = planeView.getFloat32(0, true);
    const ny = planeView.getFloat32(4, true);
    const nz = planeView.getFloat32(8, true);
    const distance = planeView.getFloat32(12, true);
    const axisU = planeView.getUint32(16, true);
    const axisV = planeView.getUint32(20, true);
    const flipU = planeView.getFloat32(24, true);
    const activeTriangleCount = planeView.getUint32(28, true);
    planeTriangleCounts.push(activeTriangleCount);

    const capacity = Math.floor(triBuf.size / 48);
    const guardsActiveCount =
      /struct\s+Plane[\s\S]*?triangleCount\s*:\s*u32/.test(shaderSource) &&
      /triIdx\s*>=\s*plane\.triangleCount/.test(shaderSource);
    const limit = guardsActiveCount ? Math.min(activeTriangleCount, capacity) : capacity;

    const triView = new DataView(triBuf.bytes.buffer, triBuf.bytes.byteOffset, triBuf.bytes.byteLength);
    const segView = new DataView(segBuf.bytes.buffer, segBuf.bytes.byteOffset, segBuf.bytes.byteLength);
    const countView = new DataView(countBuf.bytes.buffer, countBuf.bytes.byteOffset, countBuf.bytes.byteLength);

    const invocations = workgroupCount * 64;
    for (let triIdx = 0; triIdx < invocations; triIdx++) {
      if (triIdx >= limit) continue;
      const base = triIdx * 48;
      const v0 = { x: triView.getFloat32(base + 0, true), y: triView.getFloat32(base + 4, true), z: triView.getFloat32(base + 8, true) };
      const v1 = { x: triView.getFloat32(base + 16, true), y: triView.getFloat32(base + 20, true), z: triView.getFloat32(base + 24, true) };
      const v2 = { x: triView.getFloat32(base + 32, true), y: triView.getFloat32(base + 36, true), z: triView.getFloat32(base + 40, true) };
      const entityId = triView.getUint32(base + 44, true);

      const hit = runShaderInvocation(shaderSource, v0, v1, v2, nx, ny, nz, distance, axisU, axisV, flipU);
      if (!hit) continue;

      const outIdx = countView.getUint32(0, true);
      countView.setUint32(0, outIdx + 1, true);
      const outBase = outIdx * 64;
      segView.setFloat32(outBase + 0, hit.p0.x, true);
      segView.setFloat32(outBase + 4, hit.p0.y, true);
      segView.setFloat32(outBase + 8, hit.p0.z, true);
      segView.setFloat32(outBase + 16, hit.p1.x, true);
      segView.setFloat32(outBase + 20, hit.p1.y, true);
      segView.setFloat32(outBase + 24, hit.p1.z, true);
      segView.setFloat32(outBase + 32, hit.p0_2d.x, true);
      segView.setFloat32(outBase + 36, hit.p0_2d.y, true);
      segView.setFloat32(outBase + 40, hit.p1_2d.x, true);
      segView.setFloat32(outBase + 44, hit.p1_2d.y, true);
      segView.setUint32(outBase + 48, entityId, true);
      segView.setUint32(outBase + 52, 1, true);
    }
  };

  const device = {
    createShaderModule: (desc: GPUShaderModuleDescriptor) => {
      shaderSource = desc.code;
      return {} as GPUShaderModule;
    },
    createComputePipeline: () => ({
      getBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    }) as unknown as GPUComputePipeline,
    createBuffer: (desc: GPUBufferDescriptor) => createBuffer(desc) as unknown as GPUBuffer,
    createBindGroup: (desc: GPUBindGroupDescriptor) => {
      bindings.clear();
      for (const entry of desc.entries) {
        const res = entry.resource as { buffer?: MockBuffer };
        if (res.buffer) bindings.set(entry.binding, res.buffer);
      }
      return {} as GPUBindGroup;
    },
    createCommandEncoder: () => {
      const ops: Array<() => void> = [];
      return {
        beginComputePass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          dispatchWorkgroups: (x: number) => {
            ops.push(() => dispatchCompute(x));
          },
          end: () => {},
        }),
        copyBufferToBuffer: (
          src: MockBuffer,
          srcOffset: number,
          dst: MockBuffer,
          dstOffset: number,
          size: number,
        ) => {
          ops.push(() => {
            dst.bytes.set(src.bytes.subarray(srcOffset, srcOffset + size), dstOffset);
          });
        },
        finish: () => ({ ops }) as unknown as GPUCommandBuffer,
      } as unknown as GPUCommandEncoder;
    },
    queue: {
      writeBuffer: (
        buffer: MockBuffer,
        bufferOffset: number,
        data: BufferSource,
        dataOffset?: number,
        size?: number,
      ) => {
        if (ArrayBuffer.isView(data)) {
          const elemBytes = 'BYTES_PER_ELEMENT' in data ? (data as Uint8Array).BYTES_PER_ELEMENT : 1;
          const byteStart = data.byteOffset + (dataOffset ?? 0) * elemBytes;
          const byteLen = size !== undefined ? size * elemBytes : data.byteLength - (dataOffset ?? 0) * elemBytes;
          buffer.bytes.set(new Uint8Array(data.buffer, byteStart, byteLen), bufferOffset);
        } else {
          const byteStart = dataOffset ?? 0;
          const byteLen = size ?? data.byteLength - byteStart;
          buffer.bytes.set(new Uint8Array(data, byteStart, byteLen), bufferOffset);
        }
      },
      submit: (buffers: Array<{ ops?: Array<() => void> }>) => {
        for (const cmd of buffers) {
          for (const op of cmd.ops ?? []) op();
        }
      },
    },
  } as unknown as GPUDevice;

  return { device, planeTriangleCounts };
}

function canonicalSegment2D(p0: { x: number; y: number }, p1: { x: number; y: number }): [number, number, number, number] {
  const swap = p0.x > p1.x + 1e-6 || (Math.abs(p0.x - p1.x) <= 1e-6 && p0.y > p1.y);
  const a = swap ? p1 : p0;
  const b = swap ? p0 : p1;
  return [a.x, a.y, b.x, b.y];
}

describe('GPUSectionCutter buffer reuse and on-plane vertex transitions (#15597, #15598)', () => {
  const globals = globalThis as Record<string, unknown>;
  let prevBufferUsage: unknown;
  let prevMapMode: unknown;

  beforeEach(() => {
    prevBufferUsage = globals.GPUBufferUsage;
    prevMapMode = globals.GPUMapMode;
    globals.GPUBufferUsage = GPU_BUFFER_USAGE;
    globals.GPUMapMode = GPU_MAP_MODE;
  });

  afterEach(() => {
    if (prevBufferUsage === undefined) delete globals.GPUBufferUsage;
    else globals.GPUBufferUsage = prevBufferUsage;
    if (prevMapMode === undefined) delete globals.GPUMapMode;
    else globals.GPUMapMode = prevMapMode;
  });

  it('packs active triangleCount into Plane uniform slot 7 and ignores stale buffer suffix slots (#15597)', async () => {
    const plane = createPlaneData({ axis: 'y', position: 0, flipped: false }, 7);
    expect(new DataView(plane.buffer).getUint32(28, true)).toBe(7);

    const { device, planeTriangleCounts } = createMockGpuDevice();
    const cutter = new GPUSectionCutter(device);
    await cutter.initialize(2);

    const config: SectionPlaneConfig = { axis: 'y', position: 0, flipped: false };

    // Cut 1: entity 10 with 2 triangles (tri 0 above y=0, tri 1 crossing y=0 along (1,0)-(0,1))
    const cut1 = await cutter.cutMeshes(
      [
        makeMesh(
          10,
          [
            0, 2, 0, 1, 2, 0, 0, 2, 1,
            0, -1, 0, 2, 1, 0, 0, 1, 2,
          ],
          [0, 1, 2, 3, 4, 5],
        ),
      ],
      config,
    );
    expect(planeTriangleCounts[0]).toBe(2);
    expect(cut1).toHaveLength(1);
    expect(cut1[0].entityId).toBe(10);
    expect(canonicalSegment2D(cut1[0].p0_2d, cut1[0].p1_2d)).toEqual([0, 1, 1, 0]);

    // Cut 2: entity 20 with 1 triangle entirely above y=0 (slot 1 retains stale bytes from cut 1)
    const cut2 = await cutter.cutMeshes(
      [makeMesh(20, [0, 2, 0, 1, 2, 0, 0, 2, 1], [0, 1, 2])],
      config,
    );
    expect(planeTriangleCounts[1]).toBe(1);
    expect(cut2).toEqual([]);

    // Cut 3: entity 30 with 1 crossing triangle emits only entity 30's segment
    const cut3 = await cutter.cutMeshes(
      [makeMesh(30, [0, -1, 0, 0, 1, 0, 4, 1, 0], [0, 1, 2])],
      config,
    );
    expect(planeTriangleCounts[2]).toBe(1);
    expect(cut3).toHaveLength(1);
    expect(cut3[0].entityId).toBe(30);
    expect(canonicalSegment2D(cut3[0].p0_2d, cut3[0].p1_2d)).toEqual([0, 0, 2, 0]);

    cutter.destroy();
  });

  it('produces order-invariant section segments when a triangle vertex lies on the cut plane (#15598)', async () => {
    expect(SECTION_CUT_SHADER).toMatch(/struct\s+Plane[\s\S]*?triangleCount\s*:\s*u32/);
    expect(SECTION_CUT_SHADER).toMatch(/triIdx\s*>=\s*plane\.triangleCount/);
    expect(SECTION_CUT_SHADER).toMatch(/let\s+viewed\s*=\s*-plane\.flipU\s*;/);
    expect(SECTION_CUT_SHADER).toMatch(/fn\s+sideTransitionPoint\s*\(/);
    expect(SECTION_CUT_SHADER).not.toMatch(/if\s*\(\s*count\s*<\s*2u\s*\)/);

    const A: Vec3 = { x: 0, y: 1, z: 0 };
    const B: Vec3 = { x: 0, y: 0, z: 0 };
    const C: Vec3 = { x: 2, y: -1, z: 0 };
    const permutations: Array<[Vec3, Vec3, Vec3]> = [
      [A, B, C],
      [B, C, A],
      [C, A, B],
      [A, C, B],
      [C, B, A],
      [B, A, C],
    ];

    for (const flipped of [false, true]) {
      const config: SectionPlaneConfig = { axis: 'y', position: 0, flipped };
      const { device } = createMockGpuDevice();
      const cutter = new GPUSectionCutter(device);
      await cutter.initialize(1);

      const cpuRef = intersectTrianglePlane(A, B, C, A.y, B.y, C.y, 1e-5, 1e-5, 1e-5, viewedSide(config));
      if (!cpuRef) throw new Error('expected CPU intersection for on-plane vertex triangle');
      const flipU = flipped ? -1 : 1;
      const expected2d = canonicalSegment2D(
        { x: cpuRef.p0.x * flipU, y: cpuRef.p0.z },
        { x: cpuRef.p1.x * flipU, y: cpuRef.p1.z },
      );

      for (const [v0, v1, v2] of permutations) {
        const segs = await cutter.cutMeshes(
          [makeMesh(42, [v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z], [0, 1, 2])],
          config,
        );
        expect(segs).toHaveLength(1);
        expect(canonicalSegment2D(segs[0].p0_2d, segs[0].p1_2d)).toEqual(expected2d);
      }

      cutter.destroy();
    }
  });

  it('matches CPU plane-side rules for single-vertex touch, on-plane edges, and coplanar triangles (#15598)', async () => {
    const { device } = createMockGpuDevice();
    const cutter = new GPUSectionCutter(device);
    await cutter.initialize(4);

    const config: SectionPlaneConfig = { axis: 'y', position: 0, flipped: false };

    const touchPos = await cutter.cutMeshes([makeMesh(1, [0, 0, 0, 1, 1, 0, 0, 1, 1], [0, 1, 2])], config);
    const touchNeg = await cutter.cutMeshes([makeMesh(2, [0, 0, 0, 1, -1, 0, 0, -1, 1], [0, 1, 2])], config);
    expect(touchPos).toEqual([]);
    expect(touchNeg).toEqual([]);

    const viewedEdge = await cutter.cutMeshes([makeMesh(3, [0, 0, 0, 2, 0, 0, 1, -1, 0], [0, 1, 2])], config);
    const farEdge = await cutter.cutMeshes([makeMesh(4, [0, 0, 0, 2, 0, 0, 1, 1, 0], [0, 1, 2])], config);
    expect(viewedEdge).toHaveLength(1);
    expect(canonicalSegment2D(viewedEdge[0].p0_2d, viewedEdge[0].p1_2d)).toEqual([0, 0, 2, 0]);
    expect(farEdge).toEqual([]);

    const coplanar = await cutter.cutMeshes([makeMesh(5, [0, 0, 0, 1, 0, 0, 0, 0, 1], [0, 1, 2])], config);
    expect(coplanar).toEqual([]);

    cutter.destroy();
  });
});
