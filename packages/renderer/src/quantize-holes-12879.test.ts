/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression for #12879: the bolt holes of a steel plate drew as jagged
 * polygons, and 1 mm clearances between openings distort on the ~1 mm vertex
 * lattice. The kernel's holes and clearances are exact; the lattice is not. An
 * Ø18 mm hole in 36–40 segments has 1.4–1.6 mm edges, and a snapped vertex
 * moves up to 0.85 mm. Snapping barely turns a face and the hole is a sliver of
 * the plate's area, so neither the #9068 nor the #11444 area share caught it.
 * The gate now also counts triangles whose edges distort past 25% (>23%) or
 * 35% (>15%) of their length.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import type { MeshData } from '@ifc-lite/geometry';
import { latticeCollapsesGeometry, latticeLoses, type LatticeLoss } from './quantize.js';
import { mergeGeometry } from './scene-geometry.js';
import { Scene } from './scene.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

type V = [number, number, number];
/** A rotation as its three image axes. */
type Frame = [V, V, V];
const FLAT: Frame = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** Vertical XZ plate rotated 45° in-plane (normal along Y), matching the #12879 report screenshot. */
const VERTICAL_XZ_45: Frame = [[Math.SQRT1_2, 0, Math.SQRT1_2], [-Math.SQRT1_2, 0, Math.SQRT1_2], [0, 1, 0]];
/** Turned 45° about Y out-of-plane. */
const TILTED: Frame = [[Math.SQRT1_2, 0, -Math.SQRT1_2], [0, 1, 0], [Math.SQRT1_2, 0, Math.SQRT1_2]];

/**
 * A square plate `side` x `side` x `thickness` metres with a round hole of `radius` in `segments` (a multiple of 8,
 * so the square's corners are rim directions), turned by `frame` and moved by `off`. Each rim vertex joins the point
 * of the square in its direction, the way a kernel's cap triangulation joins a hole to its outline.
 */
function holedPlate(expressId: number, side: number, thickness: number, radius: number, segments: number, frame: Frame, off: V): MeshData {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const place = (x: number, y: number, z: number, n: V): number => {
    for (let k = 0; k < 3; k++) {
      positions.push(off[k] + x * frame[0][k] + y * frame[1][k] + z * frame[2][k]);
      normals.push(n[0] * frame[0][k] + n[1] * frame[1][k] + n[2] * frame[2][k]);
    }
    return positions.length / 3 - 1;
  };
  const rim: [number, number][] = [], outline: [number, number][] = [];
  for (let s = 0; s < segments; s++) {
    const a = (2 * Math.PI * s) / segments, c = Math.cos(a), d = Math.sin(a);
    rim.push([radius * c, radius * d]);
    const reach = side / 2 / Math.max(Math.abs(c), Math.abs(d));
    outline.push([reach * c, reach * d]);
  }
  const ring = (points: [number, number][], z: number, n: V): number[] => points.map(([x, y]) => place(x, y, z, n));
  for (const [z, up] of [[thickness, 1], [0, -1]] as const) {
    const inner = ring(rim, z, [0, 0, up]), outer = ring(outline, z, [0, 0, up]);
    for (let s = 0; s < segments; s++) {
      const t = (s + 1) % segments;
      const quad = [inner[s], outer[s], outer[t], inner[t]];
      indices.push(...(up > 0 ? [quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]] : [quad[0], quad[2], quad[1], quad[0], quad[3], quad[2]]));
    }
  }
  // The hole's wall faces its axis; the outer walls face out.
  for (const [points, inward] of [[rim, true], [outline, false]] as const) {
    for (let s = 0; s < segments; s++) {
      const t = (s + 1) % segments;
      const [x0, y0] = points[s], [x1, y1] = points[t];
      const l = Math.hypot(y1 - y0, x0 - x1), sign = inward ? -1 : 1;
      const n: V = [sign * (y1 - y0) / l, sign * (x0 - x1) / l, 0];
      const q = [place(x0, y0, 0, n), place(x1, y1, 0, n), place(x1, y1, thickness, n), place(x0, y0, thickness, n)];
      indices.push(...(inward ? [q[0], q[2], q[1], q[0], q[3], q[2]] : [q[0], q[1], q[2], q[0], q[2], q[3]]));
    }
  }
  return {
    expressId,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    color: [0.5, 0.5, 0.5, 1],
    origin: [0, 0, 0],
  };
}

/** A box of `size` metres turned by `frame` at `off`, flat shaded: everyday geometry. */
function box(expressId: number, size: V, frame: Frame, off: V): MeshData {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const side of [0, 1]) {
      const u = (axis + 1) % 3, w = (axis + 2) % 3, base = positions.length / 3;
      for (const [cu, cw] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const local: V = [0, 0, 0];
        local[axis] = side * size[axis]; local[u] = cu * size[u]; local[w] = cw * size[w];
        const n: V = [0, 0, 0]; n[axis] = side ? 1 : -1;
        for (let k = 0; k < 3; k++) {
          positions.push(off[k] + local[0] * frame[0][k] + local[1] * frame[1][k] + local[2] * frame[2][k]);
          normals.push(n[0] * frame[0][k] + n[1] * frame[1][k] + n[2] * frame[2][k]);
        }
      }
      indices.push(...(side ? [base, base + 1, base + 2, base, base + 2, base + 3] : [base, base + 2, base + 1, base, base + 3, base + 2]));
    }
  }
  return {
    expressId,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    color: [0.5, 0.5, 0.5, 1],
    origin: [0, 0, 0],
  };
}

function fakeDevice(): GPUDevice {
  return {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: (desc: GPUBufferDescriptor) => ({ size: desc.size, destroy() {} }),
    createBindGroup: () => ({}),
    queue: { writeBuffer: () => {} },
  } as unknown as GPUDevice;
}
const fakePipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as Parameters<Scene['appendToBatches']>[2];

/** Each batch of a quantized scene holding `meshes`: its entities and whether it quantized. */
function sceneRouting(meshes: MeshData[]): { ids: number[]; quantized: boolean }[] {
  const scene = new Scene();
  scene.setQuantizedBatches(true);
  scene.appendToBatches(meshes, fakeDevice(), fakePipeline);
  return scene.getBatchedMeshes()
    .map((batch) => ({ ids: [...batch.expressIds].sort((a, b) => a - b), quantized: batch.quantized !== undefined }))
    .sort((a, b) => a.ids[0] - b.ids[0]);
}

const STRIDE = 7;
function degrades(...meshes: MeshData[]): boolean {
  const merged = mergeGeometry(meshes, [0, 0, 0]);
  return latticeCollapsesGeometry(merged.vertexData, STRIDE, merged.indices, meshes);
}

/** 32 fixed, unrelated offsets of up to a metre: a mesh's loss depends on where its vertices fall between lattice nodes. */
function offsets(seed: number): V[] {
  const next = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
  return [[0, 0, 0], ...Array.from({ length: 31 }, (): V => [2 * next(), 2 * next(), 2 * next()])];
}

/**
 * A plate (400 x 200 x 10 mm) with two 60 x 60 mm rectangular openings separated by a 1 mm pier,
 * turned by `frame` and moved by `off`. On a rotated vertical plate, the 1 mm pier edges stretch
 * to 1.38–1.95 mm on the ~1 mm lattice (+38% to +95% width distortion).
 */
function oneMmClearancePlate(expressId: number, frame: Frame, off: V): MeshData {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const place = (x: number, y: number, z: number, n: V): number => {
    for (let k = 0; k < 3; k++) {
      positions.push(off[k] + x * frame[0][k] + y * frame[1][k] + z * frame[2][k]);
      normals.push(n[0] * frame[0][k] + n[1] * frame[1][k] + n[2] * frame[2][k]);
    }
    return positions.length / 3 - 1;
  };
  const addQuad = (p0: V, p1: V, p2: V, p3: V, n: V): void => {
    const q = [place(...p0, n), place(...p1, n), place(...p2, n), place(...p3, n)];
    indices.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  };
  const t = 0.01, g = 0.0005; // 1 mm pier: x in [-0.5 mm, +0.5 mm], y in [-30 mm, +30 mm]
  for (const [z, up] of [[t, 1], [0, -1]] as const) {
    const n: V = [0, 0, up];
    const quad = (x0: number, y0: number, x1: number, y1: number) =>
      up > 0 ? addQuad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], n)
        : addQuad([x0, y0, z], [x0, y1, z], [x1, y1, z], [x1, y0, z], n);
    // Watertight strip layout matching the kernel: top and bottom bands split at the 1 mm pier (-g, +g).
    quad(-0.2, 0.03, -g, 0.1);
    quad(-g, 0.03, g, 0.1);
    quad(g, 0.03, 0.2, 0.1);
    quad(-0.2, -0.1, -g, -0.03);
    quad(-g, -0.1, g, -0.03);
    quad(g, -0.1, 0.2, -0.03);
    quad(-0.2, -0.03, -0.0605, 0.03);
    quad(0.0605, -0.03, 0.2, 0.03);
    quad(-g, -0.03, g, 0.03);
  }
  // Outer walls and opening reveal walls (including both sides of the 1 mm pier).
  for (const [x0, y0, x1, y1, n] of [
    [-0.2, -0.1, 0.2, -0.1, [0, -1, 0]], [0.2, -0.1, 0.2, 0.1, [1, 0, 0]],
    [0.2, 0.1, -0.2, 0.1, [0, 1, 0]], [-0.2, 0.1, -0.2, -0.1, [-1, 0, 0]],
    [-g, -0.03, -g, 0.03, [-1, 0, 0]], [g, 0.03, g, -0.03, [1, 0, 0]],
    [-0.0605, 0.03, -0.0605, -0.03, [1, 0, 0]], [0.0605, -0.03, 0.0605, 0.03, [-1, 0, 0]],
  ] as [number, number, number, number, V][]) {
    addQuad([x0, y0, 0], [x1, y1, 0], [x1, y1, t], [x0, y0, t], n);
  }
  return {
    expressId,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    color: [0.5, 0.5, 0.5, 1],
    origin: [0, 0, 0],
  };
}

describe('lattice edge distortion guard (#12879)', () => {
  it('keeps a plate with an Ø18 mm bolt hole off the lattice, flat, vertical-45° or tilted, at 36 or 40 segments', () => {
    for (const [name, frame] of [['flat', FLAT], ['vertical-XZ-45', VERTICAL_XZ_45], ['tilted', TILTED]] as const) {
      for (const segs of [36, 40]) {
        for (const off of offsets(12879)) {
          assert.strictEqual(degrades(holedPlate(1, 0.06, 0.01, 0.009, segs, frame, off)), true, `${name} ${segs}seg plate at ${off}`);
        }
      }
    }
  });

  it('keeps a rotated plate with a 1 mm clearance between two rectangular openings off the lattice', () => {
    for (const off of offsets(12881)) {
      assert.strictEqual(degrades(oneMmClearancePlate(1, VERTICAL_XZ_45, off)), true, `1 mm clearance plate at ${off}`);
    }
  });

  it('keeps everyday geometry on the lattice', () => {
    for (const off of offsets(7941)) {
      // A 60 mm square plate without a hole, and a 5 m wall: long edges, which the lattice moves by a sliver of their length.
      assert.strictEqual(degrades(box(1, [0.06, 0.06, 0.01], TILTED, off)), false, `plain plate at ${off}`);
      assert.strictEqual(degrades(box(2, [5, 0.2, 3], FLAT, off)), false, `wall at ${off}`);
    }
    // An Ø40 mm hole in the same 40 segments has 3.1 mm edges: the lattice moves few of them by over a quarter.
    for (const off of offsets(12880)) {
      assert.strictEqual(degrades(holedPlate(3, 0.2, 0.01, 0.02, 40, FLAT, off)), false, `Ø40 mm hole at ${off}`);
    }
  });

  it('routes the holed plate to an f32 bucket of its own, so a box of its colour still quantizes', () => {
    const plate = holedPlate(1, 0.06, 0.01, 0.009, 40, TILTED, [1.23431, 0.56747, 0.89013]);
    const wall = box(2, [5, 0.2, 3], FLAT, [0.00031, 0.00047, 0.00013]);
    assert.deepStrictEqual(sceneRouting([wall]), [{ ids: [2], quantized: true }], 'sanity: the wall alone quantizes');
    assert.deepStrictEqual(sceneRouting([plate, wall]), [{ ids: [1], quantized: false }, { ids: [2], quantized: true }]);
  });

  it('keeps LatticeLoss backward-compatible for callers constructing the original 3-field shape', () => {
    const legacy: LatticeLoss = { area: 1, collapsed: 0, turned: 0 };
    assert.strictEqual(latticeLoses(legacy), false);
  });
});
