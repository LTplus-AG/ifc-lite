/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Buffer } from 'node:buffer';
import { describe, it, expect } from 'vitest';
import type { GLTFDocument, GLTFMesh, GLTFNode } from './glb-types.js';
import { parseGLBToMeshData, loadGLBToMeshData } from './glb.js';

/**
 * Build a minimal valid GLB (binary glTF) by hand. Mirrors the structure
 * that `GLTFExporter` in `@ifc-lite/export` produces (one mesh per node,
 * one material per node, KHR_materials_unlit) without adding a cross-
 * package test dependency on `@ifc-lite/export`.
 */
function buildGLB(materials: Array<[number, number, number, number]>): Uint8Array {
  // One triangle per material; each lives on its own node referencing its
  // own material so the material→colour resolution can be checked per node.
  const triCount = materials.length;
  const verts = new Float32Array(triCount * 9);    // 3 verts × 3 floats
  const norms = new Float32Array(triCount * 9);
  const idx = new Uint32Array(triCount * 3);

  for (let i = 0; i < triCount; i++) {
    const v = i * 9;
    verts.set([0, 0, 0, 1, 0, 0, 0, 1, 0], v);
    norms.set([0, 0, 1, 0, 0, 1, 0, 0, 1], v);
    idx.set([0, 1, 2], i * 3); // Each primitive has its own three-vertex accessor.
  }

  const posBytes = new Uint8Array(verts.buffer);
  const normBytes = new Uint8Array(norms.buffer);
  const idxBytes = new Uint8Array(idx.buffer);

  const accessors: NonNullable<GLTFDocument['accessors']> = [];
  const meshes: GLTFMesh[] = [];
  const nodes: GLTFNode[] = [];

  for (let i = 0; i < triCount; i++) {
    const posIdx = accessors.length;
    accessors.push({
      bufferView: 0,
      byteOffset: i * 9 * 4,
      componentType: 5126,
      count: 3,
      type: 'VEC3',
      min: [0, 0, 0],
      max: [1, 1, 0],
    });
    const normIdx = accessors.length;
    accessors.push({
      bufferView: 1,
      byteOffset: i * 9 * 4,
      componentType: 5126,
      count: 3,
      type: 'VEC3',
    });
    const idxAccIdx = accessors.length;
    accessors.push({
      bufferView: 2,
      byteOffset: i * 3 * 4,
      componentType: 5125,
      count: 3,
      type: 'SCALAR',
    });

    meshes.push({
      primitives: [
        {
          attributes: { POSITION: posIdx, NORMAL: normIdx },
          indices: idxAccIdx,
          material: i,
        },
      ],
    });
    nodes.push({ mesh: i, extras: { expressId: 100 + i } });
  }

  const json = {
    asset: { version: '2.0', generator: 'test' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials: materials.map((c) => ({
      pbrMetallicRoughness: {
        baseColorFactor: c,
        metallicFactor: 0,
        roughnessFactor: 1,
      },
      extensions: { KHR_materials_unlit: {} },
      ...(c[3] < 1 ? { alphaMode: 'BLEND' as const } : {}),
    })),
    accessors,
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength, byteStride: 12, target: 34962 },
      {
        buffer: 0,
        byteOffset: posBytes.byteLength,
        byteLength: normBytes.byteLength,
        byteStride: 12,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: posBytes.byteLength + normBytes.byteLength,
        byteLength: idxBytes.byteLength,
        target: 34963,
      },
    ],
    buffers: [
      {
        byteLength: posBytes.byteLength + normBytes.byteLength + idxBytes.byteLength,
      },
    ],
  };

  const jsonStr = JSON.stringify(json);
  const jsonBuf = new TextEncoder().encode(jsonStr);
  const jsonPad = (4 - (jsonBuf.byteLength % 4)) % 4;
  const jsonChunkLen = jsonBuf.byteLength + jsonPad;

  const binLen = posBytes.byteLength + normBytes.byteLength + idxBytes.byteLength;
  const binPad = (4 - (binLen % 4)) % 4;
  const binChunkLen = binLen + binPad;

  const total = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonChunkLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(jsonBuf, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBuf.byteLength + i] = 0x20;

  let off = 20 + jsonChunkLen;
  dv.setUint32(off, binChunkLen, true);
  dv.setUint32(off + 4, 0x004e4942, true); // BIN
  off += 8;
  out.set(posBytes, off);
  off += posBytes.byteLength;
  out.set(normBytes, off);
  off += normBytes.byteLength;
  out.set(idxBytes, off);
  // pad bytes default to 0

  return out;
}

describe('parseGLBToMeshData / loadGLBToMeshData — material colour round-trip', () => {
  // Regression for #688: GLB importer hardcoded grey, silently dropping the
  // exporter's per-mesh material colours on re-import.
  it('reads pbrMetallicRoughness.baseColorFactor into MeshData.color (linear → sRGB)', () => {
    // glTF baseColorFactor is linear-light; the mesh colour pipeline is sRGB, so
    // the reader encodes R/G/B back to sRGB (inverse of the exporter's
    // srgb_to_linear) and leaves alpha untouched.
    //
    // Expected sRGB values are IEC 61966-2-1 constants computed independently
    // (12.92·l for l ≤ 0.0031308, else 1.055·l^(1/2.4) − 0.055) — NOT via the
    // linearToSrgb helper the reader itself calls, so the oracle cannot share
    // a defect with the code under test.
    const cases: Array<{
      linear: [number, number, number, number];
      srgb: [number, number, number];
    }> = [
      { linear: [0.8, 0.2, 0.2, 1.0], srgb: [0.906332, 0.484529, 0.484529] },
      { linear: [0.1, 0.6, 0.3, 0.5], srgb: [0.34919, 0.797738, 0.583831] },
      { linear: [0.0, 0.0, 1.0, 1.0], srgb: [0.0, 0.0, 1.0] },
    ];
    const meshes = loadGLBToMeshData(buildGLB(cases.map((c) => c.linear)));
    expect(meshes).toHaveLength(3);
    for (let i = 0; i < cases.length; i++) {
      const { linear, srgb } = cases[i];
      const actual = meshes[i].color;
      expect(actual[0]).toBeCloseTo(srgb[0], 4);
      expect(actual[1]).toBeCloseTo(srgb[1], 4);
      expect(actual[2]).toBeCloseTo(srgb[2], 4);
      expect(actual[3]).toBeCloseTo(linear[3]); // alpha is not colour-managed
    }
  });

  it('decodes a known linear baseColorFactor to its sRGB value (0.2140 → ~0.5), alpha unchanged', () => {
    // A mid-grey sRGB 0.5 decodes to linear ≈ 0.2140; the writer stores that in
    // baseColorFactor, and the reader must return it to ~0.5. On the pre-fix
    // reader (raw passthrough) color[0] would be 0.2140, not ~0.5 — RED before,
    // GREEN after.
    const meshes = loadGLBToMeshData(buildGLB([[0.2140, 0.2140, 0.2140, 0.5]]));
    expect(meshes).toHaveLength(1);
    const c = meshes[0].color;
    expect(c[0]).toBeCloseTo(0.5, 3);
    expect(c[1]).toBeCloseTo(0.5, 3);
    expect(c[2]).toBeCloseTo(0.5, 3);
    expect(c[3]).toBe(0.5); // alpha passes through untouched
  });

  it('falls back to default grey when a primitive has no material', () => {
    const glb = buildGLB([[0.5, 0.5, 0.5, 1.0]]);
    // Hand-strip material from the primitive to simulate a 3rd-party GLB.
    const txt = new TextDecoder().decode(glb.subarray(20, 20 + new DataView(glb.buffer).getUint32(12, true)));
    expect(txt).toContain('"material":0');

    // Drop just `materials` from the GLB and re-pack. Easier: parse-with-no-
    // materials by emulating an external file via a fresh buildGLB whose
    // resolver receives an undefined material index.
    const meshes = parseGLBToMeshData(
      {
        asset: { version: '2.0' },
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [
          {
            primitives: [
              {
                attributes: { POSITION: 0, NORMAL: 1 },
                indices: 2,
              },
            ],
          },
        ],
        accessors: [
          { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
          { bufferView: 1, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
          { bufferView: 2, byteOffset: 0, componentType: 5125, count: 3, type: 'SCALAR' as const },
        ],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36, byteStride: 12, target: 34962 },
          { buffer: 0, byteOffset: 36, byteLength: 36, byteStride: 12, target: 34962 },
          { buffer: 0, byteOffset: 72, byteLength: 12, target: 34963 },
        ],
        buffers: [{ byteLength: 84 }],
      },
      new Uint8Array(84),
    );
    expect(meshes).toHaveLength(1);
    expect(meshes[0].color).toEqual([0.8, 0.8, 0.8, 1.0]);
  });
});

describe('parseGLBToMeshData — malformed accessor bounds (issue #2230 hunt)', () => {
  /**
   * Pins the `readAccessorData` bounds guard. `accessor.count` comes
   * straight from the untrusted GLB JSON chunk; a hostile or truncated
   * `.glb` can declare a POSITION accessor far larger than the actual BIN
   * chunk. Before the guard, `bin.slice()` silently CLAMPED to the short
   * buffer and the typed-array constructor that followed still requested
   * the originally-declared element count against it — a raw
   * `RangeError: Invalid typed array length` (the exact "range consisting
   * of offset and length are out of bounds" crash shape) instead of a
   * diagnosable error naming the accessor and the overrun.
   */
  it('throws a diagnosable error when a tightly-packed accessor.count overruns the BIN chunk', () => {
    const doc = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 } },
          ],
        },
      ],
      accessors: [
        // Declares 10,000 VEC3 float verts (120,000 bytes) backed by a
        // bufferView/BIN chunk that only actually holds 12 bytes (1 vert).
        { bufferView: 0, byteOffset: 0, componentType: 5126, count: 10_000, type: 'VEC3' as const },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 12, byteStride: 12, target: 34962 },
      ],
      buffers: [{ byteLength: 12 }],
    };
    const bin = new Uint8Array(12);

    expect(() => parseGLBToMeshData(doc, bin)).toThrow(/accessor 0 reads bytes/);
  });

  it('throws a diagnosable error when a strided accessor.count overruns the BIN chunk', () => {
    const doc = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 } },
          ],
        },
      ],
      accessors: [
        { bufferView: 0, byteOffset: 0, componentType: 5126, count: 10_000, type: 'VEC3' as const },
      ],
      bufferViews: [
        // byteStride (16) != elementSize (12) forces the strided read path.
        { buffer: 0, byteOffset: 0, byteLength: 16, byteStride: 16, target: 34962 },
      ],
      buffers: [{ byteLength: 16 }],
    };
    const bin = new Uint8Array(16);

    expect(() => parseGLBToMeshData(doc, bin)).toThrow(/accessor 0 reads bytes/);
  });

  /**
   * The bounds guard above is a bare arithmetic comparison (`< 0`, `>
   * bin.byteLength`), which is provably false whenever any operand is NaN.
   * `accessor.count` is REQUIRED by the glTF spec but nothing enforced that
   * at runtime: a missing/non-numeric `count` in the untrusted JSON chunk
   * makes `accessor.count * elementSize` NaN, and `NaN > bin.byteLength` is
   * `false` — the guard added for the overrun case above does not catch
   * this. Before the `Number.isInteger` check, this silently produced an
   * EMPTY positions array (typed-array length ToIndex(NaN) === 0) reported
   * as a successfully imported mesh, instead of throwing.
   */
  it('throws instead of silently returning an empty mesh when accessor.count is missing/non-numeric', () => {
    const doc = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 } },
          ],
        },
      ],
      accessors: [
        // `count` omitted entirely -- required by the glTF spec, not runtime-checked.
        { bufferView: 0, byteOffset: 0, componentType: 5126, type: 'VEC3' as const },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36, byteStride: 12, target: 34962 },
      ],
      buffers: [{ byteLength: 36 }],
    };
    const bin = new Uint8Array(36).fill(1);

    expect(() => parseGLBToMeshData(doc as any, bin)).toThrow(/invalid count/);
  });

  it('still decodes a valid accessor.count = 0 (bounding control: an empty-but-declared accessor is not an error)', () => {
    const doc = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 } },
          ],
        },
      ],
      accessors: [
        { bufferView: 0, byteOffset: 0, componentType: 5126, count: 0, type: 'VEC3' as const },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 0, byteStride: 12, target: 34962 },
      ],
      buffers: [{ byteLength: 0 }],
    };
    const bin = new Uint8Array(0);

    expect(() => parseGLBToMeshData(doc, bin)).not.toThrow();
  });
});

describe('parseGLB — SharedArrayBuffer-backed input', () => {
  // The viewer streams large imports (>= 256 MB) into a SharedArrayBuffer
  // (acquireFileBuffer). In a browser, `TextDecoder.decode` rejects any
  // SAB-backed view (a Spectre mitigation) with "...can't be a SharedArrayBuffer
  // ...", which crashed re-import of large exported GLBs. The JSON chunk now goes
  // through safeUtf8Decode, which copies it into a private buffer on the SAB path.
  //
  // NOTE: Node's TextDecoder does NOT reproduce the browser's SAB rejection, so
  // this is a path-coverage / documentation test (it exercises the SAB input and
  // asserts correctness), not a guard that can fail on the pre-fix code in CI.
  it('parses a GLB whose bytes are backed by a SharedArrayBuffer', () => {
    const glb = buildGLB([[0.2, 0.4, 0.6, 1.0]]);
    const sab = new SharedArrayBuffer(glb.byteLength);
    const shared = new Uint8Array(sab);
    shared.set(glb);
    const meshes = loadGLBToMeshData(shared);
    expect(meshes).toHaveLength(1);
    // Independent IEC 61966-2-1 constants (not linearToSrgb — see the
    // colour round-trip test above): sRGB(0.2) = 0.484529, sRGB(0.6) = 0.797738.
    expect(meshes[0].color[0]).toBeCloseTo(0.484529, 4);
    expect(meshes[0].color[2]).toBeCloseTo(0.797738, 4);
  });
});

describe('parseGLBToMeshData — node translation → origin', () => {
  // The exporter parents every element node under ONE translated root node (the
  // placement rides that root; vertices are scene-centre-relative). A parser that
  // ignored node transforms would land the whole model at the centre. We surface
  // the composed root translation as `MeshData.origin` (world = origin + position)
  // rather than baking it into the f32 vertices — see the georef-precision test.
  it('surfaces a composed root translation as origin, leaving vertices local', () => {
    const bin = new Uint8Array(84);
    const fv = new Float32Array(bin.buffer);
    fv.set([0, 0, 0, 1, 0, 0, 0, 1, 0], 0); // positions (centre-relative)
    fv.set([0, 0, 1, 0, 0, 1, 0, 0, 1], 9); // normals
    new Uint32Array(bin.buffer, 72, 3).set([0, 1, 2]); // indices

    const meshes = parseGLBToMeshData(
      {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        // node 0 = translated root parenting node 1; node 1 = the mesh.
        nodes: [
          { children: [1], translation: [10, 20, 30] },
          { mesh: 0, extras: { expressId: 42 } },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
        accessors: [
          { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
          { bufferView: 1, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
          { bufferView: 2, byteOffset: 0, componentType: 5125, count: 3, type: 'SCALAR' as const },
        ],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36, byteStride: 12, target: 34962 },
          { buffer: 0, byteOffset: 36, byteLength: 36, byteStride: 12, target: 34962 },
          { buffer: 0, byteOffset: 72, byteLength: 12, target: 34963 },
        ],
        buffers: [{ byteLength: 84 }],
      },
      bin,
    );

    expect(meshes).toHaveLength(1);
    expect(meshes[0].expressId).toBe(42);
    // Placement rides `origin`; vertices stay local (world = origin + position).
    expect(meshes[0].origin).toEqual([10, 20, 30]);
    expect(Array.from(meshes[0].positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('uses a mesh node’s own translation as origin when unreachable from the scene root', () => {
    // node 0 is the scene root (no mesh); the mesh lives on node 1 which is NOT a
    // child of node 0 (disconnected). Extraction must still apply node 1's own
    // translation rather than emit it as the scene root's.
    const bin = new Uint8Array(84);
    const fv = new Float32Array(bin.buffer);
    fv.set([0, 0, 0, 1, 0, 0, 0, 1, 0], 0);
    fv.set([0, 0, 1, 0, 0, 1, 0, 0, 1], 9);
    new Uint32Array(bin.buffer, 72, 3).set([0, 1, 2]);

    const meshes = parseGLBToMeshData(
      {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }], // only node 0 is in the scene; node 1 is orphaned
        nodes: [
          { translation: [100, 0, 0] }, // root, no mesh, not a parent of node 1
          { mesh: 0, translation: [5, 6, 7], extras: { expressId: 7 } },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
        accessors: [
          { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
          { bufferView: 1, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
          { bufferView: 2, byteOffset: 0, componentType: 5125, count: 3, type: 'SCALAR' as const },
        ],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36, byteStride: 12, target: 34962 },
          { buffer: 0, byteOffset: 36, byteLength: 36, byteStride: 12, target: 34962 },
          { buffer: 0, byteOffset: 72, byteLength: 12, target: 34963 },
        ],
        buffers: [{ byteLength: 84 }],
      },
      bin,
    );

    expect(meshes).toHaveLength(1);
    // node 1's own translation [5,6,7] is applied (NOT node 0's [100,0,0]).
    expect(meshes[0].origin).toEqual([5, 6, 7]);
    expect(Array.from(meshes[0].positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('keeps sub-metre detail for a georeferenced root translation (no f32 collapse)', () => {
    // Regression for the GLB-roundtrip corruption: a georef root translation
    // (~6e6 m) baked into f32 vertices re-snaps everything to a ~0.5 m grid. With
    // the translation on `origin`, the centre-relative vertices keep full f32
    // precision and the cm-scale spread survives the round-trip.
    const bin = new Uint8Array(84);
    const fv = new Float32Array(bin.buffer);
    // Three vertices 0.04 m apart in X, 0.31 m offset in Z — the kind of detail a
    // rebar cross-section carries.
    fv.set([-0.02, 0, 0.31, 0.02, 0, 0.31, 0, 5, 0.31], 0);
    fv.set([0, 0, 1, 0, 0, 1, 0, 0, 1], 9);
    new Uint32Array(bin.buffer, 72, 3).set([0, 1, 2]);

    const sceneCenter = [501018.54, 53, -6083869.35]; // EPSG:4326-scale, Y-up GLB frame
    const meshes = parseGLBToMeshData(
      {
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [1] }],
        nodes: [
          { mesh: 0, extras: { expressId: 7 } },
          { children: [0], translation: sceneCenter },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
        accessors: [
          { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
          { bufferView: 1, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
          { bufferView: 2, byteOffset: 0, componentType: 5125, count: 3, type: 'SCALAR' as const },
        ],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36, byteStride: 12, target: 34962 },
          { buffer: 0, byteOffset: 36, byteLength: 36, byteStride: 12, target: 34962 },
          { buffer: 0, byteOffset: 72, byteLength: 12, target: 34963 },
        ],
        buffers: [{ byteLength: 84 }],
      },
      bin,
    );

    expect(meshes).toHaveLength(1);
    expect(meshes[0].origin).toEqual(sceneCenter);
    const p = meshes[0].positions;
    // Full precision retained: 0.04 m X-spread and 0.31 m Z-offset survive exactly.
    expect(p[3] - p[0]).toBeCloseTo(0.04, 6);
    expect(p[2]).toBeCloseTo(0.31, 6);
  });
});

describe('parseGLBToMeshData — node matrix (instanced occurrence)', () => {
  // The from-bytes instanced exporter shares one template mesh across occurrences and
  // places each with a node MATRIX (rotation + translation) under the translated root.
  // The importer composes the full 4x4, bakes the rotation into the small LOCAL vertices
  // + normals (f32-safe), and surfaces only the translation as MeshData.origin (kept out
  // of the f32 buffer for georef precision). world = origin + position == matrix * local.
  function buildInstancedDoc(rootTranslation: number[], occMatrix: number[]) {
    const tmpl = [1, 0, 0, 0, 1, 0, 0, 0, 1]; // template-local triangle p0,p1,p2
    const nrm = [1, 0, 0, 1, 0, 0, 1, 0, 0]; // +x normal per vertex
    const bin = new Uint8Array(84);
    new Float32Array(bin.buffer, 0, 9).set(tmpl);
    new Float32Array(bin.buffer, 36, 9).set(nrm);
    new Uint32Array(bin.buffer, 72, 3).set([0, 1, 2]);
    const doc = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { translation: rootTranslation, children: [1] },
        { mesh: 0, matrix: occMatrix },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
      accessors: [
        { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
        { bufferView: 1, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3' as const },
        { bufferView: 2, byteOffset: 0, componentType: 5125, count: 3, type: 'SCALAR' as const },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36, byteStride: 12, target: 34962 },
        { buffer: 0, byteOffset: 36, byteLength: 36, byteStride: 12, target: 34962 },
        { buffer: 0, byteOffset: 72, byteLength: 12, target: 34963 },
      ],
      buffers: [{ byteLength: 84 }],
    };
    return { doc, bin, tmpl };
  }

  it.each([
    { firstScaleX: -1, firstIndices: [0, 2, 1] },
    { firstScaleX: 1, firstIndices: [0, 1, 2] },
  ])('keeps shared 32-bit indices independent with a Node Buffer (first scale $firstScaleX, #14991)', ({
    firstScaleX,
    firstIndices,
  }) => {
    const mirrorX = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const { doc, bin } = buildInstancedDoc([0, 0, 0], [firstScaleX, ...mirrorX.slice(1)]);
    doc.nodes[0].children = [1, 2];
    doc.nodes.push({ mesh: 0, matrix: mirrorX });
    const input = Buffer.from(bin);

    const meshes = parseGLBToMeshData(doc, input);

    expect(meshes.map((mesh) => Array.from(mesh.indices))).toEqual([firstIndices, [0, 2, 1]]);
    expect(input).toEqual(Buffer.from(bin));
  });

  it('bakes node-matrix rotation into vertices + normals, translation into origin', () => {
    // 90 deg about Z (column-major) + local translation [10, 20, 0].
    const occMatrix = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 10, 20, 0, 1];
    const { doc, bin } = buildInstancedDoc([1000, 2000, 3000], occMatrix);
    const meshes = parseGLBToMeshData(doc, bin);
    expect(meshes).toHaveLength(1);
    const mesh = meshes[0];

    // origin = composed translation (root + occ) = [1010, 2020, 3000].
    expect(mesh.origin).toBeDefined();
    expect(mesh.origin![0]).toBeCloseTo(1010);
    expect(mesh.origin![1]).toBeCloseTo(2020);
    expect(mesh.origin![2]).toBeCloseTo(3000);

    // Rotation baked into LOCAL vertices: Rz(90)·[1,0,0]=[0,1,0], ·[0,1,0]=[-1,0,0], ·[0,0,1]=[0,0,1].
    const expectLocal = [0, 1, 0, -1, 0, 0, 0, 0, 1];
    for (let i = 0; i < 9; i++) expect(mesh.positions[i]).toBeCloseTo(expectLocal[i], 4);

    // Reconstructed world = origin + baked-local == matrix * template (full precision).
    expect(mesh.origin![0] + mesh.positions[0]).toBeCloseTo(1010); // p0.x
    expect(mesh.origin![1] + mesh.positions[1]).toBeCloseTo(2021); // p0.y
    expect(mesh.origin![2] + mesh.positions[2]).toBeCloseTo(3000); // p0.z

    // Normal +x rotated to +y; still unit length.
    expect(mesh.normals[0]).toBeCloseTo(0, 4);
    expect(mesh.normals[1]).toBeCloseTo(1, 4);
    expect(mesh.normals[2]).toBeCloseTo(0, 4);
  });

  it('keeps rotated-occurrence vertices full-precision under a national-grid offset', () => {
    // 90 deg about Z at a Dutch-RD-scale translation: the baked vertices stay LOCAL
    // (small) so f32 holds them exactly; the ~6e6 m offset rides origin (a JS double).
    const occMatrix = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const { doc, bin } = buildInstancedDoc([155000, 463000, 5500000], occMatrix);
    const meshes = parseGLBToMeshData(doc, bin);
    const mesh = meshes[0];
    // Baked-local positions are small (|v| ~ 1), not building/grid scale.
    for (const v of mesh.positions) expect(Math.abs(v)).toBeLessThan(2);
    // origin carries the grid offset at full f64 precision.
    expect(mesh.origin![0]).toBe(155000);
    expect(mesh.origin![2]).toBe(5500000);
    // World p1 = origin + Rz(90)·[0,1,0]=[-1,0,0] -> x = 155000 - 1 = 154999 exactly.
    expect(mesh.origin![0] + mesh.positions[3]).toBeCloseTo(154999, 3);
  });

  it('leaves a pure-translation node unbaked (vertices stay the template, no rotation cost)', () => {
    // Identity rotation + translation: must behave exactly like the translation path.
    const occMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 8, 9, 1];
    const { doc, bin, tmpl } = buildInstancedDoc([100, 200, 300], occMatrix);
    const mesh = parseGLBToMeshData(doc, bin)[0];
    // No rotation: positions are the untouched template (no fresh buffer needed).
    for (let i = 0; i < 9; i++) expect(mesh.positions[i]).toBeCloseTo(tmpl[i], 6);
    expect(mesh.origin).toEqual([107, 208, 309]);
  });
});
