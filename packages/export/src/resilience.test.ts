/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { buildIndexBufferColumns, buildMeshColumns, buildVertexBufferColumns } from './parquet-geometry-tables.js';
import { generateSpaceSensorGrids, validateSensorGridConfig } from './radiance-sensors.js';
import { generateLod0 } from './lod0-generator.js';
import { aabbFromPoints } from './lod-geometry-utils.js';
import { serializeAttributeValue } from './step-serialization.js';
import { parseGLBToMeshData } from './glb.js';
import { RadianceMaterialLibrary } from './radiance-materials.js';
import { buildTexturedUsdaFromMeshes } from './usdz-mesh-stage.js';
import { adaptUsdaForUsdz, resolveUsdzOptions } from './usdz-stage.js';
import { readUsdzArchive, writeUsdzArchive } from './usdz-archive.js';
import { UsdzExportError } from './usdz-types.js';
import { propertiesToParquet } from './columns-to-parquet.js';
import { ParquetExporter } from './parquet-exporter.js';
import { convertIfc5MeshesToUsd } from './ifc5-mesh-geometry.js';

const triMesh = (over: Partial<MeshData> = {}): MeshData => ({
  expressId: 1, ifcType: 'IfcWall', color: [0.5, 0.5, 0.5, 1],
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]), ...over,
});
const packGlb = (jsonObj: unknown, bin: Uint8Array): Uint8Array => {
  const jb = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jPad = (4 - (jb.length % 4)) % 4, bPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + jb.length + jPad + 8 + bin.length + bPad;
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jb.length + jPad, true); dv.setUint32(16, 0x4e4f534a, true);
  out.set(jb, 20); out.fill(0x20, 20 + jb.length, 20 + jb.length + jPad);
  const o = 20 + jb.length + jPad;
  dv.setUint32(o, bin.length + bPad, true); dv.setUint32(o + 4, 0x004e4942, true); out.set(bin, o + 8);
  return out;
};

describe('export resilience hardening (F4)', () => {
  it('handles large meshes without stack overflow and aligns malformed Parquet geometry buffers', () => {
    const big: GeometryResult = { meshes: [triMesh({ positions: new Float32Array(150_000), normals: new Float32Array(150_000), indices: new Uint32Array(150_000) })], totalVertices: 50_000, totalTriangles: 50_000, coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, hasLargeCoordinates: false } };
    expect(buildVertexBufferColumns(big, null).X).toHaveLength(50_000);
    expect(buildIndexBufferColumns(big, null).Index0).toHaveLength(50_000);
    const bad: GeometryResult = { ...big, meshes: [triMesh({ positions: new Float32Array([1, 2, 3, 99]), normals: new Float32Array(0), indices: new Uint32Array([0, 0, 0, 7]) })] };
    const vb = buildVertexBufferColumns(bad, null), mc = buildMeshColumns(bad, null);
    expect(vb.NormalY).toEqual([1]);
    expect(mc.VertexCount).toEqual([1]); expect(mc.IndexCount).toEqual([3]);
  });

  it('prevents Radiance sensor grid infinite loops on large origins and narrow-Y huge-X spaces', () => {
    const ulpCfg = validateSensorGridConfig(0.8, 4, 0, 30);
    const ulpRect = triMesh({ expressId: 10, ifcType: 'IfcSpace', origin: [1e17, 0, 0], positions: new Float32Array([0, 0, 0, 32, 0, 0, 32, 0, -8, 0, 0, -8]), normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
    const ulpRes = generateSpaceSensorGrids(new Map([[10, [ulpRect]]]), new Map(), ulpCfg);
    expect(ulpRes.grids[0]?.pointCount).toBeLessThanOrEqual(18);
    expect(new Set(ulpRes.grids[0]?.points.map((p) => p.position[0])).size).toBeGreaterThan(1);
    const narrowCfg = validateSensorGridConfig(0.8, 0.5, 0.2, 10);
    const narrowX = triMesh({ expressId: 11, ifcType: 'IfcSpace', positions: new Float32Array([0, 0, 0, 2000, 0, 0, 2000, 0, -0.2]), normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]) });
    expect(() => generateSpaceSensorGrids(new Map([[11, [narrowX]]]), new Map(), narrowCfg)).toThrow(/exceeds maxSensorPoints/);
  });

  it('guards LOD0 cyclic/deep representations and non-finite coordinates, centroids, and AABBs', async () => {
    const chain = Array.from({ length: 12_000 }, (_, i) => `#${100 + i}=IFCSHAPEREPRESENTATION($,$,$,(${i < 11_999 ? `#${101 + i}` : ''}));`).join('\n');
    const ifc = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('c.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPRODUCTDEFINITIONSHAPE($,$,(#1,#100));\n#2=IFCCARTESIANPOINT((0.,'bad',0.));\n#3=IFCAXIS2PLACEMENT3D(#2,$,$);\n#4=IFCLOCALPLACEMENT($,#3);\n#5=IFCWALL('g1',$,'BadWall',$,$,#4,#1,$);\n#20=IFCCARTESIANPOINT((1.E308,0.,0.));\n#21=IFCAXIS2PLACEMENT3D(#20,$,$);\n#22=IFCLOCALPLACEMENT($,#21);\n#23=IFCWALL('g2',$,'FarWall',$,$,#22,$,$);\n${chain}\nENDSEC;\nEND-ISO-10303-21;`;
    const lod0 = await generateLod0(new TextEncoder().encode(ifc));
    expect(lod0.elements).toHaveLength(2);
    expect(lod0.elements.every((e) => e.transform.every(Number.isFinite) && e.centroid.every(Number.isFinite))).toBe(true);
    expect(aabbFromPoints([[0, Number.NaN, 0], [1, 2, Number.POSITIVE_INFINITY]])).toEqual({ min: [0, 0, 0], max: [0, 0, 0] });
  });

  it('serializes STEP booleans to .T./.F./.U. and blocks enum record injection', () => {
    expect(serializeAttributeValue('true', '.T.')).toBe('.T.');
    expect(serializeAttributeValue('false', '.F.')).toBe('.F.');
    expect(serializeAttributeValue('unknown', '.U.')).toBe('.U.');
    expect(() => serializeAttributeValue("FOO');#99=IFCWALL('x')", '.NOTDEFINED.')).toThrow(/Invalid STEP enum/);
  });

  it.each([
    ['negative byteOffset', { bufferView: 0, byteOffset: -16, componentType: 5126, count: 3, type: 'VEC3' }],
    ['string byteOffset', { bufferView: 0, byteOffset: 'abc', componentType: 5126, count: 3, type: 'VEC3' }],
    ['exceeds bufferView.byteLength', { bufferView: 0, byteOffset: 24, componentType: 5126, count: 3, type: 'VEC3' }],
    ['oob bufferView', { bufferView: 99, componentType: 5126, count: 3, type: 'VEC3' }],
  ])('export GLB reader rejects %s', (_, badAcc) => {
    const bin = new Uint8Array(64);
    const doc = { asset: { version: '2.0' }, bufferViews: [{ byteOffset: 0, byteLength: 36 }], accessors: [badAcc, { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, { bufferView: 0, componentType: 5125, count: 3, type: 'SCALAR' }], meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }], nodes: [{ mesh: 0 }] };
    expect(() => parseGLBToMeshData(packGlb(doc, bin))).toThrow(/^GLB /);
  });

  it('sanitizes NaN Radiance material values and comment newlines', () => {
    const lib = new RadianceMaterialLibrary();
    lib.resolveForMesh(triMesh({ ifcType: 'IfcWall\nvoid plastic evil', color: [Number.NaN, 0.5, 0.5, Number.POSITIVE_INFINITY], material: { metallic: Number.NaN, roughness: Number.POSITIVE_INFINITY } }));
    const rad = lib.serializeRad();
    expect(rad).not.toMatch(/NaN|Infinity/);
    expect(rad).not.toContain('\nvoid plastic evil');
  });

  it('guards USDZ non-finite origin/material/scaleRatio and handles binary Crate / invalid UTF-8 stages', () => {
    const cfg = resolveUsdzOptions();
    const out = buildTexturedUsdaFromMeshes([
      triMesh({ expressId: 1, origin: [Number.NaN, 0, 0] }),
      triMesh({ expressId: 2, color: [0.5, 0.5, 0.5, Number.NaN], material: { metallic: Number.NaN, roughness: Number.POSITIVE_INFINITY } }),
    ], cfg);
    expect(out.meshCount).toBe(1);
    expect(out.usda).not.toMatch(/NaN|Infinity/);
    const hugeMpu = '#usda 1.0\n(\n    metersPerUnit = 1e308\n    upAxis = "Y"\n)\ndef Xform "World"\n{\n    def Mesh "M" {}\n}\n';
    expect(() => adaptUsdaForUsdz(hugeMpu, resolveUsdzOptions({ units: 'centimeters' }))).toThrow(UsdzExportError);
    const crate = new Uint8Array([0x50, 0x58, 0x52, 0x2d, 0x55, 0x53, 0x44, 0x43, 0xff, 0xfe]);
    expect(readUsdzArchive(writeUsdzArchive([{ name: 'model.usd', data: crate }])).report.valid).toBe(true);
    expect(() => readUsdzArchive(writeUsdzArchive([{ name: 'model.usda', data: new Uint8Array([0xff, 0xfe]) }]))).toThrow(UsdzExportError);
  });

  it('handles "-0" in propertiesToParquet and keeps VertexBuffer.parquet as Float64', async () => {
    const propBytes = await propertiesToParquet({ EntityId: [1], PsetName: ['P'], PsetGlobalId: ['g'], PropName: ['N'], PropType: ['Integer'], ValueString: ['-0'], ValueReal: [null], ValueInt: ['-0'], ValueBool: [null] });
    expect(propBytes.byteLength).toBeGreaterThan(8);
    const ifc = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('p.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('g',$,'P',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer, { disableWorkerScan: true });
    const geom: GeometryResult = { meshes: [triMesh({ positions: new Float32Array([0, 0, 0, 3_000_000_000, 0, 0, 0, 1, 0]) })], totalVertices: 3, totalTriangles: 1, coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, hasLargeCoordinates: false } };
    const vbBytes = await new ParquetExporter(store, geom).exportTable('vertices');
    const { readParquet } = await import('parquet-wasm');
    const { tableFromIPC } = await import('apache-arrow');
    const tbl = tableFromIPC(readParquet(vbBytes).intoIPCStream());
    expect(String(tbl.schema.fields.find((f) => f.name === 'X')?.type)).toBe('Float64');
    expect(tbl.getChild('X')?.get(1)).toBeGreaterThan(2_000_000_000);
  });

  it('guards convertIfc5MeshesToUsd against unaligned buffers and non-finite coordinates', () => {
    const usd = convertIfc5MeshesToUsd([
      triMesh({ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 5]), indices: new Uint32Array([0, 1, 2, 0]) }),
      triMesh({ origin: [Number.NaN, 0, 0] }),
      triMesh(),
    ]);
    expect(usd.points.every((p) => p.every(Number.isFinite))).toBe(true);
    expect(usd.faceVertexIndices).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
