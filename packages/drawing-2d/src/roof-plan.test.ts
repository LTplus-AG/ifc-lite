/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A roof plan shows the roof. The roof is a hip roof as a BIM authoring tool exports it: one IfcRoof with a body of
 * its own, eaves at 3.0 m around 8 x 6 m, a ridge from x 2 to 6 at 4.5 m and four hips. Through `generateFloorPlan`
 * its plan drew the eaves' outline at best, and none of the ridge or the hips; a projection shallower than the roof
 * was tall cut it off above its eaves.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { generateFloorPlan } from './drawing-generator.js';
import { projectTo2D } from './math.js';
import type { DrawingLine, MeshOutline2D, Point2D, SectionAxis } from './types.js';

type P3 = [number, number, number];
const OPTIONS = { useGPU: false, mergeLines: false, includeHiddenLines: true } as const;

/** The hip roof: eaves at y 3.0, ridge at y 4.5, wound outward (slopes up, underside down). */
const V: P3[] = [[0, 3, 0], [8, 3, 0], [8, 3, 6], [0, 3, 6], [2, 4.5, 3], [6, 4.5, 3]];
const TRIANGLES = [
  [0, 4, 5], [0, 5, 1], // south slope
  [1, 5, 2], // east hip end
  [2, 5, 4], [2, 4, 3], // north slope
  [3, 4, 0], // west hip end
  [0, 1, 2], [0, 2, 3], // underside
];

function roof(ifcType: string, triangles: number[][] = TRIANGLES, vertices: P3[] = V): MeshData {
  const positions = new Float32Array(vertices.flat());
  return {
    expressId: 7, ifcType, modelIndex: 0, positions, normals: new Float32Array(positions.length),
    indices: new Uint32Array(triangles.flat()), color: [1, 1, 1, 1],
  };
}

/** The mesh's footprint, as the `meshOutline2d` binding gives it: the eaves, with the roof's extent along the axis. */
function footprint(mesh: MeshData, axis: SectionAxis, flipped: boolean): MeshOutline2D {
  const ring = [0, 1, 2, 3].flatMap((i) => {
    const p = projectTo2D({ x: V[i][0], y: V[i][1], z: V[i][2] }, axis, flipped);
    return [p.x, p.y];
  });
  return { contours: [ring], axisMin: 3, axisMax: 4.5 };
}

const at = (i: number): Point2D => projectTo2D({ x: V[i][0], y: V[i][1], z: V[i][2] }, 'y', false);
const RIDGE: [Point2D, Point2D] = [at(4), at(5)];
const HIPS: Array<[Point2D, Point2D]> = [[at(0), at(4)], [at(3), at(4)], [at(1), at(5)], [at(2), at(5)]];
const EAVES: Array<[Point2D, Point2D]> = [[at(0), at(1)], [at(1), at(2)], [at(2), at(3)], [at(3), at(0)]];

/** How much of the segment `a`-`b` (0 to 1) the `lines` lying along it cover, within 1 cm. */
function coverage(lines: readonly DrawingLine[], [a, b]: [Point2D, Point2D]): number {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
  const off = (p: Point2D) => Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux);
  const along = (p: Point2D) => (p.x - a.x) * ux + (p.y - a.y) * uy;
  const spans = lines.filter((l) => off(l.line.start) < 0.01 && off(l.line.end) < 0.01)
    .map((l) => [along(l.line.start), along(l.line.end)].sort((m, n) => m - n))
    .map(([s, e]) => [Math.max(0, s), Math.min(len, e)]).filter(([s, e]) => e > s).sort((m, n) => m[0] - n[0]);
  let covered = 0, reach = 0;
  for (const [s, e] of spans) { if (e > reach) { covered += e - Math.max(s, reach); reach = e; } }
  return covered / len;
}

const drawn = (lines: DrawingLine[], visibility: 'visible' | 'hidden') =>
  lines.filter((l) => l.category === 'projection' && l.visibility === visibility);

describe('a roof plan shows the roof', () => {
  // A roof plan above the roof: the projection reaches y 3.5 to 6.5, so the eaves at 3.0 lie below its floor.
  it('draws the ridge and the four hips, solid', async () => {
    const lines = drawn((await generateFloorPlan([roof('IfcRoof')], 6.5, { ...OPTIONS, outlineProvider: footprint })).lines, 'visible');
    expect(coverage(lines, RIDGE), 'ridge').toBeGreaterThan(0.95);
    HIPS.forEach((hip, i) => expect(coverage(lines, hip), `hip ${i}`).toBeGreaterThan(0.95));
    EAVES.forEach((eave, i) => expect(coverage(lines, eave), `eave ${i}`).toBeGreaterThan(0.95));
  });

  it('draws the roof down to its eaves from its silhouette too', async () => {
    const all = (await generateFloorPlan([roof('IfcRoof')], 6.5, OPTIONS)).lines.filter((l) => l.category === 'projection');
    EAVES.forEach((eave, i) => expect(coverage(all, eave), `eave ${i}`).toBeGreaterThan(0.95));
    expect(coverage(drawn(all, 'visible'), RIDGE), 'ridge').toBeGreaterThan(0.95);
  });

  it('a plan cutting the roof draws the hips below the cut solid and the ridge above it dashed', async () => {
    const lines = (await generateFloorPlan([roof('IfcRoof')], 4.2, { ...OPTIONS, outlineProvider: footprint })).lines;
    const visible = drawn(lines, 'visible');
    const hidden = drawn(lines, 'hidden');
    // The cut crosses each hip 0.3 m under the ridge: solid on the lower 80%, dashed on the upper 20%.
    HIPS.forEach(([eave, ridge], i) => {
      const cut: Point2D = { x: eave.x + (ridge.x - eave.x) * 0.8, y: eave.y + (ridge.y - eave.y) * 0.8 };
      expect(coverage(visible, [eave, cut]), `hip ${i} lower solid`).toBeGreaterThan(0.95);
      expect(coverage(hidden, [cut, ridge]), `hip ${i} upper dashed`).toBeGreaterThan(0.95);
      expect(coverage(visible, [cut, ridge]), `hip ${i} upper not solid`).toBeLessThan(0.05);
    });
    expect(coverage(hidden, RIDGE), 'ridge, overhead').toBeGreaterThan(0.95);
    expect(coverage(visible, RIDGE), 'no solid ridge').toBeLessThan(0.05);
  });

  it('draws the ridge, hips, eaves, and cut styles when a whole slope has reversed winding', async () => {
    // Reversing the south slope's triangles ([0,4,5] and [0,5,1]) leaves net volume positive, so global volume orientation misses them.
    const reversedSouth = TRIANGLES.map((tri, i) => (i <= 1 ? [tri[0], tri[2], tri[1]] : tri));
    const singleFlipped = TRIANGLES.map((tri, i) => (i === 0 ? [tri[0], tri[2], tri[1]] : tri));

    for (const [label, tris] of [['single triangle', singleFlipped], ['whole south slope', reversedSouth]] as const) {
      const above = drawn((await generateFloorPlan([roof('IfcRoof', tris)], 6.5, { ...OPTIONS, outlineProvider: footprint })).lines, 'visible');
      expect(coverage(above, RIDGE), `${label}: ridge`).toBeGreaterThan(0.95);
      HIPS.forEach((hip, i) => expect(coverage(above, hip), `${label}: hip ${i}`).toBeGreaterThan(0.95));
      EAVES.forEach((eave, i) => expect(coverage(above, eave), `${label}: eave ${i}`).toBeGreaterThan(0.95));

      // Without an outlineProvider, eaves come from silhouettes and must remain intact too.
      const sil = (await generateFloorPlan([roof('IfcRoof', tris)], 6.5, OPTIONS)).lines.filter((l) => l.category === 'projection');
      EAVES.forEach((eave, i) => expect(coverage(sil, eave), `${label}: silhouette eave ${i}`).toBeGreaterThan(0.95));
      expect(coverage(drawn(sil, 'visible'), RIDGE), `${label}: silhouette ridge`).toBeGreaterThan(0.95);

      // Cut at y = 4.2: cut styles remain intact (each hip solid lower 80% / dashed upper 20%, ridge dashed, cut lines present).
      const cutLines = (await generateFloorPlan([roof('IfcRoof', tris)], 4.2, { ...OPTIONS, outlineProvider: footprint })).lines;
      const visible = drawn(cutLines, 'visible');
      const hidden = drawn(cutLines, 'hidden');
      HIPS.forEach(([eave, ridge], i) => {
        const cut: Point2D = { x: eave.x + (ridge.x - eave.x) * 0.8, y: eave.y + (ridge.y - eave.y) * 0.8 };
        expect(coverage(visible, [eave, cut]), `${label}: hip ${i} lower solid`).toBeGreaterThan(0.95);
        expect(coverage(hidden, [cut, ridge]), `${label}: hip ${i} upper dashed`).toBeGreaterThan(0.95);
        expect(coverage(visible, [cut, ridge]), `${label}: hip ${i} upper not solid`).toBeLessThan(0.05);
      });
      expect(coverage(hidden, RIDGE), `${label}: ridge overhead`).toBeGreaterThan(0.95);
      expect(coverage(visible, RIDGE), `${label}: no solid ridge`).toBeLessThan(0.05);
      expect(cutLines.filter((l) => l.category === 'cut').length, `${label}: cut section lines`).toBeGreaterThan(0);
    }
  });

  it('excludes creases on a vaulted roof underside while orienting reversed top faces', async () => {
    // Vaulted underside crease runs from (0, 3.5, 2) to (8, 3.5, 2), offset from the top ridge at z = 3.
    const vaultedV: P3[] = [
      ...V,
      [0, 3.5, 2], [8, 3.5, 2], // 6, 7: interior soffit crease
    ];
    const vaultedTris: number[][] = [
      [0, 5, 4], [0, 5, 1], // south slope with [0,4,5] reversed
      [1, 5, 2], // east hip end
      [2, 5, 4], [2, 4, 3], // north slope
      [3, 4, 0], // west hip end
      [0, 1, 7], [0, 7, 6], // south underside slope (facing down)
      [6, 7, 2], [6, 2, 3], // north underside slope (facing down)
      [1, 2, 7], [3, 0, 6], // east & west underside end caps
    ];
    const soffitCrease: [Point2D, Point2D] = [
      projectTo2D({ x: 0, y: 3.5, z: 2 }, 'y', false),
      projectTo2D({ x: 8, y: 3.5, z: 2 }, 'y', false),
    ];
    const lines = drawn(
      (await generateFloorPlan([roof('IfcRoof', vaultedTris, vaultedV)], 6.5, { ...OPTIONS, outlineProvider: footprint })).lines,
      'visible',
    );
    expect(coverage(lines, RIDGE), 'top ridge').toBeGreaterThan(0.95);
    expect(coverage(lines, soffitCrease), 'underside crease excluded').toBeLessThan(0.05);
  });

  it('draws no creases for a mesh that is not a roof', async () => {
    const lines = drawn((await generateFloorPlan([roof('IfcWall')], 6.5, { ...OPTIONS, outlineProvider: footprint })).lines, 'visible');
    expect(coverage(lines, RIDGE), 'ridge').toBeLessThan(0.05);
  });

  it('keeps ridge, hips, valley, and boundary eaves on an open roof shell whose first index is a ridge vertex', async () => {
    // Open shell (no underside triangles): a valley roof with ridge vertex 0 (y = 4.5, above the
    // area-averaged height 3.75) at indices[0], which makes `meshWindingSign` negative on an open shell.
    const valleyV: P3[] = [
      [0, 4.5, 0], [4, 3, 0], [8, 4.5, 0],
      [0, 4.5, 6], [4, 3, 6], [8, 4.5, 6],
    ];
    const valleyTris = [
      [0, 3, 4], [0, 4, 1], // west slope facing (+x, +y)
      [1, 4, 5], [1, 5, 2], // east slope facing (-x, +y)
    ];
    const valleyLine: [Point2D, Point2D] = [
      projectTo2D({ x: 4, y: 3, z: 0 }, 'y', false),
      projectTo2D({ x: 4, y: 3, z: 6 }, 'y', false),
    ];
    const valleyBounds: Array<[Point2D, Point2D]> = [
      [projectTo2D({ x: 0, y: 4.5, z: 0 }, 'y', false), projectTo2D({ x: 8, y: 4.5, z: 0 }, 'y', false)],
      [projectTo2D({ x: 8, y: 4.5, z: 0 }, 'y', false), projectTo2D({ x: 8, y: 4.5, z: 6 }, 'y', false)],
      [projectTo2D({ x: 8, y: 4.5, z: 6 }, 'y', false), projectTo2D({ x: 0, y: 4.5, z: 6 }, 'y', false)],
      [projectTo2D({ x: 0, y: 4.5, z: 6 }, 'y', false), projectTo2D({ x: 0, y: 4.5, z: 0 }, 'y', false)],
    ];
    const valleyFootprint = (_mesh: MeshData, axis: SectionAxis, flipped: boolean): MeshOutline2D => {
      const ring = [0, 2, 5, 3].flatMap((i) => {
        const p = projectTo2D({ x: valleyV[i][0], y: valleyV[i][1], z: valleyV[i][2] }, axis, flipped);
        return [p.x, p.y];
      });
      return { contours: [ring], axisMin: 3, axisMax: 4.5 };
    };

    const withProvider = drawn(
      (await generateFloorPlan([roof('IfcRoof', valleyTris, valleyV)], 6.5, { ...OPTIONS, outlineProvider: valleyFootprint })).lines,
      'visible',
    );
    expect(coverage(withProvider, valleyLine), 'open shell valley crease').toBeGreaterThan(0.95);

    // Boundary edges on the silhouette path (no outlineProvider) must also stay intact.
    const withoutProvider = (await generateFloorPlan([roof('IfcRoof', valleyTris, valleyV)], 6.5, OPTIONS))
      .lines.filter((l) => l.category === 'projection');
    expect(coverage(drawn(withoutProvider, 'visible'), valleyLine), 'silhouette open shell valley crease').toBeGreaterThan(0.95);
    valleyBounds.forEach((edge, i) => expect(coverage(withoutProvider, edge), `open shell boundary ${i}`).toBeGreaterThan(0.95));
  });

  it('classifies the upper piece of a cut hip as dashed when float lerp lands just below the cut (2..Float32(4.9) at cut 3.6)', async () => {
    // With eaves at y = 2 and ridge at Float32(4.9), linear interpolation at cut y = 3.6 gives mid.y = 3.5999999999999996.
    const vertices: P3[] = [[0, 2, 0], [8, 2, 0], [8, 2, 6], [0, 2, 6], [2, 4.9, 3], [6, 4.9, 3]];
    const cutY = 3.6;
    const tCut = (cutY - 2) / (Math.fround(4.9) - 2);
    const lines = (await generateFloorPlan([roof('IfcRoof', TRIANGLES, vertices)], cutY, {
      ...OPTIONS,
      outlineProvider: (_mesh, axis, flipped) => {
        const ring = [0, 1, 2, 3].flatMap((i) => {
          const p = projectTo2D({ x: vertices[i][0], y: vertices[i][1], z: vertices[i][2] }, axis, flipped);
          return [p.x, p.y];
        });
        return { contours: [ring], axisMin: 2, axisMax: Math.fround(4.9) };
      },
    })).lines;
    const visible = drawn(lines, 'visible');
    const hidden = drawn(lines, 'hidden');
    HIPS.forEach(([eave, ridge], i) => {
      const cut: Point2D = { x: eave.x + (ridge.x - eave.x) * tCut, y: eave.y + (ridge.y - eave.y) * tCut };
      expect(coverage(visible, [eave, cut]), `hip ${i} lower has solid coverage`).toBeGreaterThan(0.7);
      expect(coverage(hidden, [cut, ridge]), `hip ${i} upper dashed`).toBeGreaterThan(0.95);
      expect(coverage(visible, [cut, ridge]), `hip ${i} upper not solid`).toBeLessThan(0.05);
    });
    expect(coverage(hidden, RIDGE), 'ridge overhead dashed').toBeGreaterThan(0.95);
    expect(coverage(visible, RIDGE), 'ridge not solid').toBeLessThan(0.05);
  });

  it('splits a cut roof using roof-deepened bands when eaves extend past the original below depth', async () => {
    // Eaves at y = 1.0, ridge at y = 4.5, cut at y = 4.2: generateFloorPlan uses projectionDepth = 3,
    // so eaves lie 3.2 m below the cut (past the original below band).
    const deepV: P3[] = [[0, 1, 0], [8, 1, 0], [8, 1, 6], [0, 1, 6], [2, 4.5, 3], [6, 4.5, 3]];
    let providerCalls = 0;
    const meshFootprint = (mesh: MeshData, axis: SectionAxis, flipped: boolean): MeshOutline2D => {
      providerCalls += 1;
      let axisMin = Infinity;
      let axisMax = -Infinity;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
        const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
        if (y < axisMin) axisMin = y;
        if (y > axisMax) axisMax = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const corners: P3[] = [[minX, axisMin, minZ], [maxX, axisMin, minZ], [maxX, axisMin, maxZ], [minX, axisMin, maxZ]];
      const ring = corners.flatMap(([x, y, z]) => {
        const p = projectTo2D({ x, y, z }, axis, flipped);
        return [p.x, p.y];
      });
      return { contours: [ring], axisMin, axisMax };
    };
    const lines = (await generateFloorPlan([roof('IfcRoof', TRIANGLES, deepV)], 4.2, {
      ...OPTIONS,
      outlineProvider: meshFootprint,
    })).lines;
    expect(providerCalls, 'split-at-cut outlines both halves').toBe(2);
    const visible = drawn(lines, 'visible');
    const hidden = drawn(lines, 'hidden');
    EAVES.forEach((eave, i) => expect(coverage(visible, eave), `deep eave ${i} solid`).toBeGreaterThan(0.95));
    expect(coverage(hidden, RIDGE), 'ridge overhead dashed').toBeGreaterThan(0.95);
    expect(coverage(visible, RIDGE), 'ridge not solid').toBeLessThan(0.05);
  });
});
