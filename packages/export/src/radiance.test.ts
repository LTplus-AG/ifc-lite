/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { parseModel } from '@ifc-lite/parser';
import {
  RadianceExportError,
  exportRadianceFromIfc,
  exportRadianceFromMeshes,
  packRadianceBundle,
  parseRadianceBundle,
  parseRadiancePts,
  parseRadianceRad,
  radiancePhotopicValue,
  srgbToLinear,
  transmissivityToTransmittance,
  transmittanceToTransmissivity,
} from './index.js';

const WASM_PATH = fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url));
const BUILDING_IFC = fileURLToPath(
  new URL('../../../apps/viewer/public/samples/building-architecture.ifc', import.meta.url),
);

/** Build a Y-up axis-aligned box mesh (viewer convention: x=east, y=up, z=-north). */
function boxMesh(
  expressId: number,
  ifcType: string,
  min: [number, number, number],
  max: [number, number, number],
  color: [number, number, number, number],
  material?: { metallic?: number; roughness?: number },
): MeshData {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = new Float32Array([
    // bottom (y0)
    x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1,
    // top (y1)
    x0, y1, z0, x1, y1, z0, x1, y1, z1, x0, y1, z1,
  ]);
  const normals = new Float32Array(24);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // bottom
    4, 5, 6, 4, 6, 7, // top
    0, 1, 5, 0, 5, 4, // front
    2, 3, 7, 2, 7, 6, // back
    0, 4, 7, 0, 7, 3, // left
    1, 2, 6, 1, 6, 5, // right
  ]);
  return { expressId, ifcType, positions, normals, indices, color, material };
}

/** Build an L-shaped IfcSpace floor mesh in Y-up metres (0..6 x 0..6 minus 3..6 x 3..6 in Z-up XY). */
function lShapedSpaceMesh(expressId: number, floorY = 0, ceilingY = 3): MeshData {
  // In Radiance Z-up: X in [0, 6], Y in [0, 6] minus cutout X in (3, 6], Y in (3, 6].
  // Convert Z-up (rx, ry, rz) to viewer Y-up (rx, rz, -ry):
  const toYup = (rx: number, ry: number, rz: number): [number, number, number] => [rx, rz, -ry];
  const verts = [
    toYup(0, 0, floorY), // 0
    toYup(6, 0, floorY), // 1
    toYup(6, 3, floorY), // 2
    toYup(3, 3, floorY), // 3
    toYup(3, 6, floorY), // 4
    toYup(0, 6, floorY), // 5
    toYup(0, 0, ceilingY), // 6
    toYup(6, 0, ceilingY), // 7
    toYup(6, 3, ceilingY), // 8
  ];
  const positions = new Float32Array(verts.flat());
  const normals = new Float32Array(verts.length * 3);
  // Three floor triangles covering the L-shape: [0,1,2], [0,2,3], [0,3,4], [0,4,5]
  const indices = new Uint32Array([
    0, 1, 2,
    0, 2, 3,
    0, 3, 4,
    0, 4, 5,
    6, 7, 8,
  ]);
  return {
    expressId,
    ifcType: 'IfcSpace',
    positions,
    normals,
    indices,
    color: [0.5, 0.8, 1.0, 0.2],
  };
}

describe('Radiance daylight simulation export', () => {
  it('maps IFC surface styles to plastic, metal, trans, and glass with exact optical physics', () => {
    // Verify transmittance <-> transmissivity roundtrip across architectural glazing range.
    for (const t of [0.25, 0.5, 0.65, 0.78, 0.88]) {
      const tn = transmittanceToTransmissivity(t);
      expect(tn).toBeGreaterThan(t);
      expect(transmissivityToTransmittance(tn)).toBeCloseTo(t, 4);
    }

    const meshes: MeshData[] = [
      // Opaque painted wall (sRGB 0.8, 0.8, 0.8 -> linear ~0.604)
      boxMesh(1, 'IfcWall', [0, 0, -4], [4, 3, -3.8], [0.8, 0.8, 0.8, 1.0]),
      // Metallic mullion
      boxMesh(2, 'IfcMember', [0, 0, -3.8], [0.1, 3, -3.7], [0.75, 0.75, 0.78, 1.0], {
        metallic: 0.9,
        roughness: 0.12,
      }),
      // Glazing panel (alpha 0.35 -> transparency 0.65)
      boxMesh(3, 'IfcWindow', [1, 1, -3.8], [3, 2.5, -3.75], [0.85, 0.92, 0.95, 0.35]),
      // Non-glazing translucent diffuser (trans)
      boxMesh(4, 'IfcRoof', [0, 3, -4], [4, 3.1, 0], [0.9, 0.9, 0.9, 0.6]),
    ];

    const result = exportRadianceFromMeshes(meshes, {
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T10:00:00Z',
    });

    const byPrimitive = new Map(result.materials.map((m) => [m.primitive, m]));
    expect(byPrimitive.has('plastic')).toBe(true);
    expect(byPrimitive.has('metal')).toBe(true);
    expect(byPrimitive.has('glass')).toBe(true);
    expect(byPrimitive.has('trans')).toBe(true);

    const plastic = byPrimitive.get('plastic')!;
    const expectedLin = srgbToLinear(0.8);
    expect(plastic.reflectance).toBeCloseTo(radiancePhotopicValue([expectedLin, expectedLin, expectedLin]), 3);
    expect(plastic.transmittance).toBe(0);

    const glass = byPrimitive.get('glass')!;
    expect(glass.isGlazing).toBe(true);
    expect(glass.transmittance).toBeCloseTo(0.65, 3);
    expect(glass.transmissivity).toBeCloseTo(transmittanceToTransmissivity(0.65), 4);

    // Glazing geometry is written into glazing.rad (collapsed to a single mid-plane sheet), opaque into geometry.rad.
    expect(result.files['glazing.rad']).toBeDefined();
    expect(result.stats.glazingTriangleCount).toBe(2);
    expect(result.stats.opaqueTriangleCount).toBe(36);
  });

  it('applies defaultGlazingTransmittance to opaque-only windows with a warning and keeps multi-submesh frames opaque (B1, B2)', async () => {
    // B1: single-submesh opaque-styled IfcWindow uses defaultGlazingTransmittance and emits a warning.
    const opaqueWindow = boxMesh(10, 'IfcWindow', [1, 1, -3], [2, 2, -2.9], [0.5, 0.5, 0.5, 1.0]);
    const b1Res = exportRadianceFromMeshes([opaqueWindow], {
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
      defaultGlazingTransmittance: 0.72,
    });
    expect(b1Res.stats.glazingTriangleCount).toBe(2);
    expect(b1Res.stats.opaqueTriangleCount).toBe(0);
    expect(b1Res.materials.find((m) => m.primitive === 'glass')?.transmittance).toBeCloseTo(0.72, 3);
    expect(b1Res.warnings.some((w) => w.includes('no transparent submesh') && w.includes('0.72'))).toBe(true);

    // B2: multi-submesh IfcWindow (opaque frame + transparent pane) with VLT property keeps frame opaque and applies VLT only to pane.
    const vltStep = new TextEncoder().encode([
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition'),'2;1');",
      "FILE_NAME('win.ifc','2026-01-01T00:00:00',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCPROJECT('0PROJ00000000000000001',$,'Proj',$,$,$,$,$,$);",
      "#10=IFCWINDOW('0WIN000000000000000001',$,'Window',$,$,$,$,$,1.5,1.2,.WINDOW.,$,$);",
      "#11=IFCPROPERTYSINGLEVALUE('VisibleLightTransmittance',$,IFCREAL(0.55),$);",
      "#12=IFCPROPERTYSET('0PSET00000000000000001',$,'Pset_WindowCommon',$,(#11));",
      "#13=IFCRELDEFINESBYPROPERTIES('0REL000000000000000001',$,$,$,(#10),#12);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n'));
    const parsedWin = await parseModel(vltStep);
    const frameMesh = boxMesh(10, 'IfcWindow', [0, 0, -3], [0.1, 1.5, -2.9], [0.3, 0.3, 0.3, 1.0]);
    const paneMesh = boxMesh(10, 'IfcWindow', [0.1, 0.1, -2.98], [1.1, 1.4, -2.95], [0.8, 0.9, 0.95, 0.3]);
    const b2Res = exportRadianceFromMeshes(
      [frameMesh, paneMesh],
      { latitude: 47.3769, longitude: 8.5417, date: '2026-06-21T12:00:00Z' },
      parsedWin.store,
    );
    expect(b2Res.stats.opaqueTriangleCount).toBe(12);
    expect(b2Res.stats.glazingTriangleCount).toBe(2);
    expect(b2Res.materials.some((m) => m.primitive === 'plastic')).toBe(true);
    expect(b2Res.materials.find((m) => m.primitive === 'glass')?.transmittance).toBeCloseTo(0.55, 3);
    expect(b2Res.warnings.some((w) => w.includes('no transparent submesh'))).toBe(false);
  });

  it('scales dark trans materials accurately and warns when saturated colours cap transmittance (B3)', () => {
    // Dark neutral translucent panel (sRGB 0.1 -> linear ~0.01, alpha 0.4 -> requested transmittance 0.6).
    const darkTrans = boxMesh(1, 'IfcRoof', [0, 3, -4], [4, 3.1, 0], [0.1, 0.1, 0.1, 0.4]);
    const darkRes = exportRadianceFromMeshes([darkTrans], {
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
    });
    const transMat = darkRes.materials.find((m) => m.primitive === 'trans')!;
    expect(transMat).toBeDefined();
    expect(transMat.transmittance).toBeCloseTo(0.6, 2);
    const parsedMats = parseRadianceRad(darkRes.files['materials.rad']).materials;
    const radTrans = parsedMats.find((m) => m.primitive === 'trans')!;
    const radLuma = radiancePhotopicValue([radTrans.args[0], radTrans.args[1], radTrans.args[2]]);
    const effectiveTrans = radLuma * (1 - radTrans.args[3]) * radTrans.args[5];
    expect(effectiveTrans).toBeCloseTo(0.6, 2);

    // Saturated pure blue cannot reach 60% photopic transmittance without clipping: report actual value and warn.
    const pureBlue = boxMesh(2, 'IfcRoof', [0, 3, -4], [4, 3.1, 0], [0, 0, 1.0, 0.4]);
    const blueRes = exportRadianceFromMeshes([pureBlue], {
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
    });
    const blueMat = blueRes.materials.find((m) => m.primitive === 'trans')!;
    expect(blueMat.transmittance).toBeLessThan(0.1);
    expect(blueRes.warnings.some((w) => w.includes('capped Radiance trans transmittance'))).toBe(true);
  });

  it('sanitizes scene.rif names, warns on skipped degenerate triangles, and rejects oversized ZIP bundles before inflating (B6)', () => {
    const validWall = boxMesh(1, 'IfcWall', [0, 0, -4], [4, 3, -3.8], [0.8, 0.8, 0.8, 1.0]);
    const degenMesh: MeshData = {
      expressId: 2,
      ifcType: 'IfcWall',
      positions: new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]),
      normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2, 0, 1, 99]),
      color: [0.8, 0.8, 0.8, 1.0],
    };
    const res = exportRadianceFromMeshes([validWall, degenMesh], {
      name: 'bad\nOCTREE= evil.oct\r\nmodel',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
    });
    expect(res.stats.skippedDegenerateTriangles).toBe(2);
    expect(res.warnings.some((w) => w.includes('2 degenerate or out-of-range triangle'))).toBe(true);
    expect(res.files['scene.rif'].split('\n')[0]).toBe('# Radiance input file generated by ifc-lite (bad OCTREE= evil.oct model)');
    expect(res.files['scene.rif'].split('\n').filter((l) => l.startsWith('OCTREE='))).toHaveLength(1);

    // Pre-inflate ZIP size limit check: patch declared uncompressed size in central directory to 10 MiB against 1 KiB cap.
    const smallZip = zipSync({
      'materials.rad': new TextEncoder().encode('# m\n'),
      'geometry.rad': new TextEncoder().encode('# g\n'),
      'sky.rad': new TextEncoder().encode('# s\n'),
    });
    const patched = new Uint8Array(smallZip);
    const dv = new DataView(patched.buffer);
    const cdOffset = dv.getUint32(patched.byteLength - 6, true);
    dv.setUint32(cdOffset + 24, 10 * 1024 * 1024, true);
    try {
      parseRadianceBundle(patched, 1024);
      expect.unreachable('should reject oversized declared ZIP before inflating');
    } catch (err) {
      expect(err).toBeInstanceOf(RadianceExportError);
      expect((err as RadianceExportError).code).toBe('LIMIT_EXCEEDED');
    }
  });

  it('builds accurate per-space sensor grids on rectangular and non-convex L-shaped spaces and roundtrips through ZIP', () => {
    const meshes: MeshData[] = [
      boxMesh(10, 'IfcWall', [0, 0, -6], [6, 3, -5.8], [0.85, 0.85, 0.85, 1]),
      boxMesh(11, 'IfcWindow', [1, 1, -5.8], [2.5, 2.2, -5.75], [0.8, 0.9, 1.0, 0.3]),
      // L-shaped space: Z-up [0..6, 0..6] minus cutout (3..6, 3..6)
      lShapedSpaceMesh(20, 0.1, 3.0),
      // Opening element must be excluded from opaque geometry
      boxMesh(30, 'IfcOpeningElement', [1, 1, -6], [2.5, 2.2, -5.7], [1, 0, 0, 0.5]),
    ];

    const exported = exportRadianceFromMeshes(meshes, {
      name: 'l-room',
      latitude: 48.1351,
      longitude: 11.582,
      date: '2026-03-21T11:00:00Z',
      workplaneHeight: 0.85,
      gridSpacing: 0.5,
      wallOffset: 0.4,
    });

    expect(exported.grids).toHaveLength(1);
    const grid = exported.grids[0];
    expect(grid.floorElevation).toBeCloseTo(0.1, 4);
    expect(grid.workplaneElevation).toBeCloseTo(0.95, 4);
    expect(grid.pointCount).toBeGreaterThan(20);
    // Every sensor point must lie outside the L-shape cutout (x > 3 && y > 3).
    for (const pt of grid.points) {
      expect(pt.position[2]).toBeCloseTo(0.95, 4);
      expect(pt.normal).toEqual([0, 0, 1]);
      expect(pt.position[0] > 3.01 && pt.position[1] > 3.01).toBe(false);
    }

    // Roundtrip: pack to ZIP -> reopen -> compare materials, polygons, sky, and sensor points.
    const zipBytes = packRadianceBundle(exported);
    const reopened = parseRadianceBundle(zipBytes);
    expect(reopened.materials.length).toBe(exported.materials.length);
    expect(reopened.opaquePolygons.length).toBe(exported.stats.opaqueTriangleCount);
    expect(reopened.glazingPolygons.length).toBe(exported.stats.glazingTriangleCount);
    expect(reopened.rifText).toContain('scene= materials.rad sky.rad geometry.rad glazing.rad');

    const reopenedGrid = reopened.grids[grid.filename];
    expect(reopenedGrid).toBeDefined();
    expect(reopenedGrid.length).toBe(grid.pointCount);
    expect(reopenedGrid[0].position[2]).toBeCloseTo(0.95, 3);
    expect(reopenedGrid[0].normal).toEqual([0, 0, 1]);

    // Verify all polygon material references resolve to declared materials.
    const matIds = new Set(reopened.materials.map((m) => m.id));
    for (const poly of [...reopened.opaquePolygons, ...reopened.glazingPolygons]) {
      expect(matIds.has(poly.materialId)).toBe(true);
    }
  });

  it('refuses invalid options, empty geometry, malformed files, and limit violations with named errors', () => {
    const wall = [boxMesh(1, 'IfcWall', [0, 0, -1], [2, 3, 0], [0.8, 0.8, 0.8, 1])];

    expect(() => exportRadianceFromMeshes([], {})).toThrowError(RadianceExportError);
    expect(() => exportRadianceFromMeshes([], {})).toThrow(/0 triangles/);

    expect(() => exportRadianceFromMeshes(wall, { latitude: 95, longitude: 8 })).toThrow(/latitude/);
    expect(() => exportRadianceFromMeshes(wall, { latitude: 47 })).toThrow(/latitude.*longitude|longitude.*latitude/i);
    expect(() => exportRadianceFromMeshes(wall, { date: 'not-a-date' })).toThrow(/ISO-8601|date/i);
    expect(() => exportRadianceFromMeshes(wall, { date: '2026-06-21T12:00' })).toThrow(/timezone/i);
    expect(() => exportRadianceFromMeshes(wall, { gridSpacing: 0 })).toThrow(/gridSpacing/);
    expect(() => exportRadianceFromMeshes(wall, { groundReflectance: 1.5 })).toThrow(/groundReflectance/);
    expect(() => exportRadianceFromMeshes(wall, { maxTriangles: 4 })).toThrow(/maxTriangles/);

    const space = [
      ...wall,
      boxMesh(2, 'IfcSpace', [0, 0, -10], [10, 3, 0], [0.5, 0.8, 1, 0.2]),
    ];
    try {
      exportRadianceFromMeshes(space, { gridSpacing: 0.5, maxSensorPoints: 5 });
      expect.unreachable('should enforce maxSensorPoints limit');
    } catch (err) {
      expect(err).toBeInstanceOf(RadianceExportError);
      expect((err as RadianceExportError).code).toBe('LIMIT_EXCEEDED');
    }

    expect(() => parseRadiancePts('1 2 3')).toThrow(RadianceExportError);
    expect(() => parseRadianceRad('void plastic broken 0 0 5 1 2')).toThrow(RadianceExportError);
    expect(() => parseRadianceBundle(new Uint8Array([1, 2, 3]))).toThrow(RadianceExportError);
  });

  it('handles a multi-room building with thousands of triangles and hundreds of sensors', () => {
    const meshes: MeshData[] = [];
    let id = 1;
    // 12 rooms in a 4x3 grid, each with walls, glazing, and an IfcSpace.
    for (let gx = 0; gx < 4; gx++) {
      for (let gy = 0; gy < 3; gy++) {
        const x0 = gx * 5;
        const z0 = -gy * 4;
        for (let w = 0; w < 16; w++) {
          meshes.push(
            boxMesh(id++, 'IfcWall', [x0 + (w % 4), 0, z0 - 4], [x0 + (w % 4) + 1, 3, z0 - 3.8], [0.78, 0.78, 0.75, 1]),
          );
        }
        meshes.push(boxMesh(id++, 'IfcWindow', [x0 + 1, 0.9, z0 - 3.8], [x0 + 4, 2.4, z0 - 3.75], [0.85, 0.92, 0.96, 0.3]));
        meshes.push(boxMesh(id++, 'IfcSpace', [x0, 0, z0 - 4], [x0 + 5, 3, z0], [0.6, 0.8, 1.0, 0.2]));
      }
    }

    const exported = exportRadianceFromMeshes(meshes, {
      name: 'office-floor',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-09-22T12:00:00Z',
      gridSpacing: 0.75,
      wallOffset: 0.5,
    });

    expect(exported.stats.opaqueTriangleCount).toBe(12 * 16 * 12); // 2,304 opaque triangles
    expect(exported.stats.glazingTriangleCount).toBe(12 * 2); // 12 solid window panes collapsed to 12 mid-plane sheets (24 tris)
    expect(exported.stats.spaceCount).toBe(12);
    expect(exported.stats.totalSensorPoints).toBeGreaterThan(150);

    const reopened = parseRadianceBundle(packRadianceBundle(exported));
    expect(Object.keys(reopened.grids)).toHaveLength(12);
    expect(reopened.opaquePolygons).toHaveLength(exported.stats.opaqueTriangleCount);
  });

  it('preserves exact visual transmittance along a ray through a sheet, solid pane, double pane, and twin casements', () => {
    // Möller–Trumbore ray-triangle intersection (both sides) in Radiance Z-up space.
    const rayHitsTri = (
      orig: readonly [number, number, number],
      dir: readonly [number, number, number],
      verts: ReadonlyArray<readonly [number, number, number]>,
    ): boolean => {
      const [v0, v1, v2] = verts;
      const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
      const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
      const px = dir[1] * e2z - dir[2] * e2y;
      const py = dir[2] * e2x - dir[0] * e2z;
      const pz = dir[0] * e2y - dir[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-10) return false;
      const inv = 1 / det;
      const tx = orig[0] - v0[0], ty = orig[1] - v0[1], tz = orig[2] - v0[2];
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < -1e-6 || u > 1 + 1e-6) return false;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
      if (v < -1e-6 || u + v > 1 + 1e-6) return false;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      return t > 1e-6;
    };

    const rayTransmittance = (
      result: ReturnType<typeof exportRadianceFromMeshes>,
      orig: readonly [number, number, number],
      dir: readonly [number, number, number],
    ): { hits: number; productT: number } => {
      const mats = new Map(parseRadianceRad(result.files['materials.rad']).materials.map((m) => [m.id, m]));
      const polys = parseRadianceRad(result.files['glazing.rad']).polygons;
      let hits = 0;
      let productT = 1;
      for (const poly of polys) {
        if (!rayHitsTri(orig, dir, poly.vertices)) continue;
        hits++;
        const mat = mats.get(poly.materialId)!;
        expect(mat.primitive).toBe('glass');
        productT *= transmissivityToTransmittance(mat.args[0]);
      }
      return { hits, productT };
    };

    // 1. Single open glazing sheet (T = 0.60, viewer Y-up z=0 -> Radiance Y=0).
    const openSheet: MeshData = {
      expressId: 1001,
      ifcType: 'IfcWindow',
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 2, 1.2, 0, 0, 1.2, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [1, 1, 1, 0.4],
    };
    const sheetRes = exportRadianceFromMeshes([openSheet], { latitude: 47.3769, longitude: 8.5417 });
    const sheetRay = rayTransmittance(sheetRes, [0.7, -1, 0.4], [0, 1, 0]);
    expect(sheetRay.hits).toBe(1);
    expect(sheetRay.productT).toBeCloseTo(0.60, 2);

    // 2. Extruded solid pane (2 x 0.02 x 1.2 m, T = 0.60): must transmit T (0.60), NOT T^2 (0.36).
    const solidPane = boxMesh(1002, 'IfcWindow', [0, 0, -0.02], [2, 1.2, 0], [1, 1, 1, 0.4]);
    const solidRes = exportRadianceFromMeshes([solidPane], { latitude: 47.3769, longitude: 8.5417 });
    const solidRay = rayTransmittance(solidRes, [0.7, -1, 0.4], [0, 1, 0]);
    expect(solidRay.hits).toBe(1);
    expect(solidRay.productT).toBeCloseTo(0.60, 2);

    // 3. Double-glazed unit (2 parallel solid panes in one IfcWindow, T = 0.70): ray transmits 0.70 once.
    const paneOuter = boxMesh(1003, 'IfcWindow', [0, 0, -0.006], [2, 1.2, 0], [1, 1, 1, 0.3]);
    const paneInner = boxMesh(1003, 'IfcWindow', [0, 0, -0.024], [2, 1.2, -0.018], [1, 1, 1, 0.3]);
    const doubleRes = exportRadianceFromMeshes([paneOuter, paneInner], { latitude: 47.3769, longitude: 8.5417 });
    const doubleRay = rayTransmittance(doubleRes, [0.7, -1, 0.4], [0, 1, 0]);
    expect(doubleRay.hits).toBe(1);
    expect(doubleRay.productT).toBeCloseTo(0.70, 2);

    // Equal-area panes with different tints must transmit the darker pane's T in either mesh order.
    const clear = boxMesh(1006, 'IfcWindow', [0, 0, -0.006], [2, 2, 0], [1, 1, 1, 0.50]);
    const dark = boxMesh(1006, 'IfcWindow', [0, 0, -0.036], [2, 2, -0.03], [1, 1, 1, 0.70]);
    for (const panes of [[clear, dark], [dark, clear]]) {
      const result = exportRadianceFromMeshes(panes, { latitude: 47.3769, longitude: 8.5417 });
      const ray = rayTransmittance(result, [0.7, -1, 1.1], [0, 1, 0]);
      expect(ray.hits).toBe(1);
      expect(ray.productT).toBeCloseTo(0.30, 2);
      expect(result.warnings).toHaveLength(0);
    }

    // 4. Side-by-side 2-casement window (same IfcWindow id, non-overlapping in X): BOTH panes kept.
    const leftCasement = boxMesh(1004, 'IfcWindow', [0, 0, -0.02], [1, 1.2, 0], [1, 1, 1, 0.3]);
    const rightCasement = boxMesh(1004, 'IfcWindow', [1.2, 0, -0.02], [2.2, 1.2, 0], [1, 1, 1, 0.3]);
    const twinRes = exportRadianceFromMeshes([leftCasement, rightCasement], { latitude: 47.3769, longitude: 8.5417 });
    expect(rayTransmittance(twinRes, [0.35, -1, 0.4], [0, 1, 0])).toMatchObject({ hits: 1 });
    expect(rayTransmittance(twinRes, [1.55, -1, 0.4], [0, 1, 0])).toMatchObject({ hits: 1 });

    // 5. Opaque-window fallback warning explicitly states total transmission is approximate.
    const opaqueWin = boxMesh(1005, 'IfcWindow', [0, 0, -0.05], [1, 1, 0], [0.5, 0.5, 0.5, 1]);
    const fallbackRes = exportRadianceFromMeshes([opaqueWin], { latitude: 47.3769, longitude: 8.5417 });
    expect(fallbackRes.warnings.some((w) => w.includes('approximate'))).toBe(true);
  });

  it('excludes IfcOpeningStandardCase, IfcVirtualElement, IfcAnnotation, and IfcGrid from light-blocking geometry', () => {
    const wall = boxMesh(1, 'IfcWall', [0, 0, 0], [4, 3, 0.2], [0.8, 0.8, 0.8, 1]);
    const openingStd = boxMesh(2, 'IfcOpeningStandardCase', [1, 1, -0.1], [2, 2, 0.3], [0, 0, 1, 0.5]);
    const virtualEl = boxMesh(3, 'IfcVirtualElement', [1, 1, -0.1], [2, 2, 0.3], [0.5, 0.5, 0.5, 1]);
    const annotation = boxMesh(4, 'IfcAnnotation', [0, 0, 0], [1, 1, 1], [0.2, 0.2, 0.2, 1]);
    const grid = boxMesh(5, 'IfcGrid', [0, 0, 0], [5, 0.05, 0.05], [0.1, 0.1, 0.1, 1]);

    const res = exportRadianceFromMeshes([wall, openingStd, virtualEl, annotation, grid], {
      latitude: 47.3769,
      longitude: 8.5417,
    });
    expect(res.stats.elementCount).toBe(1);
    expect(res.stats.opaqueTriangleCount).toBe(12);
    expect(res.stats.glazingTriangleCount).toBe(0);
    expect(res.warnings).toEqual([]);
  });

  it('never deletes glass on rotated skylights, diagonal triangles, 135-deg bay windows, or opaque frame+pane windows, and warns on residual overlaps', () => {
    const hitTri = (
      orig: readonly [number, number, number],
      dir: readonly [number, number, number],
      verts: ReadonlyArray<readonly [number, number, number]>,
    ): boolean => {
      const [v0, v1, v2] = verts;
      const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
      const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
      const px = dir[1] * e2z - dir[2] * e2y;
      const py = dir[2] * e2x - dir[0] * e2z;
      const pz = dir[0] * e2y - dir[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-10) return false;
      const inv = 1 / det;
      const tx = orig[0] - v0[0], ty = orig[1] - v0[1], tz = orig[2] - v0[2];
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < -1e-6 || u > 1 + 1e-6) return false;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
      if (v < -1e-6 || u + v > 1 + 1e-6) return false;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      return t > 1e-6;
    };

    const transOfRad = (
      res: ReturnType<typeof exportRadianceFromMeshes>,
      orig: [number, number, number],
      dir: [number, number, number],
    ): { hits: number; t: number } => {
      const mats = new Map(parseRadianceRad(res.files['materials.rad']).materials.map((m) => [m.id, m]));
      const polys = parseRadianceRad(res.files['glazing.rad'] ?? '').polygons;
      let hits = 0;
      let totalT = 1;
      for (const poly of polys) {
        if (!hitTri(orig, dir, poly.vertices)) continue;
        hits++;
        const mat = mats.get(poly.materialId)!;
        expect(mat.primitive).toBe('glass');
        totalT *= transmissivityToTransmittance(mat.args[0]);
      }
      return { hits, t: totalT };
    };

    const assertNoRayHoles = (
      label: string,
      origMeshes: readonly MeshData[],
      res: ReturnType<typeof exportRadianceFromMeshes>,
      rays: ReadonlyArray<readonly [[number, number, number], [number, number, number]]>,
    ): void => {
      const origTris: Array<readonly [[number, number, number], [number, number, number], [number, number, number]]> = [];
      for (const m of origMeshes) {
        for (let i = 0; i + 2 < m.indices.length; i += 3) {
          const toZ = (idx: number): [number, number, number] => [
            m.positions[idx * 3], -m.positions[idx * 3 + 2], m.positions[idx * 3 + 1],
          ];
          origTris.push([toZ(m.indices[i]), toZ(m.indices[i + 1]), toZ(m.indices[i + 2])]);
        }
      }
      const exportedPolys = parseRadianceRad(res.files['glazing.rad'] ?? '').polygons;
      let origHitCount = 0;
      for (const [orig, dir] of rays) {
        if (!origTris.some((tri) => hitTri(orig, dir, tri))) continue;
        origHitCount++;
        const expHit = exportedPolys.some((poly) => hitTri(orig, dir, poly.vertices));
        expect(expHit, `${label}: ray from [${orig.join(',')}] hit original glass but missed exported glass`).toBe(true);
      }
      expect(origHitCount, `${label}: sample rays must hit original glass`).toBeGreaterThan(0);
    };

    const rotatedBoxZ = (
      expressId: number,
      cx: number,
      cy: number,
      w: number,
      d: number,
      z0: number,
      z1: number,
      angleDeg: number,
      color: [number, number, number, number],
    ): MeshData => {
      const rad = (angleDeg * Math.PI) / 180;
      const c = Math.cos(rad), s = Math.sin(rad);
      const corners: [number, number][] = [
        [-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2],
      ];
      // Build in Radiance Z-up, then convert to viewer Y-up (vx = rx, vy = rz, vz = -ry).
      const pts: number[] = [];
      for (const z of [z0, z1]) {
        for (const [lx, ly] of corners) {
          const rx = cx + lx * c - ly * s;
          const ry = cy + lx * s + ly * c;
          pts.push(rx, z, -ry);
        }
      }
      const indices = new Uint32Array([
        0, 2, 1, 0, 3, 2,
        4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4,
        1, 2, 6, 1, 6, 5,
        2, 3, 7, 2, 7, 6,
        3, 0, 4, 3, 4, 7,
      ]);
      return {
        expressId, ifcType: 'IfcWindow',
        positions: new Float32Array(pts), normals: new Float32Array(pts.length),
        indices, color,
      };
    };

    // 1. Flat skylight with two 1 x 3 m panes side by side, rotated 30° and 45° in plan.
    for (const deg of [30, 45]) {
      const rad = (deg * Math.PI) / 180;
      const dx = Math.cos(rad) * 1.1;
      const dy = Math.sin(rad) * 1.1;
      const p1 = rotatedBoxZ(91, 0, 0, 1, 3, 3, 3.02, deg, [1, 1, 1, 0.4]);
      const p2 = rotatedBoxZ(91, dx, dy, 1, 3, 3, 3.02, deg, [1, 1, 1, 0.4]);
      const res = exportRadianceFromMeshes([p1, p2], { latitude: 47.3769, longitude: 8.5417 });
      const h1 = transOfRad(res, [0.15, 0.1, 0], [0, 0, 1]);
      const h2 = transOfRad(res, [dx + 0.15, dy + 0.1, 0], [0, 0, 1]);
      expect(h1.hits, `skylight ${deg} deg pane 1`).toBe(1);
      expect(h2.hits, `skylight ${deg} deg pane 2`).toBe(1);
      expect(h1.t).toBeCloseTo(0.6, 2);
      expect(h2.t).toBeCloseTo(0.6, 2);
      expect(res.warnings).toEqual([]);
      const skylightRays: Array<[[number, number, number], [number, number, number]]> = [];
      for (let gx = -2.2; gx <= 2.5; gx += 0.35) {
        for (let gy = -2.2; gy <= 2.5; gy += 0.35) skylightRays.push([[gx, gy, 0], [0, 0, 1]]);
      }
      assertNoRayHoles(`skylight ${deg} deg`, [p1, p2], res, skylightRays);
    }

    // 2. Two extruded triangular panes divided by a diagonal (same element).
    const triPrism = (
      expressId: number,
      a: [number, number],
      b: [number, number],
      c: [number, number],
    ): MeshData => {
      // Viewer Y-up: vx = rx, vy = rz, vz = -ry; extrude in ry from 0 to 0.02.
      const v = (p: [number, number], ry: number): [number, number, number] => [p[0], p[1], -ry];
      const pts = [
        ...v(a, 0), ...v(b, 0), ...v(c, 0),
        ...v(a, 0.02), ...v(b, 0.02), ...v(c, 0.02),
      ];
      const idx = new Uint32Array([
        0, 1, 2, 3, 5, 4,
        0, 3, 4, 0, 4, 1,
        1, 4, 5, 1, 5, 2,
        2, 5, 3, 2, 3, 0,
      ]);
      return {
        expressId, ifcType: 'IfcWindow',
        positions: new Float32Array(pts), normals: new Float32Array(pts.length),
        indices: idx, color: [1, 1, 1, 0.4],
      };
    };
    const diagA = triPrism(92, [0, 0], [2, 0], [2, 2]);
    const diagB = triPrism(92, [0, 0], [2, 2], [0, 2]);
    const diagRes = exportRadianceFromMeshes([diagA, diagB], { latitude: 47.3769, longitude: 8.5417 });
    expect(transOfRad(diagRes, [1.5, -1, 0.5], [0, 1, 0]).t).toBeCloseTo(0.6, 2);
    expect(transOfRad(diagRes, [0.5, -1, 1.5], [0, 1, 0]).t).toBeCloseTo(0.6, 2);
    expect(diagRes.warnings).toEqual([]);

    // 3. Bay window as one welded bent closed solid (135°, legs 2 m and 1 m).
    const buildBentBaySolid = (expressId: number): MeshData => {
      // Plan outline (rx, ry) of an extruded 0.02 m thick bent bay: leg 1 along +X (0..2),
      // leg 2 turning 45° (135° interior angle) for 1 m.
      const s2 = Math.SQRT1_2;
      const t = 0.02;
      const outer: [number, number][] = [
        [0, 0], [2, 0], [2 + s2, s2],
        [2 + s2 - t * s2, s2 + t * s2],
        [2 - t * Math.tan(Math.PI / 8), t],
        [0, t],
      ];
      const n = outer.length;
      const pts: number[] = [];
      for (const z of [0, 1.5]) {
        for (const [rx, ry] of outer) pts.push(rx, z, -ry);
      }
      const idx: number[] = [];
      // Bottom & top caps (fan from vertex 4 which sees all vertices in this reflex-free decomposition via strip).
      const quadFans: [number, number, number][] = [[0, 1, 4], [0, 4, 5], [1, 2, 3], [1, 3, 4]];
      for (const [a, b, c] of quadFans) {
        idx.push(a, c, b); // bottom (z=0)
        idx.push(n + a, n + b, n + c); // top (z=1.5)
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        idx.push(i, j, n + j, i, n + j, n + i);
      }
      return {
        expressId, ifcType: 'IfcWindow',
        positions: new Float32Array(pts), normals: new Float32Array(pts.length),
        indices: new Uint32Array(idx), color: [1, 1, 1, 0.4],
      };
    };
    const bayRes = exportRadianceFromMeshes([buildBentBaySolid(93)], { latitude: 47.3769, longitude: 8.5417 });
    const leg1Hit = transOfRad(bayRes, [0.7, -1, 0.4], [0, 1, 0]);
    const leg2Hit = transOfRad(bayRes, [2 + 0.4 * Math.SQRT1_2 + 0.5, 0.4 * Math.SQRT1_2 - 0.5, 0.4], [-Math.SQRT1_2, Math.SQRT1_2, 0]);
    expect(leg1Hit.hits).toBe(2);
    expect(leg2Hit.hits).toBe(2);
    expect(leg1Hit.t).toBeCloseTo(0.6, 2);
    expect(leg2Hit.t).toBeCloseTo(0.6, 2);

    // 4. Opaque-styled window: separate pane + hollow frame ring (both 0.10 m and 0.25 m frames) -> zero holes.
    for (const fw of [0.10, 0.25]) {
      const frameParts = [
        boxMesh(94, 'IfcWindow', [0, 0, -0.06], [2, fw, 0], [0.5, 0.5, 0.5, 1]),
        boxMesh(94, 'IfcWindow', [0, 1.5 - fw, -0.06], [2, 1.5, 0], [0.5, 0.5, 0.5, 1]),
        boxMesh(94, 'IfcWindow', [0, fw, -0.06], [fw, 1.5 - fw, 0], [0.5, 0.5, 0.5, 1]),
        boxMesh(94, 'IfcWindow', [2 - fw, fw, -0.06], [2, 1.5 - fw, 0], [0.5, 0.5, 0.5, 1]),
      ];
      const pane = boxMesh(94, 'IfcWindow', [fw, fw, -0.04], [2 - fw, 1.5 - fw, -0.02], [0.5, 0.5, 0.5, 1]);
      const res = exportRadianceFromMeshes([...frameParts, pane], { latitude: 47.3769, longitude: 8.5417 });
      const paneHit = transOfRad(res, [0.7, -1, 0.5], [0, 1, 0]);
      const frameHit = transOfRad(res, [fw * 0.4, -1, 0.5], [0, 1, 0]);
      expect(paneHit.hits, `opaque window frame=${fw} pane`).toBe(1);
      expect(frameHit.hits, `opaque window frame=${fw} frame`).toBe(1);
      expect(paneHit.t).toBeCloseTo(0.65, 2);
      expect(frameHit.t).toBeCloseTo(0.65, 2);
      const winRays: Array<[[number, number, number], [number, number, number]]> = [];
      for (let gx = 0.04; gx <= 1.96; gx += 0.12) {
        for (let gz = 0.04; gz <= 1.46; gz += 0.12) winRays.push([[gx, -1, gz], [0, 1, 0]]);
      }
      assertNoRayHoles(`opaque window frame=${fw}`, [...frameParts, pane], res, winRays);
    }

    // 5. Planar pane + nested vs protruding closed non-planar body in the same element.
    const bigPane = boxMesh(95, 'IfcWindow', [0, 0, -0.02], [2, 2, 0], [0.8, 0.9, 1, 0.25]);
    const nestedBent = buildBentBaySolid(95); // extends beyond y=0.30, so overlaps bigPane without being covered
    const overlapRes = exportRadianceFromMeshes([bigPane, nestedBent], { latitude: 47.3769, longitude: 8.5417 });
    // Both parts survive (no hole on leg 2) and an explicit overlap warning is emitted.
    expect(transOfRad(overlapRes, [1.0, -1, 0.75], [0, 1, 0]).hits).toBeGreaterThanOrEqual(1);
    expect(transOfRad(overlapRes, [2 + 0.5 * Math.SQRT1_2 + 0.5, 0.5 * Math.SQRT1_2 - 0.5, 0.75], [-Math.SQRT1_2, Math.SQRT1_2, 0]).hits).toBeGreaterThanOrEqual(1);
    expect(overlapRes.warnings.some((w) => w.includes('overlapping glazing layers'))).toBe(true);

    // 6. Outer glazing sheet with a rectangular cutout + full inner pane behind it -> inner pane MUST survive.
    const sheetWithCutout = (
      expressId: number,
      w: number,
      h: number,
      hx0: number,
      hz0: number,
      hx1: number,
      hz1: number,
      y0: number,
      y1: number,
    ): MeshData => {
      // Build one welded solid with a rectangular hole from 4 touching strips around the cutout (viewer Y-up: vx=rx, vy=rz, vz=-ry).
      const rects: Array<[number, number, number, number]> = [
        [0, 0, w, hz0],
        [0, hz1, w, h],
        [0, hz0, hx0, hz1],
        [hx1, hz0, w, hz1],
      ];
      const pts: number[] = [];
      const idx: number[] = [];
      let base = 0;
      for (const [x0, z0, x1, z1] of rects) {
        if (x1 - x0 <= 1e-6 || z1 - z0 <= 1e-6) continue;
        // Front (y0) and back (y1) quads + 4 perimeter rim quads
        pts.push(
          x0, z0, -y0, x1, z0, -y0, x1, z1, -y0, x0, z1, -y0,
          x0, z0, -y1, x1, z0, -y1, x1, z1, -y1, x0, z1, -y1,
        );
        const q: number[] = [
          0, 1, 2, 0, 2, 3,
          4, 6, 5, 4, 7, 6,
          0, 4, 5, 0, 5, 1,
          1, 5, 6, 1, 6, 2,
          2, 6, 7, 2, 7, 3,
          3, 7, 4, 3, 4, 0,
        ];
        for (const i of q) idx.push(base + i);
        base += 8;
      }
      return {
        expressId, ifcType: 'IfcWindow',
        positions: new Float32Array(pts), normals: new Float32Array(pts.length),
        indices: new Uint32Array(idx), color: [1, 1, 1, 0.4],
      };
    };
    const cutoutCases: Array<{ label: string; w: number; h: number; hx0: number; hz0: number; hx1: number; hz1: number }> = [
      { label: '0.3x0.3 cutout', w: 2, h: 2, hx0: 1.3, hz0: 0.9, hx1: 1.6, hz1: 1.2 },
      { label: '0.5x0.9 cutout', w: 2, h: 2, hx0: 0.1, hz0: 0.7, hx1: 0.6, hz1: 1.6 },
      { label: '0.2x1.7 cutout', w: 2, h: 2, hx0: 0.1, hz0: 0.1, hx1: 0.3, hz1: 1.8 },
      { label: '3x2 with 0.35x0.8 cutout', w: 3, h: 2, hx0: 1.0, hz0: 0.8, hx1: 1.35, hz1: 1.6 },
    ];
    for (const c of cutoutCases) {
      const outer = sheetWithCutout(96, c.w, c.h, c.hx0, c.hz0, c.hx1, c.hz1, 0, 0.006);
      const inner = boxMesh(96, 'IfcWindow', [0.06, 0.06, -0.036], [c.w - 0.06, c.h - 0.06, -0.03], [1, 1, 1, 0.4]);
      const res = exportRadianceFromMeshes([outer, inner], { latitude: 47.3769, longitude: 8.5417 });
      const holeHit = transOfRad(res, [0.5 * (c.hx0 + c.hx1), -1, 0.5 * (c.hz0 + c.hz1)], [0, 1, 0]);
      expect(holeHit.hits, `${c.label} must not be an open hole`).toBe(1);
      expect(holeHit.t, `${c.label} transmittance`).toBeCloseTo(0.6, 2);
      expect(res.warnings.some((w) => w.includes('overlapping glazing layers'))).toBe(true);
    }

    // 7. Identical coplanar panes (0 mm apart) and nearly-touching panes (2 mm apart) collapse cleanly to one sheet.
    for (const gap of [0, 0.002]) {
      const a = boxMesh(97, 'IfcWindow', [0, 0, -0.002], [2, 2, 0], [1, 1, 1, 0.4]);
      const b = boxMesh(97, 'IfcWindow', [0, 0, -(0.002 + gap)], [2, 2, -gap], [1, 1, 1, 0.4]);
      const res = exportRadianceFromMeshes([a, b], { latitude: 47.3769, longitude: 8.5417 });
      const hit = transOfRad(res, [0.7, -1, 0.5], [0, 1, 0]);
      expect(hit.hits, `doubled panes gap=${gap}`).toBe(1);
      expect(hit.t, `doubled panes gap=${gap} T`).toBeCloseTo(0.6, 2);
      expect(res.warnings, `doubled panes gap=${gap} warnings`).toEqual([]);
    }

    // 8. Two 1 m sliding panels overlapping by 0.3 m (30%) -> both survive and overlap warning fires.
    const slideA = boxMesh(98, 'IfcWindow', [0, 0, -0.02], [1, 1.5, 0], [1, 1, 1, 0.4]);
    const slideB = boxMesh(98, 'IfcWindow', [0.7, 0, -0.07], [1.7, 1.5, -0.05], [1, 1, 1, 0.4]);
    const slideRes = exportRadianceFromMeshes([slideA, slideB], { latitude: 47.3769, longitude: 8.5417 });
    expect(transOfRad(slideRes, [0.25, -1, 0.6], [0, 1, 0]).t).toBeCloseTo(0.6, 2);
    expect(transOfRad(slideRes, [1.45, -1, 0.6], [0, 1, 0]).t).toBeCloseTo(0.6, 2);
    expect(slideRes.warnings.some((w) => w.includes('overlapping glazing layers'))).toBe(true);

    // 9. Closed non-planar 35 mm glazing body completely covering an inner planar pane -> drops duplicate inner pane.
    // Build a closed wedge/tapered glazing body (3.10 x 2.34 m, y=0 on front, y=0.035..0.055 angled back -> non-planar closed).
    const taperedBody: MeshData = (() => {
      const pts = [
        // front y=0
        0, 0, 0, 3.1, 0, 0, 3.1, 2.34, 0, 0, 2.34, 0,
        // angled back (y=0.035 at x=0, y=0.06 at x=3.1 -> non-coplanar with front, stays general closed)
        0, 0, -0.035, 3.1, 0, -0.06, 3.1, 2.34, -0.06, 0, 2.34, -0.035,
      ];
      const idx = new Uint32Array([
        0, 1, 2, 0, 2, 3,
        4, 6, 5, 4, 7, 6,
        0, 4, 5, 0, 5, 1,
        1, 5, 6, 1, 6, 2,
        2, 6, 7, 2, 7, 3,
        3, 7, 4, 3, 4, 0,
      ]);
      return {
        expressId: 99, ifcType: 'IfcWindow',
        positions: new Float32Array(pts), normals: new Float32Array(pts.length),
        indices: idx, color: [1, 1, 1, 0.25],
      };
    })();
    const coveredInnerPane = boxMesh(99, 'IfcWindow', [0.05, 0.05, -0.02], [3.05, 2.29, -0.01], [1, 1, 1, 0.25]);
    const reverseAbsorbRes = exportRadianceFromMeshes([taperedBody, coveredInnerPane], { latitude: 47.3769, longitude: 8.5417 });
    const revHit = transOfRad(reverseAbsorbRes, [1.5, -1, 1.1], [0, 1, 0]);
    expect(revHit.hits).toBe(2); // closed split-T body only (inner planar pane absorbed)
    expect(revHit.t).toBeCloseTo(0.75, 2);
    expect(reverseAbsorbRes.warnings).toEqual([]);

    // 10. Single unclosed non-planar self-overlapping glazing component -> emits overlapping glazing layers warning.
    const selfOverlapOpen: MeshData = {
      expressId: 100,
      ifcType: 'IfcWindow',
      positions: new Float32Array([
        // Front open sheet (y=0)
        0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0,
        // Tilted back open sheet (y=0.04 at x=0, y=0.08 at x=2 -> non-coplanar so cannot collapse; open so cannot split T)
        0, 0, -0.04, 2, 0, -0.08, 2, 2, -0.08, 0, 2, -0.04,
      ]),
      normals: new Float32Array(24),
      indices: new Uint32Array([
        0, 1, 2, 0, 2, 3,
        4, 6, 5, 4, 7, 6,
        0, 4, 7, 0, 7, 3, // single connecting edge (leaves the rest open)
      ]),
      color: [1, 1, 1, 0.25],
    };
    const selfOverlapRes = exportRadianceFromMeshes([selfOverlapOpen], { latitude: 47.3769, longitude: 8.5417 });
    expect(selfOverlapRes.warnings.some((w) => w.includes('overlapping glazing layers'))).toBe(true);

    // 11. Brighter covering part MUST NOT absorb a darker covered pane (neither closed body nor larger clear pane).
    const brightTaperedBody: MeshData = {
      ...taperedBody,
      expressId: 101,
      color: [1, 1, 1, 0.15], // T = 0.85
    };
    const darkInnerPane = boxMesh(101, 'IfcWindow', [0.2, 0.2, -0.02], [2.9, 2.1, -0.01], [1, 1, 1, 0.70]); // T = 0.30
    const mixedBodyRes = exportRadianceFromMeshes([brightTaperedBody, darkInnerPane], { latitude: 47.3769, longitude: 8.5417 });
    const mixedBodyHit = transOfRad(mixedBodyRes, [1.5, -1, 1.1], [0, 1, 0]);
    expect(mixedBodyHit.hits).toBe(3); // closed split body (2) + darker inner pane (1)
    expect(mixedBodyHit.t).toBeCloseTo(0.85 * 0.30, 2);
    expect(mixedBodyRes.warnings.some((w) => w.includes('overlapping glazing layers'))).toBe(true);

    const clearOuterPane = boxMesh(102, 'IfcWindow', [0, 0, -0.006], [2, 2, 0], [1, 1, 1, 0.15]); // T = 0.85
    const darkSmallPane = boxMesh(102, 'IfcWindow', [0.2, 0.2, -0.036], [1.8, 1.8, -0.03], [1, 1, 1, 0.70]); // T = 0.30, 24 mm clear gap
    const mixedPaneRes = exportRadianceFromMeshes([clearOuterPane, darkSmallPane], { latitude: 47.3769, longitude: 8.5417 });
    const mixedPaneHit = transOfRad(mixedPaneRes, [0.7, -1, 1.1], [0, 1, 0]);
    expect(mixedPaneHit.hits).toBe(2);
    expect(mixedPaneHit.t).toBeCloseTo(0.85 * 0.30, 2);
    expect(mixedPaneRes.warnings.some((w) => w.includes('overlapping glazing layers'))).toBe(true);
  });

  it('reads VLT from IfcWindowType (with occurrence winning), promotes opaque VLT IfcPlate, and warns on opaque VLT IfcDoor', async () => {
    const ifcText = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('vlt.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,$);
#10=IFCWINDOWTYPE('0WinT00000000000000001',$,'DoubleGlazed',$,$,(#20),$,$,$,.WINDOW.,.NOTDEFINED.,$,$);
#20=IFCPROPERTYSET('0Pset00000000000000001',$,'Pset_DoorWindowGlazingType',$,(#21));
#21=IFCPROPERTYSINGLEVALUE('VisibleLightTransmittance',$,IFCPOSITIVERATIOMEASURE(0.70),$);
#30=IFCWINDOW('0Win100000000000000001',$,'W1',$,$,$,$,$,1.2,1.5,.WINDOW.,$,$);
#31=IFCWINDOW('0Win200000000000000001',$,'W2',$,$,$,$,$,1.2,1.5,.WINDOW.,$,$);
#32=IFCRELDEFINESBYTYPE('0RelT00000000000000001',$,$,$,(#30,#31),#10);
#40=IFCPROPERTYSET('0Pset00000000000000002',$,'Pset_DoorWindowGlazingType',$,(#41));
#41=IFCPROPERTYSINGLEVALUE('VisibleLightTransmittance',$,IFCPOSITIVERATIOMEASURE(0.55),$);
#42=IFCRELDEFINESBYPROPERTIES('0RelP00000000000000001',$,$,$,(#31),#40);
#50=IFCPLATE('0Plt100000000000000001',$,'CWPanel',$,$,$,$,$,$);
#51=IFCPROPERTYSET('0Pset00000000000000003',$,'Pset_DoorWindowGlazingType',$,(#52));
#52=IFCPROPERTYSINGLEVALUE('VisibleLightTransmittance',$,IFCPOSITIVERATIOMEASURE(0.68),$);
#53=IFCRELDEFINESBYPROPERTIES('0RelP00000000000000002',$,$,$,(#50),#51);
#60=IFCDOOR('0Dor100000000000000001',$,'D1',$,$,$,$,$,2.1,0.9,.DOOR.,$,$);
#61=IFCPROPERTYSET('0Pset00000000000000004',$,'Pset_DoorWindowGlazingType',$,(#62));
#62=IFCPROPERTYSINGLEVALUE('VisibleLightTransmittance',$,IFCPOSITIVERATIOMEASURE(0.62),$);
#63=IFCRELDEFINESBYPROPERTIES('0RelP00000000000000003',$,$,$,(#60),#61);
ENDSEC;
END-ISO-10303-21;`;
    const parsed = await parseModel(new TextEncoder().encode(ifcText));
    const meshes: MeshData[] = [
      // #30 inherits 0.70 from IfcWindowType (style alpha=0.40 -> 0.60 would be wrong)
      boxMesh(30, 'IfcWindow', [0, 0, -0.02], [1, 1, 0], [1, 1, 1, 0.4]),
      // #31 occurrence VLT 0.55 overrides type VLT 0.70
      boxMesh(31, 'IfcWindow', [2, 0, -0.02], [3, 1, 0], [1, 1, 1, 0.4]),
      // #50 opaque IfcPlate with VLT 0.68 -> promoted to glazing
      boxMesh(50, 'IfcPlate', [4, 0, -0.02], [5, 1, 0], [0.7, 0.8, 0.85, 1]),
      // #60 opaque IfcDoor with VLT 0.62 -> stays opaque + warns
      boxMesh(60, 'IfcDoor', [6, 0, -0.05], [7, 2, 0], [0.6, 0.4, 0.3, 1]),
    ];

    const res = exportRadianceFromMeshes(meshes, { latitude: 47.3769, longitude: 8.5417 }, parsed.store);
    const glassTrans = res.materials.filter((m) => m.primitive === 'glass').map((m) => Number(m.transmittance.toFixed(2))).sort();
    expect(glassTrans).toEqual([0.55, 0.68, 0.7]);
    expect(res.stats.glazingTriangleCount).toBe(6); // 3 glazing panels x 2 tris each
    expect(res.stats.opaqueTriangleCount).toBe(12); // opaque door only
    expect(res.warnings.some((w) => w.includes('opaque IfcDoor') && w.includes('VLT'))).toBe(true);
  });

  it('covers raised split-level floors at their own height and warns when workplane reaches the ceiling', () => {
    const wall = boxMesh(1, 'IfcWall', [0, 0, 0], [10, 3, 0.2], [0.8, 0.8, 0.8, 1]);
    // Split-level IfcSpace: two closed halves [0..5] floor z=0 and [5..10] floor z=0.3, both 6 m deep, ceiling z=3.
    const lowerHalf = boxMesh(500, 'IfcSpace', [0, 0, -6], [5, 3, 0], [0.6, 0.8, 1, 0.2]);
    const raisedHalf = boxMesh(500, 'IfcSpace', [5, 0.3, -6], [10, 3, 0], [0.6, 0.8, 1, 0.2]);
    // Low-ceiling IfcSpace: 0.6 m high (workplane 0.8 m is above ceiling).
    const lowSpace = boxMesh(501, 'IfcSpace', [12, 0, -4], [15, 0.6, 0], [0.6, 0.8, 1, 0.2]);

    const res = exportRadianceFromMeshes([wall, lowerHalf, raisedHalf, lowSpace], {
      latitude: 47.3769,
      longitude: 8.5417,
      gridSpacing: 0.5,
      wallOffset: 0.5,
      workplaneHeight: 0.8,
    });

    const splitGrid = res.grids.find((g) => g.spaceId === 500)!;
    expect(splitGrid.areaM2).toBeCloseTo(60, 1);
    const lowerPts = splitGrid.points.filter((p) => Math.abs(p.position[2] - 0.8) < 0.01);
    const raisedPts = splitGrid.points.filter((p) => Math.abs(p.position[2] - 1.1) < 0.01);
    expect(lowerPts.length).toBeGreaterThanOrEqual(80);
    expect(raisedPts.length).toBeGreaterThanOrEqual(80);
    expect(splitGrid.pointCount).toBeGreaterThanOrEqual(170);

    expect(res.warnings.some((w) => w.includes('IfcSpace #501') && w.includes('ceiling'))).toBe(true);
  });

  it('produces byte-deterministic ZIP bundles and wraps invalid UTF-8 entry errors as RadianceExportError', () => {
    const wall = boxMesh(1, 'IfcWall', [0, 0, 0], [2, 2, 0.2], [0.8, 0.8, 0.8, 1]);
    const exported = exportRadianceFromMeshes([wall], { latitude: 47.3769, longitude: 8.5417 });
    const zip1 = packRadianceBundle(exported);
    const zip2 = packRadianceBundle(exported);
    expect(zip1).toEqual(zip2);
    // Fixed DOS epoch mtime (1980-01-01 00:00:00): local file header mod time/date bytes at offset 10..13.
    expect(Array.from(zip1.subarray(10, 14))).toEqual([0x00, 0x00, 0x21, 0x00]);

    const badUtf8Zip = zipSync({
      'materials.rad': new Uint8Array([0xff, 0xfe, 0xfd]),
      'geometry.rad': new TextEncoder().encode('# empty'),
      'sky.rad': new TextEncoder().encode('# empty'),
    });
    let thrown: unknown;
    try {
      parseRadianceBundle(badUtf8Zip);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(RadianceExportError);
    expect((thrown as RadianceExportError).code).toBe('INVALID_BUNDLE');
  });

  it('rejects mismatched ZIP entry counts and ZIP64 locators before inflation', () => {
    const baseZip = zipSync({
      'materials.rad': new TextEncoder().encode('# m'),
      'geometry.rad': new TextEncoder().encode('# g'),
      'sky.rad': new TextEncoder().encode('# s'),
    });
    const findEocd = (buf: Uint8Array): number => {
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      for (let i = buf.byteLength - 22; i >= 0; i--) {
        if (view.getUint32(i, true) === 0x06054b50) return i;
      }
      return -1;
    };

    // Mismatched diskEntryCount (+8) vs totalEntryCount (+10)
    const mismatched = new Uint8Array(baseZip);
    const eocd = findEocd(mismatched);
    expect(eocd).toBeGreaterThan(0);
    new DataView(mismatched.buffer).setUint16(eocd + 10, 0, true);
    expect(() => parseRadianceBundle(mismatched)).toThrow(/entry counts disagree/i);

    // ZIP64 End of Central Directory Locator (0x07064b50) immediately before EOCD without 0xffff markers
    const withZip64 = new Uint8Array(baseZip.byteLength + 20);
    withZip64.set(baseZip.subarray(0, eocd), 0);
    new DataView(withZip64.buffer).setUint32(eocd, 0x07064b50, true);
    withZip64.set(baseZip.subarray(eocd), eocd + 20);
    expect(() => parseRadianceBundle(withZip64)).toThrow(/ZIP64/i);
  });

  it('pads zero-width RIF zone axes on planar scenes while preserving exact geometry bounds', () => {
    const sheet: MeshData = {
      expressId: 401,
      ifcType: 'IfcWindow',
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.85, 0.92, 0.95, 0.35],
    };
    const res = exportRadianceFromMeshes([sheet], { latitude: 47.3769, longitude: 8.5417 });
    expect(res.stats.boundsMax[1] - res.stats.boundsMin[1]).toBe(0);
    const zoneMatch = /ZONE= I\s+([^\n]+)/.exec(res.files['scene.rif']);
    expect(zoneMatch).not.toBeNull();
    const [x0, x1, y0, y1, z0, z1] = zoneMatch![1].trim().split(/\s+/).map(Number);
    expect(x1).toBeGreaterThan(x0);
    expect(y1).toBeGreaterThan(y0);
    expect(z1).toBeGreaterThan(z0);
  });

  it('accumulates uncovered glazing area across subject triangles and measures tilted panes along the representative axis', () => {
    // 1. Larger frame (2 m x 2 m) with a 1.6 mm x 1.6 mm central opening (2.56 mm² > 1 mm²) over a 1 m x 1 m diagonally split square pane.
    const h0 = 0.9992, h1 = 1.0008;
    const rectQuad = (x0: number, y0: number, x1: number, y1: number, z: number): number[] => [
      x0, y0, z, x1, y0, z, x1, y1, z,
      x0, y0, z, x1, y1, z, x0, y1, z,
    ];
    const framePos = new Float32Array([
      ...rectQuad(0, 0, 2, h0, 0),
      ...rectQuad(0, h1, 2, 2, 0),
      ...rectQuad(0, h0, h0, h1, 0),
      ...rectQuad(h1, h0, 2, h1, 0),
    ]);
    const frameIdx = new Uint32Array(Array.from({ length: framePos.length / 3 }, (_, i) => i));
    const frameMesh: MeshData = {
      expressId: 402,
      ifcType: 'IfcWindow',
      positions: framePos,
      normals: new Float32Array(framePos.length),
      indices: frameIdx,
      color: [0.8, 0.9, 0.95, 0.3],
    };
    const innerPane: MeshData = {
      expressId: 402,
      ifcType: 'IfcWindow',
      positions: new Float32Array([0.5, 0.5, -0.02, 1.5, 0.5, -0.02, 1.5, 1.5, -0.02, 0.5, 1.5, -0.02]),
      normals: new Float32Array(12),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.8, 0.9, 0.95, 0.3],
    };
    const cutoutRes = exportRadianceFromMeshes([frameMesh, innerPane], { latitude: 47.3769, longitude: 8.5417 });
    // Frame (8 tris) + innerPane (2 tris) must both survive because total uncovered opening is 2.56 mm² > 1 mm².
    expect(cutoutRes.stats.glazingTriangleCount).toBe(10);

    // 2. Horizontal 10 m x 10 m sheet + 9 m x 10 m sheet tilted 10 deg through the origin (far edge ~1.56 m > 0.30 m).
    const rad10 = (10 * Math.PI) / 180;
    const horizSheet: MeshData = {
      expressId: 403,
      ifcType: 'IfcWindow',
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, -10, 0, 0, -10]),
      normals: new Float32Array(12),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.8, 0.9, 0.95, 0.3],
    };
    const tiltedSheet: MeshData = {
      expressId: 403,
      ifcType: 'IfcWindow',
      positions: new Float32Array([
        0, 0, 0,
        9 * Math.cos(rad10), 9 * Math.sin(rad10), 0,
        9 * Math.cos(rad10), 9 * Math.sin(rad10), -10,
        0, 0, -10,
      ]),
      normals: new Float32Array(12),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [0.8, 0.9, 0.95, 0.3],
    };
    const tiltRes = exportRadianceFromMeshes([horizSheet, tiltedSheet], { latitude: 47.3769, longitude: 8.5417 });
    expect(tiltRes.stats.glazingTriangleCount).toBe(4);
  });

  it('keeps reported glass VLT consistent with emitted channels and preserves tint on split closed glazing', () => {
    // Saturated red IfcWindow (sRGB [1, 0, 0], alpha 0.35 -> requested 0.65, realized ~0.258)
    const redPane = boxMesh(404, 'IfcWindow', [0, 0, -0.02], [2, 2, 0], [1, 0, 0, 0.35]);
    const neutralDarker = boxMesh(404, 'IfcWindow', [0, 0, -0.05], [2, 2, -0.03], [1, 1, 1, 0.70]); // VLT 0.30
    const res = exportRadianceFromMeshes([neutralDarker, redPane], { latitude: 47.3769, longitude: 8.5417 });
    const redMat = res.materials.find((m) => m.isGlazing && m.rgb[0] > m.rgb[1] * 2);
    expect(redMat).toBeDefined();
    const expectedVlt =
      0.265 * transmissivityToTransmittance(redMat!.rgb[0]) +
      0.670 * transmissivityToTransmittance(redMat!.rgb[1]) +
      0.065 * transmissivityToTransmittance(redMat!.rgb[2]);
    expect(redMat!.transmittance).toBeCloseTo(expectedVlt, 4);
    expect(redMat!.transmittance).toBeLessThan(0.30);
    expect(res.warnings.some((w) => w.includes('capped Radiance glass transmittance'))).toBe(true);
    // Equal-area neutral pane (0.30) must NOT absorb the darker red pane (~0.258).
    const glazingPolys = parseRadianceRad(res.files['glazing.rad']).polygons;
    expect(glazingPolys.every((p) => p.materialId === redMat!.id)).toBe(true);

    // Tinted closed non-planar glazing wedge preserves unequal RGB channels after split transmittance.
    const wedge: MeshData = {
      expressId: 405,
      ifcType: 'IfcWindow',
      positions: new Float32Array([
        0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0,
        0, 0, -0.04, 2, 0, -0.08, 2, 2, -0.08, 0, 2, -0.04,
      ]),
      normals: new Float32Array(24),
      indices: new Uint32Array([
        0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
        0, 4, 5, 0, 5, 1, 2, 6, 7, 2, 7, 3,
        0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2,
      ]),
      color: [0.4, 0.75, 0.95, 0.45],
    };
    const wedgeRes = exportRadianceFromMeshes([wedge], { latitude: 47.3769, longitude: 8.5417 });
    const splitMat = wedgeRes.materials.find((m) => m.isGlazing && m.id === parseRadianceRad(wedgeRes.files['glazing.rad']).polygons[0].materialId);
    expect(splitMat).toBeDefined();
    expect(splitMat!.rgb[2]).toBeGreaterThan(splitMat!.rgb[0] + 0.05);
  });

  it('enforces exact distance to hole boundaries and never relaxes wallOffset for undersized spaces', () => {
    const wall = boxMesh(1, 'IfcWall', [0, 0, 0], [10, 3, 0.2], [0.8, 0.8, 0.8, 1]);
    // 10 m x 10 m floor (viewer Y=0, Radiance Z=0, Radiance Y in [0, 10]) with a 0.10 m x 0.10 m column hole at x=[5.05,5.15], y=[4.70,4.80].
    const rectY0 = (x0: number, y0: number, x1: number, y1: number): number[] => [
      x0, 0, -y0, x1, 0, -y0, x1, 0, -y1,
      x0, 0, -y0, x1, 0, -y1, x0, 0, -y1,
    ];
    const holeFloorPos = new Float32Array([
      ...rectY0(0, 0, 10, 4.70),
      ...rectY0(0, 4.80, 10, 10),
      ...rectY0(0, 4.70, 5.05, 4.80),
      ...rectY0(5.15, 4.70, 10, 4.80),
    ]);
    const spaceWithColumn: MeshData = {
      expressId: 601,
      ifcType: 'IfcSpace',
      positions: holeFloorPos,
      normals: new Float32Array(holeFloorPos.length),
      indices: new Uint32Array(Array.from({ length: holeFloorPos.length / 3 }, (_, i) => i)),
      color: [0.6, 0.8, 1, 0.2],
    };
    // 0.8 m x 0.8 m space cannot satisfy default 0.5 m wallOffset.
    const tinySpace = boxMesh(602, 'IfcSpace', [12, 0, -0.8], [12.8, 3, 0], [0.6, 0.8, 1, 0.2]);

    const res = exportRadianceFromMeshes([wall, spaceWithColumn, tinySpace], {
      latitude: 47.3769,
      longitude: 8.5417,
      gridSpacing: 0.5,
      wallOffset: 0.5,
    });

    const colGrid = res.grids.find((g) => g.spaceId === 601)!;
    expect(colGrid).toBeDefined();
    expect(colGrid.points.length).toBeGreaterThan(0);
    // Candidate (4.75, 4.75) is only 0.30 m from column edge x=5.05 and must be rejected.
    expect(colGrid.points.some((p) => Math.abs(p.position[0] - 4.75) < 0.01 && Math.abs(p.position[1] - 4.75) < 0.01)).toBe(false);
    // Every emitted sensor must be >= 0.50 m from the column hole [5.05,5.15]x[4.70,4.80].
    for (const p of colGrid.points) {
      const dx = Math.max(5.05 - p.position[0], 0, p.position[0] - 5.15);
      const dy = Math.max(4.70 - p.position[1], 0, p.position[1] - 4.80);
      expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(0.5 - 1e-4);
    }

    // Tiny 0.8 m x 0.8 m space must produce no grid and emit a warning instead of relaxing wallOffset.
    expect(res.grids.find((g) => g.spaceId === 602)).toBeUndefined();
    expect(res.warnings.some((w) => w.includes('IfcSpace #602') && w.includes('wallOffset'))).toBe(true);
  });

  it('handles T-junction hole edges, stacked same-plan floors, and preserves sensors along interior seams', () => {
    const wall = boxMesh(1, 'IfcWall', [0, 0, 0], [10, 6, 0.2], [0.8, 0.8, 0.8, 1]);
    const rectY = (x0: number, y0: number, x1: number, y1: number, z: number): number[] => [
      x0, z, -y0, x1, z, -y0, x1, z, -y1,
      x0, z, -y0, x1, z, -y1, x0, z, -y1,
    ];

    // (a) 10x10 floor with hole x=[5.5,7.5], y=[4.0,4.2] built from 4 strips so strip edges at y=4.0, 4.2
    // have an interior midpoint (x=5.0) and partly-shared T-junctions.
    const tJunctionPos = new Float32Array([
      ...rectY(0, 0, 10, 4.0, 0),
      ...rectY(0, 4.2, 10, 10, 0),
      ...rectY(0, 4.0, 5.5, 4.2, 0),
      ...rectY(7.5, 4.0, 10, 4.2, 0),
    ]);
    const tJunctionSpace: MeshData = {
      expressId: 603,
      ifcType: 'IfcSpace',
      positions: tJunctionPos,
      normals: new Float32Array(tJunctionPos.length),
      indices: new Uint32Array(Array.from({ length: tJunctionPos.length / 3 }, (_, i) => i)),
      color: [0.6, 0.8, 1, 0.2],
    };

    // (b) Two closed L-shaped prisms stacked vertically with identical XY plan: [0,10]x[0,5] U [0,5]x[5,10].
    const lLower1 = boxMesh(604, 'IfcSpace', [0, 0, -5], [10, 2.8, 0], [0.6, 0.8, 1, 0.2]);
    const lLower2 = boxMesh(604, 'IfcSpace', [0, 0, -10], [5, 2.8, -5], [0.6, 0.8, 1, 0.2]);
    const lUpper1 = boxMesh(604, 'IfcSpace', [0, 3, -5], [10, 5.8, 0], [0.6, 0.8, 1, 0.2]);
    const lUpper2 = boxMesh(604, 'IfcSpace', [0, 3, -10], [5, 5.8, -5], [0.6, 0.8, 1, 0.2]);

    const res = exportRadianceFromMeshes(
      [wall, tJunctionSpace, lLower1, lLower2, lUpper1, lUpper2],
      { latitude: 47.3769, longitude: 8.5417, gridSpacing: 0.5, wallOffset: 0.5 },
    );

    // (a) Candidate (6.25, 3.75) is 0.25 m from hole [5.5,7.5]x[4.0,4.2] and must be rejected.
    const tjGrid = res.grids.find((g) => g.spaceId === 603)!;
    expect(tjGrid).toBeDefined();
    expect(
      tjGrid.points.some((p) => Math.abs(p.position[0] - 6.25) < 0.01 && Math.abs(p.position[1] - 3.75) < 0.01),
    ).toBe(false);
    for (const p of tjGrid.points) {
      const dx = Math.max(5.5 - p.position[0], 0, p.position[0] - 7.5);
      const dy = Math.max(4.0 - p.position[1], 0, p.position[1] - 4.2);
      expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(0.5 - 1e-4);
    }

    // (c) Valid sensor (2.75, 3.75) sits 0.25 m from the interior T-junction seam y=4.0 (x in [0,5.5]) and MUST be kept.
    expect(
      tjGrid.points.some((p) => Math.abs(p.position[0] - 2.75) < 0.01 && Math.abs(p.position[1] - 3.75) < 0.01),
    ).toBe(true);

    // (b) Stacked L-shaped floors share XY wall x=5 (y in [5,10]): candidate (4.75, 7.25) is 0.25 m from it and must be rejected.
    const stackedGrid = res.grids.find((g) => g.spaceId === 604)!;
    expect(stackedGrid).toBeDefined();
    expect(
      stackedGrid.points.some((p) => Math.abs(p.position[0] - 4.75) < 0.01 && Math.abs(p.position[1] - 7.25) < 0.01),
    ).toBe(false);
    // Both stacked floor levels should still emit valid interior points (e.g. at (2.25, 7.25)).
    const atInterior = stackedGrid.points.filter(
      (p) => Math.abs(p.position[0] - 2.25) < 0.01 && Math.abs(p.position[1] - 7.25) < 0.01,
    );
    expect(atInterior.length).toBe(2);
  });

  it.skipIf(!existsSync(WASM_PATH))('exports a real IFC architecture sample to Radiance and reopens cleanly', async () => {
    const bytes = new Uint8Array(readFileSync(BUILDING_IFC));
    const result = await exportRadianceFromIfc(bytes, {
      name: 'building-architecture',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
      gridSpacing: 1.0,
    });

    expect(result.stats.opaqueTriangleCount).toBeGreaterThan(0);
    expect(result.stats.materialCount).toBeGreaterThan(0);
    expect(result.stats.spaceCount).toBeGreaterThan(0);
    expect(result.stats.totalSensorPoints).toBeGreaterThan(0);

    const reopened = parseRadianceBundle(packRadianceBundle(result));
    expect(reopened.materials.length).toBe(result.stats.materialCount);
    expect(Object.keys(reopened.grids).length).toBe(result.stats.spaceCount);

    // .ifcZIP input unwraps cleanly before GeometryProcessor.process.
    const zipped = zipSync({ 'building-architecture.ifc': bytes }, { level: 1 });
    const zipResult = await exportRadianceFromIfc(zipped, {
      name: 'building-architecture-zip',
      latitude: 47.3769,
      longitude: 8.5417,
      date: '2026-06-21T12:00:00Z',
      gridSpacing: 1.0,
    });
    expect(zipResult.stats.opaqueTriangleCount).toBe(result.stats.opaqueTriangleCount);
    expect(zipResult.stats.spaceCount).toBe(result.stats.spaceCount);
  });
});
