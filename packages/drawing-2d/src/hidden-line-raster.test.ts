/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The depth raster writes the same four buffers, bit for bit, as the plain loop it replaced (#15259): every vertex
 * transformed per triangle corner, every pixel of a triangle's box tested. `plainRasterize` is that loop.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import type { Bounds2D, SectionPlaneConfig } from './types.js';
import { createDepthRaster, ownerKey, rasterizeOccluders, type DepthRaster } from './hidden-line-raster.js';
import { projectPointForPlane, signedDepth } from './projection-depth.js';
import { barycentricCoords, getVertex, MIN_PIXEL_AREA, OPAQUE_ALPHA, pixelArea2 } from './raster-core.js';

const BIAS = 0.001;
const DEPTH = 10;

function plainRasterize(r: DepthRaster, meshes: readonly MeshData[], plane: SectionPlaneConfig): void {
  const { width, height, bounds: b } = r;
  const inWindow = (d: number) => d >= 0 && d <= DEPTH;
  for (const { positions, indices, origin, color, modelIndex, expressId } of meshes) {
    if (color[3] < OPAQUE_ALPHA) continue;
    for (let t = 0; t < indices.length / 3; t++) {
      const [p0, p1, p2] = [0, 1, 2].map((k) => {
        const v = getVertex(positions, indices[t * 3 + k], origin);
        const uv = projectPointForPlane(v, plane);
        return { x: ((uv.x - b.min.x) / (b.max.x - b.min.x)) * (width - 1),
          y: ((uv.y - b.min.y) / (b.max.y - b.min.y)) * (height - 1), depth: -signedDepth(v, plane) };
      });
      if (!inWindow(p0.depth) && !inWindow(p1.depth) && !inWindow(p2.depth)) continue;
      const cross = pixelArea2(p0, p1, p2);
      if (!(Math.abs(cross) > MIN_PIXEL_AREA)) continue;
      const e1 = p1.depth - p0.depth, e2 = p2.depth - p0.depth;
      const gx = Math.fround((e1 * (p2.y - p0.y) - e2 * (p1.y - p0.y)) / cross);
      const gy = Math.fround((e2 * (p1.x - p0.x) - e1 * (p2.x - p0.x)) / cross);
      const maxX = Math.min(width - 1, Math.ceil(Math.max(p0.x, p1.x, p2.x)));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(p0.y, p1.y, p2.y)));
      for (let y = Math.max(0, Math.floor(Math.min(p0.y, p1.y, p2.y))); y <= maxY; y++) {
        for (let x = Math.max(0, Math.floor(Math.min(p0.x, p1.x, p2.x))); x <= maxX; x++) {
          const { u, v, w } = barycentricCoords(x + 0.5, y + 0.5, p0, p1, p2);
          if (!(u >= 0 && v >= 0 && w >= 0)) continue;
          const depth = u * p0.depth + v * p1.depth + w * p2.depth;
          if (!(depth < -BIAS)) plainRetain(r, (y * width + x) * 4, [Math.fround(depth), ownerKey(modelIndex, expressId), gx, gy]);
        }
      }
    }
  }
}

type Face = [depth: number, owner: number, gx: number, gy: number];

/** Slots 0..2: the three nearest faces. Slot 3: the nearest face of an element other than slot 0's. */
function plainRetain(r: DepthRaster, first: number, face: Face): void {
  const read = (s: number): Face => [r.depths[s], r.owners[s], r.gradX[s], r.gradY[s]];
  const write = (s: number, f: Face) => { [r.depths[s], r.owners[s], r.gradX[s], r.gradY[s]] = f; };
  if (face[1] !== r.owners[first]) {
    if (face[0] < r.depths[first]) write(first + 3, read(first));
    else if (face[0] < r.depths[first + 3]) write(first + 3, face);
  }
  for (let s = first; s < first + 3; s++) {
    const held = read(s);
    if (face.every((value, i) => value === held[i])) return;
    if (face[0] >= held[0]) continue;
    write(s, face);
    if (held[0] === Infinity) return;
    face = held;
  }
}

const rect = (width: number, height: number): Bounds2D => ({ min: { x: 0, y: 0 }, max: { x: width, y: height } });
const bytes = (a: Float32Array | Float64Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);

/** Rasterizes `meshes` both ways; returns how many pixels hold a face. */
function expectSame(meshes: MeshData[], plane: SectionPlaneConfig, bounds: Bounds2D, resolution: number, label: string, maxPixelSize = 0): number {
  const size = { resolution, maxPixelSize, maxPixels: 1 << 20 };
  const actual = createDepthRaster(bounds, size)!, expected = createDepthRaster(bounds, size)!;
  rasterizeOccluders(actual, meshes, plane, DEPTH, BIAS);
  plainRasterize(expected, meshes, plane);
  for (const buffer of ['depths', 'owners', 'gradX', 'gradY'] as const) {
    if (!bytes(actual[buffer]).equals(bytes(expected[buffer]))) expect.fail(`${label}: ${buffer} differs`);
  }
  let covered = 0;
  for (let i = 0; i < expected.owners.length; i += 4) if (expected.owners[i] !== -1) covered++;
  return covered;
}

function mesh(positions: ArrayLike<number>, indices: ArrayLike<number>, extra: Partial<MeshData> = {}): MeshData {
  return { expressId: 1, ifcType: 'IfcWall', modelIndex: 0, positions: new Float32Array(positions), normals: new Float32Array(0),
    indices: new Uint32Array(indices), color: [1, 1, 1, 1], ...extra };
}

/** Deterministic random numbers in [0, 1). */
function randomSource(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Corner = [x: number, y: number];
type Shape = (r: () => number, w: number, h: number) => Corner[];
const at = (r: () => number, w: number, h: number): Corner => [r() * w, r() * h];
/** Two far corners and a third one `off` away from the line between them. */
const sliver = (r: () => number, w: number, h: number, off: number): Corner[] => {
  const a = at(r, w, h), b = at(r, w, h), t = r() * 1.2 - 0.1;
  return [a, b, [a[0] + (b[0] - a[0]) * t + off * (r() - 0.5), a[1] + (b[1] - a[1]) * t + off * (r() - 0.5)]];
};
const three = (corner: () => Corner): Corner[] => [corner(), corner(), corner()];
/** Triangles in pixel units over a `w` x `h` raster. */
const SHAPES: Record<string, Shape> = {
  ordinary: (r, w, h) => three(() => at(r, w, h)),
  integer: (r, w, h) => three(() => at(r, w, h).map(Math.round) as Corner),
  // Pixel centres: corners and edges pass exactly through the tested points.
  'half-integer': (r, w, h) => three(() => at(r, w, h).map((c) => Math.floor(c) + 0.5) as Corner),
  tiny: (r, w, h) => { const c = at(r, w, h); return three(() => [c[0] + r() * 0.8, c[1] + r() * 0.8]); },
  thin: (r, w, h) => sliver(r, w, h, 0.2),
  needle: (r, w, h) => sliver(r, w, h, 10 ** (-2 - 4 * r())),
  'edge-on': (r, w, h) => sliver(r, w, h, 0),
  huge: (r) => three(() => [(r() - 0.5) * 1e5, (r() - 0.5) * 1e5]),
  enormous: (r) => three(() => [(r() - 0.5) * 1e12, (r() - 0.5) * 1e12]),
  'off-screen': (r, w, h) => three(() => [(r() * 3 - 1) * w, (r() * 3 - 1) * h]),
  'one side axis-parallel': (r, w, h) => { const [a, b, c] = three(() => at(r, w, h)); return r() < 0.5 ? [a, [b[0], a[1]], c] : [a, [a[0], b[1]], c]; },
};

describe('depth raster against the plain loop (#15259)', () => {
  const plane: SectionPlaneConfig = { axis: 'z', position: 0, flipped: false };
  for (const [name, shape] of Object.entries(SHAPES)) {
    it(`fills the same buffers from ${name} triangles`, () => {
      const r = randomSource(name.length * 7919);
      let covered = 0;
      for (let round = 0; round < 200; round++) {
        // Every fourth raster is long, where a needle's weights carry the most rounding.
        const [w, h] = round % 4 === 0 ? [1023, 7] : [47, 47];
        const meshes = Array.from({ length: 4 }, (_, m) => {
          const flat = r() < 0.4 ? -Math.ceil(r() * 3) : 0; // faces of several owners at one equal depth
          const positions: number[] = [];
          for (let t = 0; t < 6; t++) for (const [x, y] of shape(r, w, h)) positions.push(x, y, flat || 2 - r() * 14);
          // Six triangles of their own corners, then six that share edges with them.
          const indices = Array.from({ length: 36 }, (_, i) => (i < 18 ? i : Math.floor(r() * 18)));
          return mesh(positions, indices, { expressId: 1 + (m % 3) });
        });
        covered += expectSame(meshes, plane, rect(w, h), w + 1, `${name} ${round}`);
      }
      if (name !== 'edge-on') expect(covered, 'the triangles must cover something').toBeGreaterThan(200);
    });
  }

  it('agrees for every plane, far origins, caller bounds and finer pixels', () => {
    const r = randomSource(5);
    const s = Math.SQRT1_2;
    const customPlane = { normal: { x: s, y: 0, z: s }, distance: 0, origin: { x: 0, y: 0, z: 0 },
      tangent: { x: -s, y: 0, z: s }, bitangent: { x: 0, y: 1, z: 0 } };
    let covered = 0;
    for (const far of [0, 5e6]) for (const axis of ['x', 'y', 'z'] as const) for (const flipped of [false, true]) for (const custom of [false, true]) {
      if (far && custom) continue; // the custom plane stays at the origin
      const meshes = Array.from({ length: 12 }, (_, i) => mesh(Array.from({ length: 90 }, () => r() * 12 - 6),
        Array.from({ length: 90 }, () => Math.floor(r() * 30)), { expressId: i, modelIndex: i % 2, ...(far || i % 2 ? { origin: [far, far, far] as [number, number, number] } : {}) }));
      const p: SectionPlaneConfig = { axis, position: far, flipped, ...(custom ? { customPlane } : {}) };
      const u = flipped && !custom ? -far : far;
      const bounds = { min: { x: u - 7, y: far - 7 }, max: { x: u + 5, y: far + 7 } };
      for (const pixel of [0, 0.1]) covered += expectSame(meshes, p, bounds, 64, `${far} ${axis} ${flipped} ${custom}`, pixel);
    }
    expect(covered).toBeGreaterThan(10_000);
  });

  it('agrees for damaged, translucent and empty meshes, and keeps nothing of the mesh before', () => {
    const r = randomSource(11);
    const large = mesh(Array.from({ length: 300 }, (_, i) => (i % 3 === 2 ? -1 - r() : r() * 47)), Array.from({ length: 300 }, () => Math.floor(r() * 100)));
    const bad = [NaN, Infinity, -Infinity, 3e38];
    for (let round = 0; round < 300; round++) {
      const positions = Array.from({ length: 36 }, (_, i) => (i % 3 === 2 ? -r() * 4 : r() * 47));
      // A broken x or y drops a triangle; a broken depth alone can still reach the buffer.
      for (let k = 0; k < round % 4; k++) positions[Math.floor(r() * 36)] = bad[Math.floor(r() * 4)];
      const damaged = mesh(positions.slice(0, 36 - (round % 3)), // the last vertex may lack its depth, or y too
        Array.from({ length: 30 + (round % 3) }, () => Math.floor(r() * (round % 2 ? 12 : 16)))); // 12..15 name no vertex
      const glass = mesh(positions, [0, 1, 2], { expressId: 9, color: [1, 1, 1, 0.3] });
      const after = mesh(Array.from({ length: 27 }, (_, i) => (i % 3 === 2 ? -r() * 4 : r() * 47)), [0, 1, 2, 3, 4, 5, 6, 7, 8], { expressId: 3 });
      expectSame([large, damaged, glass, mesh([], []), mesh([], [0, 1, 2]), after], plane, rect(47, 47), 48, `damaged ${round}`);
    }
  });
});

describe('vertex work of the depth raster (#15259)', () => {
  /** `positions` that count the coordinates read from them. */
  function counted(source: MeshData): { mesh: MeshData; reads: () => number } {
    let reads = 0;
    const positions = new Proxy(source.positions, {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, target);
      },
    });
    return { mesh: { ...source, positions }, reads: () => reads };
  }
  const draw = (m: MeshData) => {
    const raster = createDepthRaster(rect(40, 40), { resolution: 41, maxPixelSize: 0, maxPixels: 0 })!;
    rasterizeOccluders(raster, [m], { axis: 'z', position: 0, flipped: false }, DEPTH, BIAS);
    return raster;
  };

  it('reads a shared vertex for the mesh, not again for every triangle on it', () => {
    const n = 21; // a 20 x 20 grid of quads: 800 triangles on 441 vertices
    const positions: number[] = [], indices: number[] = [];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) positions.push(x * 2, y * 2, -1);
    for (let y = 0; y + 1 < n; y++) for (let x = 0; x + 1 < n; x++) {
      const a = y * n + x;
      indices.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
    }
    const grid = counted(mesh(positions, indices));
    expect(draw(grid.mesh).depths[0]).toBe(1);
    // Three coordinates, once for the depth and once for the place in the drawing.
    expect(grid.reads()).toBeLessThanOrEqual(n * n * 3 * 2);
  });

  it('reads only the named vertices of a large shared array', () => {
    const positions = new Float32Array(3 * 200_000);
    positions.set([0, 0, -1, 40, 0, -1, 0, 40, -1], 3 * 150_000);
    const chunk = counted(mesh(positions, [150_000, 150_001, 150_002]));
    expect(draw(chunk.mesh).depths[0]).toBe(1);
    expect(chunk.reads()).toBeLessThanOrEqual(3 * 3 * 2);
  });
});
