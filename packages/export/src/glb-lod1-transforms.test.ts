/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { parseGLBToMeshData } from './glb.js';
import { generateLod1 } from './lod1-generator.js';

const FLOAT = 5126;
const UNSIGNED_INT = 5125;
const UNSIGNED_SHORT = 5123;

function buildGlb(json: unknown, bin: Uint8Array = new Uint8Array()): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const pad4 = (n: number) => (4 - (n % 4)) % 4;
  const jsonChunkLen = jsonBytes.length + pad4(jsonBytes.length);
  const binChunkLen = bin.length + pad4(bin.length);
  const total = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  let o = 0;
  dv.setUint32(o, 0x46546c67, true); o += 4;
  dv.setUint32(o, 2, true); o += 4;
  dv.setUint32(o, total, true); o += 4;
  dv.setUint32(o, jsonChunkLen, true); o += 4;
  dv.setUint32(o, 0x4e4f534a, true); o += 4;
  out.set(jsonBytes, o); o += jsonBytes.length;
  for (let i = 0; i < pad4(jsonBytes.length); i++) out[o++] = 0x20;
  dv.setUint32(o, binChunkLen, true); o += 4;
  dv.setUint32(o, 0x004e4942, true); o += 4;
  out.set(bin, o);
  return out;
}

function buildSingleMeshGlb(options: {
  nodes: Array<Record<string, unknown>>;
  scenes?: Array<{ nodes: number[] }>;
  scene?: number;
  positions?: number[];
  normals?: number[];
  indices?: number[];
  useUint16Indices?: boolean;
}): Uint8Array {
  const posArr = new Float32Array(options.positions ?? [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const norArr = new Float32Array(options.normals ?? [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const idxArr = options.useUint16Indices
    ? new Uint16Array(options.indices ?? [0, 1, 2])
    : new Uint32Array(options.indices ?? [0, 1, 2]);
  const posBytes = new Uint8Array(posArr.buffer);
  const norBytes = new Uint8Array(norArr.buffer);
  const idxBytes = new Uint8Array(idxArr.buffer);

  const bin = new Uint8Array(posBytes.length + norBytes.length + idxBytes.length);
  bin.set(posBytes, 0);
  bin.set(norBytes, posBytes.length);
  bin.set(idxBytes, posBytes.length + norBytes.length);

  const json: Record<string, unknown> = {
    asset: { version: '2.0' },
    ...(options.scene !== undefined ? { scene: options.scene } : {}),
    ...(options.scenes ? { scenes: options.scenes } : {}),
    nodes: options.nodes,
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
      { bufferView: 0, componentType: FLOAT, count: posArr.length / 3, type: 'VEC3' },
      { bufferView: 1, componentType: FLOAT, count: norArr.length / 3, type: 'VEC3' },
      {
        bufferView: 2,
        componentType: options.useUint16Indices ? UNSIGNED_SHORT : UNSIGNED_INT,
        count: idxArr.length,
        type: 'SCALAR',
      },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length },
      { buffer: 0, byteOffset: posBytes.length, byteLength: norBytes.length },
      { buffer: 0, byteOffset: posBytes.length + norBytes.length, byteLength: idxBytes.length },
    ],
    buffers: [{ byteLength: bin.length }],
  };
  return buildGlb(json, bin);
}

function worldVertex(mesh: MeshData, vertexIndex: number): [number, number, number] {
  const ox = mesh.origin?.[0] ?? 0;
  const oy = mesh.origin?.[1] ?? 0;
  const oz = mesh.origin?.[2] ?? 0;
  return [
    ox + mesh.positions[vertexIndex * 3],
    oy + mesh.positions[vertexIndex * 3 + 1],
    oz + mesh.positions[vertexIndex * 3 + 2],
  ];
}

function worldBoundsOf(mesh: MeshData): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length / 3; i++) {
    const v = worldVertex(mesh, i);
    for (let a = 0; a < 3; a++) {
      if (v[a] < min[a]) min[a] = v[a];
      if (v[a] > max[a]) max[a] = v[a];
    }
  }
  return { min, max };
}

function makeWallIfc(x: number, y: number, z: number, dx: number, dy: number, dz: number): Uint8Array {
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('lod1.ifc','2026-05-27T00:00:00',$,$,'ifc-lite','ifc-lite',$);
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('project',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCLOCALPLACEMENT($,#11);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((${x},${y},${z}));
#20=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));
#31=IFCSHAPEREPRESENTATION($,'Body','BoundingBox',(#32));
#32=IFCBOUNDINGBOX(#20,${dx},${dy},${dz});
#40=IFCWALL('wall-guid',$,'Wall',$,$,#10,#30,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;`;
  return new TextEncoder().encode(text);
}

describe('parseGLBToMeshData node transforms (#15579)', () => {
  it('composes root world-centre and per-child translations on shared meshes', () => {
    const glb = buildSingleMeshGlb({
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: 'root', translation: [5, 0, 0], children: [1, 2] },
        { mesh: 0, translation: [-5, 0, 0], extras: { expressId: 101 } },
        { mesh: 0, translation: [5, 0, 0], extras: { expressId: 102 } },
      ],
    });

    const meshes = parseGLBToMeshData(glb);
    expect(meshes).toHaveLength(2);
    expect(meshes[0].expressId).toBe(101);
    expect(meshes[1].expressId).toBe(102);
    expect(worldVertex(meshes[0], 0)).toEqual([0, 0, 0]);
    expect(worldVertex(meshes[1], 0)).toEqual([10, 0, 0]);
    expect(meshes[0].origin).toBeUndefined();
    expect(meshes[1].origin).toEqual([10, 0, 0]);
  });

  it('preserves double-precision origin for georeferenced root translations', () => {
    const glb = buildSingleMeshGlb({
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { translation: [2_600_000.125, 500.25, -1_200_000.375], children: [1] },
        { mesh: 0, translation: [1.5, 0, 0], extras: { expressId: 201 } },
      ],
    });

    const [mesh] = parseGLBToMeshData(glb);
    expect(mesh.origin).toEqual([2_600_001.625, 500.25, -1_200_000.375]);
    expect(Array.from(mesh.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('applies ancestor rotation and child non-uniform scale to positions and inverse-transpose normals', () => {
    // Parent rotates +90 deg about Z and translates (10, 0, 0).
    // Child scales X by 2 and translates (1, 0, 0) in parent's rotated frame -> world offset (10, 1, 0).
    const s = Math.SQRT1_2;
    const glb = buildSingleMeshGlb({
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { translation: [10, 0, 0], rotation: [0, 0, s, s], children: [1] },
        { mesh: 0, translation: [1, 0, 0], scale: [2, 1, 1], extras: { expressId: 301 } },
      ],
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [s, s, 0, s, s, 0, s, s, 0],
    });

    const [mesh] = parseGLBToMeshData(glb);
    expect(mesh.origin?.[0]).toBeCloseTo(10, 6);
    expect(mesh.origin?.[1]).toBeCloseTo(1, 6);
    expect(mesh.origin?.[2]).toBeCloseTo(0, 6);
    // Vertex 1 local (1,0,0) -> scale (2,0,0) -> rotZ(+90) -> (0,2,0); world = (10, 3, 0).
    const v1 = worldVertex(mesh, 1);
    expect(v1[0]).toBeCloseTo(10, 5);
    expect(v1[1]).toBeCloseTo(3, 5);
    expect(v1[2]).toBeCloseTo(0, 5);
    // Inverse-transpose of Rz(90)*diag(2,1,1) maps (1,1,0) -> Rz(90)*(0.5, 1, 0) = (-1, 0.5, 0) normalized.
    const invLen = 1 / Math.hypot(-1, 0.5);
    expect(mesh.normals[0]).toBeCloseTo(-1 * invLen, 5);
    expect(mesh.normals[1]).toBeCloseTo(0.5 * invLen, 5);
    expect(mesh.normals[2]).toBeCloseTo(0, 5);
  });

  it('reverses triangle winding and transforms normals for mirrored node matrices', () => {
    const glb = buildSingleMeshGlb({
      nodes: [
        {
          mesh: 0,
          // Reflection across X + translation +4 on X (column-major)
          matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 0, 0, 1],
          extras: { expressId: 401 },
        },
      ],
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [1, 0, 0, 0, 0, 1, 0, 1, 0],
      indices: [0, 1, 2],
    });

    const [mesh] = parseGLBToMeshData(glb);
    expect(mesh.origin).toEqual([4, 0, 0]);
    expect(Array.from(mesh.positions)).toEqual([0, 0, 0, -1, 0, 0, 0, 1, 0]);
    expect(Array.from(mesh.indices)).toEqual([0, 2, 1]);
    // X-normal flips to -1; Z and Y normals stay +1.
    expect(mesh.normals[0]).toBeCloseTo(-1, 6);
    expect(mesh.normals[5]).toBeCloseTo(1, 6);
    expect(mesh.normals[7]).toBeCloseTo(1, 6);
  });

  it('supports UNSIGNED_SHORT indices and rejects invalid or singular node transforms', () => {
    const u16Glb = buildSingleMeshGlb({
      nodes: [{ mesh: 0, translation: [3, 0, 0], extras: { expressId: 501 } }],
      useUint16Indices: true,
    });
    const [u16Mesh] = parseGLBToMeshData(u16Glb);
    expect(Array.from(u16Mesh.indices)).toEqual([0, 1, 2]);
    expect(u16Mesh.origin).toEqual([3, 0, 0]);

    const singularGlb = buildSingleMeshGlb({
      nodes: [{ mesh: 0, scale: [0, 1, 1], extras: { expressId: 502 } }],
    });
    expect(() => parseGLBToMeshData(singularGlb)).toThrow(/singular node scale/);

    const badQuatGlb = buildSingleMeshGlb({
      nodes: [{ mesh: 0, rotation: [0, 0, 0, 2], extras: { expressId: 503 } }],
    });
    expect(() => parseGLBToMeshData(badQuatGlb)).toThrow(/normalized/);

    const nonAffineGlb = buildSingleMeshGlb({
      nodes: [{ mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2], extras: { expressId: 504 } }],
    });
    expect(() => parseGLBToMeshData(nonAffineGlb)).toThrow(/affine/);

    // Cyclic children graph must terminate without hanging.
    const cyclicGlb = buildSingleMeshGlb({
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { translation: [2, 0, 0], children: [1] },
        { mesh: 0, translation: [3, 0, 0], children: [0], extras: { expressId: 505 } },
      ],
    });
    const [cyclicMesh] = parseGLBToMeshData(cyclicGlb);
    expect(cyclicMesh.origin).toEqual([5, 0, 0]);
  });
});

describe('generateLod1 fallback boxes Y-up conversion (#15580)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockGlbAssembler(captured: MeshData[][]): void {
    const fakeGlb = buildGlb({
      asset: { version: '2.0' },
      nodes: [{ mesh: 0, extras: { expressId: 40 } }],
      meshes: [{}],
    });
    vi.spyOn(GeometryProcessor.prototype, 'init').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'ensureExtras').mockResolvedValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'dispose').mockReturnValue(undefined);
    vi.spyOn(GeometryProcessor.prototype, 'exportGlbFromMeshes').mockImplementation((meshes) => {
      captured.push(meshes);
      return fakeGlb;
    });
  }

  it('converts IFC Z-up LOD0 bounds (10,20,30)+(2,3,4) to viewer Y-up [10,30,-23]..[12,34,-20] with outward winding', async () => {
    const captured: MeshData[][] = [];
    mockGlbAssembler(captured);

    const result = await generateLod1(makeWallIfc(10, 20, 30, 2, 3, 4), { __forceMeshingErrorForTest: true });
    expect(result.meta.fallback).toBe('boxes_from_lod0');
    expect(captured).toHaveLength(1);
    expect(captured[0]).toHaveLength(1);

    const [box] = captured[0];
    expect(box.expressId).toBe(40);
    expect(box.origin).toEqual([11, 32, -21.5]);

    const bounds = worldBoundsOf(box);
    expect(bounds.min).toEqual([10, 30, -23]);
    expect(bounds.max).toEqual([12, 34, -20]);

    // Verify all 12 triangles have outward right-handed winding matching their vertex normals.
    for (let i = 0; i < box.indices.length; i += 3) {
      const a = box.indices[i] * 3;
      const b = box.indices[i + 1] * 3;
      const c = box.indices[i + 2] * 3;
      const ux = box.positions[b] - box.positions[a];
      const uy = box.positions[b + 1] - box.positions[a + 1];
      const uz = box.positions[b + 2] - box.positions[a + 2];
      const vx = box.positions[c] - box.positions[a];
      const vy = box.positions[c + 1] - box.positions[a + 1];
      const vz = box.positions[c + 2] - box.positions[a + 2];
      const cx = uy * vz - uz * vy;
      const cy = uz * vx - ux * vz;
      const cz = ux * vy - uy * vx;
      const dot = cx * box.normals[a] + cy * box.normals[a + 1] + cz * box.normals[a + 2];
      expect(dot).toBeGreaterThan(0);
    }
  });

  it('builds georeferenced fallback boxes around a double-precision Y-up origin without f32 collapse', async () => {
    const captured: MeshData[][] = [];
    mockGlbAssembler(captured);

    await generateLod1(makeWallIfc(2_600_000.25, 1_200_000.5, 500.125, 2, 3, 4), { __forceMeshingErrorForTest: true });
    const [box] = captured[0];

    expect(box.origin).toEqual([2_600_001.25, 502.125, -1_200_002]);
    // Local vertices stay small (<= 2 m) around origin, keeping exact world bounds in f64.
    expect(Math.max(...Array.from(box.positions, Math.abs))).toBeLessThanOrEqual(2);
    const bounds = worldBoundsOf(box);
    expect(bounds.min).toEqual([2_600_000.25, 500.125, -1_200_003.5]);
    expect(bounds.max).toEqual([2_600_002.25, 504.125, -1_200_000.5]);
  });
});
