/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it } from 'vitest';
import { COMPACT_FLAT_NORMAL_BIT, COMPACT_RECORD_BYTES, COMPACT_TABLE_STRIDE, compactBounds, type CompactPayload } from './compact-geometry.js';
import {
  absorbCompactExactBounds,
  adoptCompactMeshes,
  boundsView,
  decodeCompactMesh,
  decodeCompactPositionsIndices,
  decodeCompactPositionsIndicesInto,
  processBatchBounds,
  type CompactDecodeArena,
} from './compact-shell.js';
import * as compactMesh from './compact-mesh.js';
import { compactDecodedArrays, compactHydrationStats, copyMeshShell, loadCompactGeometry, materializeCompactMesh, meshTriangleCount, meshVertexCount } from './compact-mesh.js';
import { CoordinateHandler } from './coordinate-handler.js';
import type { MeshData } from './types.js';

// A compact payload built in JavaScript in the layout the wasm encoder writes (level 10, one window
// per mesh starting 1 m below its minimum corner). Not an encoder: no welding, levels or refusals.
interface TestCompactMesh {
  expressId: number;
  /** World corners (origin already added), xyz per vertex. */
  vertices: readonly (readonly [number, number, number])[];
  /** One normal per vertex. */
  normals: readonly (readonly [number, number, number])[];
  triangles: readonly (readonly [number, number, number])[];
}

function octEncode(n: readonly [number, number, number]): number {
  const l1 = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]) || 1;
  let ox = n[0] / l1, oy = n[1] / l1;
  if (n[2] < 0) {
    const tx = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1), ty = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
    ox = tx; oy = ty;
  }
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round((v * 0.5 + 0.5) * 255)));
  return (byte(ox) << 8) | byte(oy);
}

function buildTestCompactPayload(meshes: readonly TestCompactMesh[], level = 10): CompactPayload {
  const scale = 2 ** level;
  const vertexTotal = meshes.reduce((n, m) => n + m.vertices.length, 0);
  const indexTotal = meshes.reduce((n, m) => n + m.triangles.length * 3, 0);
  const payload: CompactPayload = {
    records: new Uint8Array(vertexTotal * COMPACT_RECORD_BYTES),
    indices: new Uint16Array(indexTotal),
    table: new Uint32Array(meshes.length * COMPACT_TABLE_STRIDE),
    windows: new Float64Array(meshes.length * 3),
    bounds: new Float64Array(meshes.length * 6),
    cells: new Int32Array(meshes.length * 3),
  };
  const view = new DataView(payload.records.buffer);
  let vertexAt = 0, indexAt = 0;
  meshes.forEach((mesh, row) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.vertices) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], v[a]); max[a] = Math.max(max[a], v[a]); }
    const window = min.map((v) => Math.floor(v * scale) - scale);
    payload.table.set([row, vertexAt, mesh.vertices.length, indexAt, mesh.triangles.length * 3, level, mesh.vertices.length], row * COMPACT_TABLE_STRIDE);
    payload.windows.set(window, row * 3);
    payload.bounds.set([...min, ...max], row * 6);
    payload.cells.set(window.map((w) => Math.floor(w / (32 * 1024))), row * 3);
    mesh.vertices.forEach((v, i) => {
      const at = (vertexAt + i) * COMPACT_RECORD_BYTES;
      for (let a = 0; a < 3; a++) view.setUint16(at + a * 2, Math.round(v[a] * scale) - window[a], true);
      view.setUint16(at + 6, octEncode(mesh.normals[i]), true);
      view.setUint32(at + 8, mesh.expressId & 0x00ffffff, true);
    });
    for (const t of mesh.triangles) { payload.indices.set(t, indexAt); indexAt += 3; }
    vertexAt += mesh.vertices.length;
  });
  return payload;
}

/** An axis box `[x, y, z]` .. `[x + s, y + s, z + s]` with welded corners and outward corner normals. */
function testCompactBox(expressId: number, at: readonly [number, number, number], s: number): TestCompactMesh {
  const vertices: [number, number, number][] = [], normals: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const bit = [i & 1, (i >> 1) & 1, (i >> 2) & 1];
    vertices.push([at[0] + bit[0] * s, at[1] + bit[1] * s, at[2] + bit[2] * s]);
    normals.push([bit[0] * 2 - 1, bit[1] * 2 - 1, bit[2] * 2 - 1]);
  }
  // Two triangles per face, wound outward.
  const triangles: [number, number, number][] = [
    [0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4],
    [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5],
  ];
  return { expressId, vertices, normals, triangles };
}

/** What a worker posts for `boxes`: shells with empty arrays and wire refs into one payload. */
function workerBatch(boxes: readonly TestCompactMesh[], origin?: [number, number, number]): { meshes: MeshData[]; payload: CompactPayload } {
  const payload = buildTestCompactPayload(boxes);
  const meshes = boxes.map((box, row) => ({
    expressId: box.expressId, positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0),
    color: [0.5, 0.5, 0.5, 1] as [number, number, number, number], ...(origin ? { origin } : {}),
    compact: { batch: 0, row },
  })) as unknown as MeshData[];
  return { meshes, payload };
}

function adopted(boxes: readonly TestCompactMesh[], origin?: [number, number, number]): MeshData[] {
  const { meshes, payload } = workerBatch(boxes, origin);
  adoptCompactMeshes(meshes, [payload]);
  return meshes;
}

/** Meshes and triangles decoded since the current test began (the counter is realm-wide). */
let before = { meshes: 0, triangles: 0 };
const decoded = () => ({ meshes: compactHydrationStats().meshes - before.meshes, triangles: compactHydrationStats().triangles - before.triangles });
beforeEach(() => { before = compactHydrationStats(); });

describe('decodeCompactMesh', () => {
  it('returns flat triangles on the lattice, relative to the origin, with outward face normals', () => {
    const box = testCompactBox(7, [10.25, -3.5, 2], 1.5);
    const origin: [number, number, number] = [10, -4, 2];
    const decoded = decodeCompactMesh({ payload: buildTestCompactPayload([box]), row: 0 }, origin);
    expect(decoded.indices.length).toBe(36);
    expect(decoded.positions.length).toBe(36 * 3);
    const centre = [11, -2.75, 2.75];
    for (let t = 0; t < 36; t += 3) {
      const corner = (k: number, a: number) => decoded.positions[(t + k) * 3 + a] + origin[a];
      // Every corner is a box corner, exactly (the test box lies on the lattice).
      for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) expect([box.vertices[0][a], box.vertices[7][a]]).toContain(corner(k, a));
      // One unit normal per triangle, pointing away from the box centre.
      const n = [decoded.normals[t * 3], decoded.normals[t * 3 + 1], decoded.normals[t * 3 + 2]];
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 6);
      const away = [0, 1, 2].reduce((sum, a) => sum + n[a] * ((corner(0, a) + corner(1, a) + corner(2, a)) / 3 - centre[a]), 0);
      expect(away).toBeGreaterThan(0);
      for (let k = 1; k < 3; k++) for (let a = 0; a < 3; a++) expect(decoded.normals[(t + k) * 3 + a]).toBe(n[a]);
    }
  });

  it('orients a face by its stored normals, not by its winding', () => {
    const box = testCompactBox(1, [0, 0, 0], 1);
    const inward = { ...box, triangles: box.triangles.map(([a, b, c]) => [a, c, b] as [number, number, number]) };
    const decoded = decodeCompactMesh({ payload: buildTestCompactPayload([inward]), row: 0 });
    // First triangle is the z = 0 face: its normal still points to -z although the winding now says +z.
    expect(Array.from(decoded.normals.subarray(0, 3), (v) => v + 0)).toEqual([0, 0, -1]); // + 0: no negative zero
  });

  it('orients a face by its leading vertex alone under the flat bit, as the shader does across a hard edge', () => {
    // The z = 0 face's first triangle [0, 2, 1]: its leading vertex stores -z with the flat bit; the other
    // two store a neighbouring face's +z (a welded vertex shared across a hard edge), which outvotes it.
    const box = testCompactBox(1, [0, 0, 0], 1);
    const tri = box.triangles[0];
    const normals = box.normals.map((n, i) => (i === tri[0] ? [0, 0, -1] : i === tri[1] || i === tri[2] ? [0, 0, 1] : n) as [number, number, number]);
    const payload = buildTestCompactPayload([{ ...box, normals }]);
    const view = new DataView(payload.records.buffer);
    const lead = tri[0] * COMPACT_RECORD_BYTES + 6;
    view.setUint16(lead, view.getUint16(lead, true) | COMPACT_FLAT_NORMAL_BIT, true);
    for (const v of [tri[1], tri[2]]) view.setUint16(v * COMPACT_RECORD_BYTES + 6, view.getUint16(v * COMPACT_RECORD_BYTES + 6, true) & ~COMPACT_FLAT_NORMAL_BIT, true);
    const decoded = decodeCompactMesh({ payload: { ...payload, normalModes: true }, row: 0 });
    // Under the flat bit all three corners take the leading vertex's normal.
    for (let k = 0; k < 3; k++) expect(Array.from(decoded.normals.subarray(decoded.indices[k] * 3, decoded.indices[k] * 3 + 3), (v) => v + 0)).toEqual([0, 0, -1]);
    // A payload without orientation modes (an older encoder) reads the same records as welded sums.
    expect(decodeCompactMesh({ payload, row: 0 }).normals[2]).toBe(1);
  });

  it('gives each corner of an interpolated triangle its own authored normal, as the f32 source shaded it', () => {
    // A smooth triangle: three different corner normals and no flat bit. The face normal would flatten them.
    const box = testCompactBox(1, [0, 0, 0], 1);
    const tri = box.triangles[0];
    const own: [number, number, number][] = [[0.6, 0, -0.8], [0, 0.6, -0.8], [0, 0, -1]];
    const normals = box.normals.map((n, i) => (tri.includes(i) ? own[tri.indexOf(i)] : n) as [number, number, number]);
    const payload = buildTestCompactPayload([{ ...box, normals }]);
    const view = new DataView(payload.records.buffer);
    for (const v of tri) view.setUint16(v * COMPACT_RECORD_BYTES + 6, view.getUint16(v * COMPACT_RECORD_BYTES + 6, true) & ~COMPACT_FLAT_NORMAL_BIT, true);
    const decoded = decodeCompactMesh({ payload: { ...payload, normalModes: true }, row: 0 });
    for (let k = 0; k < 3; k++) {
      const n = decoded.normals.subarray(decoded.indices[k] * 3, decoded.indices[k] * 3 + 3);
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 6);
      for (let axis = 0; axis < 3; axis++) expect(n[axis]).toBeCloseTo(own[k][axis], 1); // within the oct code's error
    }
  });
});

describe('decodeCompactMesh with orientation modes', () => {
  // #11907: a demoted page group decodes to buckets. Unwelded (three vertices per triangle) it took more GPU memory
  // than its f32 source, so corners that read the same record and the same normal share a vertex.
  const modesBox = (flat: boolean) => {
    const box = testCompactBox(1, [0.5, 1, -2], 1);
    const payload = buildTestCompactPayload([box]);
    const view = new DataView(payload.records.buffer);
    for (let v = 0; v < box.vertices.length; v++) {
      const at = v * COMPACT_RECORD_BYTES + 6, code = view.getUint16(at, true);
      view.setUint16(at, flat ? code | COMPACT_FLAT_NORMAL_BIT : code & ~COMPACT_FLAT_NORMAL_BIT, true);
    }
    return { box, payload: { ...payload, normalModes: true as const } };
  };
  const cornerOf = (d: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }, i: number) => ({
    p: Array.from(d.positions.subarray(d.indices[i] * 3, d.indices[i] * 3 + 3)), n: Array.from(d.normals.subarray(d.indices[i] * 3, d.indices[i] * 3 + 3)),
  });

  it('shares a vertex between corners of one record and normal: a smooth box decodes to its eight corners', () => {
    const { box, payload } = modesBox(false);
    const decoded = decodeCompactMesh({ payload, row: 0 });
    expect(decoded.indices.length).toBe(36);
    expect(decoded.positions.length).toBe(8 * 3);
    expect(decoded.normals.length).toBe(8 * 3);
    box.triangles.flat().forEach((record, i) => expect(cornerOf(decoded, i).p).toEqual(box.vertices[record]));
  });

  it('gives every corner of a flat triangle its leading record\'s normal, sharing only within that pairing', () => {
    const { box, payload } = modesBox(true);
    const decoded = decodeCompactMesh({ payload, row: 0 });
    const pairs = new Set(box.triangles.flatMap(([a, b, c]) => [`${a}/${a}`, `${b}/${a}`, `${c}/${a}`]));
    expect(decoded.positions.length).toBe(pairs.size * 3);
    for (let t = 0; t < 36; t += 3) {
      const lead = cornerOf(decoded, t).n;
      for (let k = 0; k < 3; k++) {
        expect(cornerOf(decoded, t + k).p).toEqual(box.vertices[box.triangles[t / 3][k]]);
        expect(cornerOf(decoded, t + k).n).toEqual(lead);
      }
    }
  });
});

describe('compact shells', () => {
  it('decode on first read, once, and count it', () => {
    const [mesh] = adopted([testCompactBox(3, [0, 0, 0], 2)]);
    expect(decoded()).toEqual({ meshes: 0, triangles: 0 });
    expect(meshTriangleCount(mesh)).toBe(12);
    expect(meshVertexCount(mesh)).toBe(8);
    expect(decoded().meshes).toBe(0);
    const positions = mesh.positions;
    expect(positions.length).toBe(36 * 3);
    expect(mesh.positions).toBe(positions);
    expect(mesh.indices.length).toBe(36);
    expect(decoded()).toEqual({ meshes: 1, triangles: 12 });
  });

  it('leave a mesh the worker did not tag alone', () => {
    const { meshes, payload } = workerBatch([testCompactBox(3, [0, 0, 0], 2)]);
    const plain: MeshData = { expressId: 9, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3), color: [1, 1, 1, 1] };
    adoptCompactMeshes([plain, ...meshes], [payload]);
    expect(plain.compact).toBeUndefined();
    expect(plain.positions.length).toBe(9);
    expect(meshes[0].compact).toMatchObject({ payload, row: 0 });
  });

  it('spread into a plain f32 mesh without the row', () => {
    const [mesh] = adopted([testCompactBox(3, [0, 0, 0], 2)]);
    const copy = { ...mesh, color: [1, 0, 0, 1] as [number, number, number, number] };
    expect(copy.compact).toBeUndefined();
    expect(copy.positions).toBeInstanceOf(Float32Array);
    expect(copy.positions.length).toBe(36 * 3);
    expect(Object.getOwnPropertyDescriptor(copy, 'positions')?.get).toBeUndefined();
    expect(mesh.compact).toBeDefined();
  });

  it('copy as shells without decoding, and share one decode', () => {
    const [mesh] = adopted([testCompactBox(3, [1, 2, 3], 2)], [1, 2, 3]);
    const copy = copyMeshShell(mesh);
    copy.origin = [101, 2, 3]; // a placed copy: same local positions, moved frame
    expect(copy.compact).toBe(mesh.compact);
    expect(decoded().meshes).toBe(0);
    expect(copy.positions).toBe(mesh.positions);
    expect(decoded().meshes).toBe(1);
    expect(Math.min(...copy.positions)).toBe(0);
  });

  it('stop being compact when their geometry is replaced', () => {
    const [mesh] = adopted([testCompactBox(3, [0, 0, 0], 2)]);
    mesh.indices = new Uint32Array(0);
    expect(mesh.compact).toBeUndefined();
    // The row no longer speaks for the mesh: it draws what it now holds.
    expect(meshTriangleCount(mesh)).toBe(0);
    expect(mesh.positions.length).toBe(36 * 3);
    expect(Object.getOwnPropertyDescriptor(mesh, 'positions')?.get).toBeUndefined();
  });

  it('carry no source-corner provenance: a decode cannot be mapped back to source corners', () => {
    const { meshes, payload } = workerBatch([testCompactBox(3, [0, 0, 0], 2)]);
    meshes[0].appearanceSource = { kind: 'canonical-item', indices: meshes[0].indices, sourceIndices: meshes[0].indices };
    adoptCompactMeshes(meshes, [payload]);
    expect(meshes[0].appearanceSource).toBeUndefined();
  });

  it('report the decode a read left on the shell, shared with its copies, without decoding to measure it', async () => {
    await loadCompactGeometry(); // the accessor answers through the loaded shell module
    const [mesh] = adopted([testCompactBox(3, [0, 0, 0], 2)]);
    const copy = copyMeshShell(mesh);
    const before = compactHydrationStats().meshes;
    expect(compactDecodedArrays(mesh)).toEqual([]);
    expect(compactHydrationStats().meshes, 'measuring decoded nothing').toBe(before);
    const positions = copy.positions; // a consumer's read (e.g. a bucket restore of a copy)
    expect(compactDecodedArrays(mesh).map((a) => a.buffer)).toEqual([positions.buffer, mesh.normals.buffer, mesh.indices.buffer]);
  });

  it('materialize into an ordinary mesh', () => {
    const [mesh] = adopted([testCompactBox(3, [0, 0, 0], 2)]);
    materializeCompactMesh(mesh);
    expect(mesh.compact).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(mesh, 'indices')?.value).toBeInstanceOf(Uint32Array);
    expect(meshTriangleCount(mesh)).toBe(12);
    materializeCompactMesh(mesh); // no-op
    expect(decoded().meshes).toBe(1);
  });
});

describe('bounds without decoding', () => {
  it('stands a shell in by its box', () => {
    const meshes = adopted([testCompactBox(3, [100.5, 0, -7], 2)]);
    const plain: MeshData = { expressId: 9, positions: new Float32Array([0, 0, 0, 1, 1, 1, 2, 0, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] };
    const view = boundsView([plain, ...meshes], [1e7, 1e5]);
    expect(view[0]).toBe(plain);
    const o = view[1].origin!;
    const corners = [0, 3].map((v) => [0, 1, 2].map((a) => o[a] + view[1].positions[v + a]));
    expect(corners).toEqual([[100.5, 0, -7], [102.5, 2, -5]]);
    expect(Array.from(compactBounds(meshes[0].compact!))).toEqual([100.5, 0, -7, 102.5, 2, -5]);
    expect(boundsView([plain], [1e7])[0]).toBe(plain);
    expect(decoded().meshes).toBe(0);
  });

  it('feeds the coordinate handler the same bounds a decoded mesh gives', () => {
    const handler = new CoordinateHandler();
    const meshes = adopted([testCompactBox(3, [4, 5, 6], 2), testCompactBox(4, [-3, 0, 0], 1)]);
    processBatchBounds(handler, meshes);
    const info = handler.getCurrentCoordinateInfo()!;
    expect(info.originalBounds.min).toEqual({ x: -3, y: 0, z: 0 });
    expect(info.originalBounds.max).toEqual({ x: 6, y: 7, z: 8 });
    expect(decoded().meshes).toBe(0);
    expect(meshes.every((mesh) => mesh.compact)).toBe(true);
  });

  it('measures a shell across the 100 km limit by its vertices, without keeping the decode', () => {
    // The corners of its box are (99998, 0, 0) and (100001, 5, 1): the second lies outside, and with it y = 5.
    const [shell] = adopted([{ expressId: 1, vertices: [[99_998, 0, 0], [99_999, 5, 0], [100_001, 0, 1]],
      normals: [[0, 0, 1], [0, 0, 1], [0, 0, 1]], triangles: [[0, 1, 2]] }]);
    const before = compactHydrationStats();
    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, { x: 2_600_000, y: 1_200_000, z: 0 });
    processBatchBounds(handler, [shell]);
    expect(handler.getFinalCoordinateInfo().shiftedBounds).toEqual({ min: { x: 99_998, y: 0, z: 0 }, max: { x: 99_999, y: 5, z: 0 } });
    expect(compactHydrationStats()).toEqual(before);
  });

  it('reads no vertex for the 100 km limit in a model that was not moved', () => {
    const across = () => adopted([{ expressId: 1, vertices: [[99_998, 0, 0], [99_999, 5, 0], [100_001, 0, 1]],
      normals: [[0, 0, 1], [0, 0, 1], [0, 0, 1]], triangles: [[0, 1, 2]] }]);
    const standIn = (rtc: { x: number; y: number; z: number } | null) => {
      const handler = new CoordinateHandler();
      handler.setWasmMetadata(1, rtc);
      return boundsView(across(), handler.boundsLimits())[0].positions.length / 3;
    };
    expect(standIn(null), 'two corners of its box').toBe(2);
    expect(standIn({ x: 2_600_000, y: 1_200_000, z: 0 }), 'its three vertices').toBe(3);
  });

  it('stands every shell in by its box for a caller that names no limits', () => {
    const across = () => adopted([{ expressId: 1, vertices: [[99_998, 0, 0], [99_999, 5, 0], [100_001, 0, 1]],
      normals: [[0, 0, 1], [0, 0, 1], [0, 0, 1]], triangles: [[0, 1, 2]] }]);
    const box = [99_998, 0, 0, 100_001, 5, 1];
    const world = ([view]: MeshData[]) => Array.from(view.positions, (v, i) => v + view.origin![i % 3]);
    expect(world(boundsView(across()))).toEqual(box);

    const seen: MeshData[][] = [];
    processBatchBounds({
      processMeshesIncremental: (batch) => { seen.push(batch); },
      getOriginShift: () => ({ x: 0, y: 0, z: 0 }),
      shiftPositions: () => undefined,
    }, across());
    expect(seen.map(world)).toEqual([box]);
  });

  it('decodes each used record once for a bounds pass, and none that no triangle uses', () => {
    const [shell] = adopted([{ expressId: 1, vertices: [[99_998, 0, 0], [99_999, 5, 0], [100_001, 0, 1], [100_002, 9, 9]],
      normals: [[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1]], triangles: [[0, 1, 2], [2, 1, 0]] }]);
    const [view] = boundsView([shell], [1e5]);
    const world = Array.from(view.positions, (v, i) => v + view.origin![i % 3]);
    expect(world).toEqual([99_998, 0, 0, 99_999, 5, 0, 100_001, 0, 1]);
  });

  it('turns shells into f32 meshes where the handler recentres positions itself', () => {
    const real = new CoordinateHandler();
    const shift = { x: 499_999, y: 0, z: 299_999 };
    const meshes = adopted([testCompactBox(3, [500_000, 20, 300_000], 2)]);
    processBatchBounds({
      processMeshesIncremental: () => undefined,
      boundsLimits: () => [1e7, 1e5],
      getOriginShift: () => shift,
      shiftPositions: (positions, by) => real.shiftPositions(positions, by),
    }, meshes);
    expect(meshes[0].compact).toBeUndefined();
    // The decoded positions moved with the rest of the model: they sit around the new origin.
    expect(Math.min(...meshes[0].positions)).toBe(1);
    expect(Math.max(...meshes[0].positions)).toBe(22);
  });

  it('moves a recentred shell in its origin when it has one (#15633)', () => {
    const real = new CoordinateHandler();
    const meshes = adopted([testCompactBox(3, [500_000, 20, 300_000], 2)], [500_000, 20, 300_000]);
    processBatchBounds({
      processMeshesIncremental: () => undefined,
      getOriginShift: () => ({ x: 499_999, y: 0, z: 299_999 }),
      shiftPositions: (positions, by) => real.shiftPositions(positions, by),
    }, meshes);
    expect(meshes[0].origin).toEqual([1, 20, 1]);
    expect(Math.min(...meshes[0].positions)).toBe(0);
    expect(Math.max(...meshes[0].positions)).toBe(2);
  });
});

it('the test payload has the wire layout the decoder reads', () => {
  const payload = buildTestCompactPayload([testCompactBox(5, [0, 0, 0], 1)]);
  expect(payload.records.length).toBe(8 * COMPACT_RECORD_BYTES);
  expect(Array.from(payload.table)).toEqual([0, 0, 8, 0, 36, 10, 8]);
  expect(payload.table.length).toBe(COMPACT_TABLE_STRIDE);
});

describe('the eager part before the decoder is loaded', () => {
  it('reports unloaded, passes batches without payloads through, and refuses one with payloads', async () => {
    // A fresh module instance: the one imported above may already be loaded by another test.
    const { vi } = await import('vitest');
    vi.resetModules();
    const fresh: typeof compactMesh = await import('./compact-mesh.js');
    expect(fresh.compactGeometryLoaded()).toBe(false);
    const plain: MeshData = { expressId: 1, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3), color: [1, 1, 1, 1] };
    fresh.adoptCompactMeshes([plain], undefined);
    const seen: MeshData[][] = [];
    fresh.processBatchBounds({ processMeshesIncremental: (batch) => { seen.push(batch); }, boundsLimits: () => [1e7], getOriginShift: () => ({ x: 0, y: 0, z: 0 }), shiftPositions: () => undefined }, [plain]);
    expect(seen).toEqual([[plain]]);
    const { payload } = workerBatch([testCompactBox(1, [0, 0, 0], 1)]);
    expect(() => fresh.adoptCompactMeshes([plain], [payload])).toThrow(/loadCompactGeometry/);
    await fresh.loadCompactGeometry();
    expect(fresh.compactGeometryLoaded()).toBe(true);
    expect(fresh.materializeCompactMeshes([plain])).toEqual([plain]);
  });

  it('adopts through the loaded decoder', async () => {
    await loadCompactGeometry();
    const { meshes, payload } = workerBatch([testCompactBox(4, [0, 0, 0], 1)]);
    compactMesh.adoptCompactMeshes(meshes, [payload]);
    expect(meshes[0].compact).toMatchObject({ payload, row: 0 });
    expect(meshTriangleCount(meshes[0])).toBe(12);
  });

  it('decodeCompactPositionsIndices matches decodeCompactMesh + world origin bit-for-bit without hydrating cells', async () => {
    await loadCompactGeometry();
    for (const normalModes of [undefined, true as const]) {
      const [mesh] = adopted([testCompactBox(7, [100.25, -42.5, 13.75], 2)]);
      if (normalModes) mesh.compact!.payload.normalModes = true;
      const before = compactHydrationStats().meshes;
      const placedOrigin: [number, number, number] = [100.5, -42.25, 14.0];

      const fast = decodeCompactPositionsIndices(mesh.compact!, mesh.compact!.origin, placedOrigin);
      // Must NOT hydrate the shell cache!
      expect(compactHydrationStats().meshes).toBe(before);
      expect(compactDecodedArrays(mesh)).toEqual([]);

      // Compare bit-for-bit against decodeCompactMesh + worldFramePositions (f32 store)
      const full = decodeCompactMesh(mesh.compact!, mesh.compact!.origin);
      const expectedPos = new Float32Array(full.positions.length);
      for (let i = 0; i < full.positions.length; i += 3) {
        expectedPos[i] = full.positions[i] + placedOrigin[0];
        expectedPos[i + 1] = full.positions[i + 1] + placedOrigin[1];
        expectedPos[i + 2] = full.positions[i + 2] + placedOrigin[2];
      }
      expect(Array.from(fast.indices)).toEqual(Array.from(full.indices));
      expect(Array.from(fast.positions)).toEqual(Array.from(expectedPos));
    }
  });

  it('absorbCompactExactBounds and decodeCompactPositionsIndicesInto match exact decoded f32 bounds without hydrating', async () => {
    await loadCompactGeometry();
    const [m1, m2] = adopted([testCompactBox(11, [10.25, -3.5, 2], 1.5), testCompactBox(12, [20, 4, -1], 2)]);
    const before = compactHydrationStats().meshes;
    const placed: [number, number, number] = [0.125, -0.375, 0.25];
    const acc = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    absorbCompactExactBounds(m1.compact!, m1.compact!.origin ?? [0, 0, 0], placed, acc);
    absorbCompactExactBounds(m2.compact!, m2.compact!.origin ?? [0, 0, 0], placed, acc);
    expect(compactHydrationStats().meshes).toBe(before);
    expect(compactDecodedArrays(m1)).toEqual([]);
    expect(compactDecodedArrays(m2)).toEqual([]);

    const arena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
    const v1 = decodeCompactPositionsIndicesInto(m1.compact!, m1.compact!.origin ?? [0, 0, 0], placed, arena, 0);
    const v2 = decodeCompactPositionsIndicesInto(m2.compact!, m2.compact!.origin ?? [0, 0, 0], placed, arena, v1);
    expect(v1).toBeGreaterThan(0);
    expect(v2).toBeGreaterThan(0);
    expect(arena.posLen).toBe((v1 + v2) * 3);
    expect(arena.idxLen).toBe(72);
    expect(compactHydrationStats().meshes).toBe(before);

    // Second mesh's appended indices must match its local indices shifted by vertBase (v1).
    const m2Single = decodeCompactPositionsIndices(m2.compact!, m2.compact!.origin ?? [0, 0, 0], placed);
    expect(Array.from(arena.indices.subarray(36, 72))).toEqual(Array.from(m2Single.indices, (idx) => idx + v1));
    expect(compactHydrationStats().meshes).toBe(before);

    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < arena.posLen; i += 3) {
      const x = arena.positions[i], y = arena.positions[i + 1], z = arena.positions[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    expect(Array.from(acc)).toEqual([minX, minY, minZ, maxX, maxY, maxZ]);
  });

  it('compact decoders reject OOB rows, truncated buffers, and corrupt indices without poisoning arena/acc, and trim trailing indices', () => {
    const base = buildTestCompactPayload([testCompactBox(1, [0, 0, 0], 1)]);
    const arena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
    const acc = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    const badRefs = [
      { payload: base, row: -1 },
      { payload: base, row: 1 },
      { payload: { ...base, indices: base.indices.subarray(0, 6) }, row: 0 },
      { payload: { ...base, records: base.records.subarray(0, 12) }, row: 0 },
      { payload: { ...base, windows: base.windows.subarray(0, 2) }, row: 0 },
    ];
    for (const bad of badRefs) {
      expect(() => decodeCompactPositionsIndicesInto(bad, [0, 0, 0], undefined, arena)).toThrow(RangeError);
      expect(() => absorbCompactExactBounds(bad, [0, 0, 0], undefined, acc)).toThrow(RangeError);
    }
    const corruptIdx = new Uint16Array(base.indices);
    corruptIdx[5] = 99;
    const corruptRef = { payload: { ...base, indices: corruptIdx }, row: 0 };
    expect(() => decodeCompactPositionsIndicesInto(corruptRef, [0, 0, 0], undefined, arena)).toThrow(RangeError);
    expect(() => absorbCompactExactBounds(corruptRef, [0, 0, 0], undefined, acc)).toThrow(RangeError);
    expect([arena.posLen, arena.idxLen]).toEqual([0, 0]);
    expect(Array.from(acc)).toEqual([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);

    // Trailing non-multiple-of-3 indices (5 -> 1 triangle = 3 indices) are safely trimmed.
    const trailingTable = new Uint32Array(base.table);
    trailingTable[4] = 5;
    const trimmed = decodeCompactPositionsIndices({ payload: { ...base, table: trailingTable }, row: 0 });
    expect(trimmed.indices.length).toBe(3);
  });
});
