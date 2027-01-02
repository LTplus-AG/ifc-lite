/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The plan's pure maths (charter #6232 M2.4): the click pick (smallest
 * outline wins, holes are not inside), the grid's fade-out threshold, the
 * framing of an empty storey, the cut linework the plan snaps to, and the
 * ghost footprint fallback.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SnapCandidate, Vec2 } from '@/lib/snap/types';
import type { Workplane } from '@/lib/commands/modeling/types';
import { query } from '@/test/snap-fixture.js';
import { sX, sY } from '@/lib/rooms/plate-geometry';
import { GRID_MIN_PX_PER_M, fitPlan, pickPlanEntity, planGrid, screenToLocal } from './plan-fit';
import { createPlanCutSource, planCutLinework } from './plan-cut-source';
import { convexHull, ghostFootprints } from './plan-ghost';
import type { MeshData } from '@ifc-lite/geometry';
import { createSectionConfig } from '@ifc-lite/drawing-2d';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import { composeStoreyWorkplane } from '@/lib/commands/modeling/workplane';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { degreesToRadians, ZERO_ROTATION, type PointPlacement } from '@/lib/model-placement/rotation';
import { mapPlanDrawing, planCutFrame, type PlanCutLine, type PlanCutPolygon } from './usePlanCut';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const poly = (entityId: number, outer: Vec2[], holes: Vec2[][] = []): PlanCutPolygon => ({ entityId, ifcType: 'IfcWall', outer, holes });

describe('pickPlanEntity', () => {
  const slab = poly(1, rect(0, 0, 10, 10));
  const wall = poly(2, rect(2, 2, 6, 3));
  const ring = poly(3, rect(20, 0, 30, 10), [rect(22, 2, 28, 8)]);

  it('picks the smallest outline containing the point, whatever the draw order', () => {
    assert.equal(pickPlanEntity([slab, wall], [3, 2.5]), 2);
    assert.equal(pickPlanEntity([wall, slab], [3, 2.5]), 2);
    assert.equal(pickPlanEntity([slab, wall], [8, 8]), 1);
  });

  it('a point in a hole is not inside, and empty space picks nothing', () => {
    assert.equal(pickPlanEntity([ring], [25, 5]), null);
    assert.equal(pickPlanEntity([ring], [21, 5]), 3);
    assert.equal(pickPlanEntity([slab], [-1, 5]), null);
  });
});

describe('planGrid', () => {
  it('is not drawn below the pixels-per-metre threshold', () => {
    assert.equal(planGrid({ scale: GRID_MIN_PX_PER_M - 0.5, offX: 0, offY: 0 }, 800, 600), null);
    assert.ok(planGrid({ scale: GRID_MIN_PX_PER_M, offX: 0, offY: 0 }, 800, 600));
  });

  it('draws 1 m lines at their screen positions, fading in', () => {
    const fit = { scale: 50, offX: 10, offY: 590 };
    const grid = planGrid(fit, 800, 600)!;
    assert.equal(grid.spacing, 1);
    assert.equal(grid.opacity, 1);
    assert.deepEqual(grid.xs.slice(0, 3), [10, 60, 110], 'x = 0, 1, 2 m');
    assert.ok(grid.ys.includes(590), 'y = 0 m');
    const faint = planGrid({ scale: 12, offX: 0, offY: 0 }, 800, 600)!;
    assert.ok(faint.opacity > 0 && faint.opacity < 1);
  });
});

describe('fitPlan / screenToLocal', () => {
  it('frames an empty storey round its origin, y up', () => {
    const fit = fitPlan([], [], [], 800, 600);
    const centre = screenToLocal(fit, 400, 300);
    assert.ok(Math.abs(centre[0]) < 1e-9 && Math.abs(centre[1]) < 1e-9, 'the origin is centred');
    assert.ok(sY(fit, 1) < sY(fit, 0), 'local +y is up the screen');
    const back = screenToLocal(fit, sX(fit, 2.5), sY(fit, -1.5));
    assert.deepEqual(back.map((v) => +v.toFixed(9)), [2.5, -1.5]);
  });

  it('fills a narrow pane with a small margin (#6232 M2.4 review: Fit left the storey at half the pane)', () => {
    const fit = fitPlan([poly(1, rect(0, 0, 12, 10))], [], [], 308, 895);
    const width = sX(fit, 12) - sX(fit, 0);
    assert.ok(width / 308 >= 0.9, `the storey spans ${(width / 308).toFixed(2)} of the pane width`);
    assert.ok(sX(fit, 0) >= 12 - 1e-9 && sX(fit, 12) <= 308 - 12 + 1e-9, 'and keeps a margin');
  });

  it('frames the cut and the wall axes together', () => {
    const fit = fitPlan([poly(1, rect(0, 0, 4, 1))], [], [{ expressId: 9, a: [0, 5], b: [4, 5] }], 800, 600);
    for (const p of [[0, 0], [4, 5]] as Vec2[]) {
      const x = sX(fit, p[0]), y = sY(fit, p[1]);
      assert.ok(x >= 0 && x <= 800 && y >= 0 && y <= 600, `${p} is on screen`);
    }
  });

  it('an oversized grid label cannot invert the plan or its pointer transform (#6232)', () => {
    const fit = fitPlan([], [], [{ a: [100, 200], b: [106, 204] }], 308, 895, 5000);
    assert.ok(Number.isFinite(fit.scale) && fit.scale > 0, 'file-supplied AxisTags cannot flip the view');
    for (const p of [[100, 200], [106, 204]] as Vec2[]) {
      const x = sX(fit, p[0]), y = sY(fit, p[1]);
      assert.ok(x >= 0 && x <= 308 && y >= 0 && y <= 895, 'the grid crossing stays on the narrow canvas');
      assert.deepEqual(screenToLocal(fit, x, y).map((v) => +v.toFixed(6)), p);
    }
  });
});

describe('planCutLinework', () => {
  it('snaps to outline edges (holes too) and visible projection lines only', () => {
    const lines = planCutLinework(
      [poly(1, rect(0, 0, 2, 1), [rect(0.5, 0.25, 1, 0.75)])],
      [
        { a: [5, 0], b: [6, 0], entityId: 2, category: 'projection', hidden: false },
        { a: [7, 0], b: [8, 0], entityId: 2, category: 'projection', hidden: true },
      ],
    );
    assert.equal(lines.segments?.length, 4 + 4 + 1);
    assert.equal(lines.midpoints, true);
    assert.ok(!lines.segments?.some(([a]) => a[0] === 7), 'occluded lines are not snap targets');
  });

  it('skips reading distant coordinates on a warm plan cut (#15259)', () => {
    let reads = 0;
    const far: Vec2 = [100, 100];
    Object.defineProperty(far, 0, { get() { reads++; return 100; } });
    const line = (a: Vec2, b: Vec2): PlanCutLine => ({ a, b, entityId: 1, category: 'projection', hidden: false });
    const cut = planCutLinework([], [
      line([0, 0], [1, 0]),
      ...Array.from({ length: 1024 }, () => line(far, far)),
    ]);
    const source = createPlanCutSource(() => cut);
    const q = query([0, 0]);
    const collect = () => {
      const out: SnapCandidate[] = [];
      source.collect(q, 1, out, { locus: { kind: 'free' }, cursor: q.cursor });
      return out;
    };

    const expected = collect();
    assert.deepEqual(expected.map(({ kind }) => kind), ['endpoint', 'endpoint', 'midpoint', 'edge']);
    collect();
    reads = 0;
    assert.deepEqual(collect(), expected);
    assert.equal(reads, 0);
  });
});

describe('ghost footprint', () => {
  // A plane whose local (x, y) is render (x, −z), like a storey plan.
  const storeyPlane = { renderToLocal: (p: readonly number[]) => [p[0], -p[2], p[1]] } as unknown as Workplane;

  it('convexHull drops interior and collinear points', () => {
    const hull = convexHull([[0, 0], [2, 0], [1, 0], [2, 2], [0, 2], [1, 1]]);
    assert.equal(hull.length, 4);
    assert.ok(!hull.some((p) => p[0] === 1), 'no interior or collinear point survives');
  });

  it('maps each ghost mesh onto the workplane before wrapping it', () => {
    const box = new Float32Array([0, 0, 0, 3, 0, 0, 3, 0, -1, 0, 0, -1, 0, 3, 0, 3, 3, -1]);
    const [footprint] = ghostFootprints([{ expressId: 1, positions: box, normals: box, indices: new Uint32Array(), color: [0, 0, 0, 1] }], storeyPlane);
    const tidy = footprint.map((p) => p.map((v) => v + 0)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    assert.deepEqual(tidy, [[0, 0], [0, 1], [3, 0], [3, 1]]);
  });

  it('adds MeshData.origin before mapping a local-frame ghost onto the workplane', () => {
    const box = new Float32Array([0, 0, 0, 3, 0, 0, 3, 0, -1, 0, 0, -1, 0, 3, 0, 3, 3, -1]);
    const [footprint] = ghostFootprints([{
      expressId: 1, positions: box, normals: box, indices: new Uint32Array(), color: [0, 0, 0, 1],
      origin: [10, 2, -5],
    }], storeyPlane);
    const tidy = footprint.map((p) => p.map((v) => v + 0)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    assert.deepEqual(tidy, [[10, 5], [10, 6], [13, 5], [13, 6]]);

    // Preserves double-precision origin components alongside local f32 vertices.
    const [far] = ghostFootprints([{
      expressId: 2, positions: new Float32Array([0, 0, 0, 0.25, 0, 0, 0, 0, -1]),
      normals: new Float32Array(9), indices: new Uint32Array(), color: [0, 0, 0, 1],
      origin: [100_000.125, 0, -200_000.25],
    }], storeyPlane);
    const farTidy = far.map((p) => p.map((v) => v + 0)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    assert.deepEqual(farTidy, [[100_000.125, 200_000.25], [100_000.125, 200_001.25], [100_000.375, 200_000.25]]);
  });
});

function wallBoxMesh(expressId: number, x0: number, y0: number, x1: number, y1: number, z1 = 3): MeshData {
  // Storey-local (x, y, z) → unplaced render Y-up (x, z, -y)
  const zNear = -y1;
  const zFar = -y0;
  const positions = new Float32Array([
    x0, 0, zNear, x1, 0, zNear, x1, z1, zNear, x0, z1, zNear,
    x0, 0, zFar, x1, 0, zFar, x1, z1, zFar, x0, z1, zFar,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  return {
    expressId,
    ifcType: 'IfcWall',
    modelIndex: 0,
    positions,
    normals: new Float32Array(positions.length),
    indices,
    color: [1, 1, 1, 1],
  };
}

describe('planCutFrame on turned and moved models (#14913)', () => {
  for (const scenario of [
    { label: '90° heading about off-zero pivot + translation', deg: 90, pivot: [6, 1.5, 0] as [number, number, number], translation: [12, -5, 2] as [number, number, number] },
    { label: '23° heading about off-zero pivot + translation', deg: 23, pivot: [11, -7.5, 0] as [number, number, number], translation: [-8, 14, 1.5] as [number, number, number] },
  ]) {
    it(`keeps cut outline, hit test, and ghost aligned in storey-local space (${scenario.label})`, async () => {
      const { Drawing2DGenerator } = await loadDrawing2DHeavy();
      const gen = new Drawing2DGenerator();
      await gen.initialize();

      const mesh = wallBoxMesh(42, 2, 1, 8, 2, 3);
      const zeroBounds = { min: { x: 2, y: 0, z: -2 }, max: { x: 8, y: 3, z: -1 } };
      const geometry = {
        meshes: [mesh],
        coordinateInfo: {
          originShift: { x: 0, y: 0, z: 0 },
          originalBounds: { min: { ...zeroBounds.min }, max: { ...zeroBounds.max } },
          shiftedBounds: { min: { ...zeroBounds.min }, max: { ...zeroBounds.max } },
          hasLargeCoordinates: false,
        },
      };
      const placement: PointPlacement = {
        translation: scenario.translation,
        rotation: { angle: degreesToRadians(scenario.deg), pivot: scenario.pivot },
      };

      modelRotationBaker.clear();
      try {
        // Real ModelRotationBaker turns the live mesh vertices in place.
        modelRotationBaker.reconcile(new Map([['m1', { geometry, rotation: placement.rotation }]]));

        const plane = composeStoreyWorkplane({
          modelId: 'm1',
          spec: { kind: 'storey', storeyId: 1, offset: 0 },
          plan: { origin: [0, 0], axisX: [1, 0] },
          elevation: 0,
          coordinateInfo: undefined,
          alignment: null,
          placement,
        });

        const { cutY, map } = planCutFrame(plane, placement, 0);
        const drawing = await gen.generate([mesh], createSectionConfig('y', cutY), {
          includeProjection: false,
          includeEdges: false,
          includeHiddenLines: false,
          mergeLines: false,
          useGPU: false,
        });
        const mapped = mapPlanDrawing(drawing, map);
        assert.ok(mapped.polygons.length > 0, 'cut produced wall polygon');

        const xs = mapped.polygons.flatMap((p) => p.outer.map(([x]) => x));
        const ys = mapped.polygons.flatMap((p) => p.outer.map(([, y]) => y));
        assert.ok(Math.abs(Math.min(...xs) - 2) < 1e-3, `minX expected 2, got ${Math.min(...xs)}`);
        assert.ok(Math.abs(Math.max(...xs) - 8) < 1e-3, `maxX expected 8, got ${Math.max(...xs)}`);
        assert.ok(Math.abs(Math.min(...ys) - 1) < 1e-3, `minY expected 1, got ${Math.min(...ys)}`);
        assert.ok(Math.abs(Math.max(...ys) - 2) < 1e-3, `maxY expected 2, got ${Math.max(...ys)}`);

        // Hit test inside the storey-local wall succeeds, and matches a door/wall ghost placed via plane.localToRender.
        assert.equal(pickPlanEntity(mapped.polygons, [5, 1.5]), 42, 'click at storey-local wall centre hits wall 42');
        const ghostCorner = (lx: number, ly: number) => plane.localToRender([lx, ly, 0]);
        const c0 = ghostCorner(4, 1);
        const c1 = ghostCorner(6, 1);
        const c2 = ghostCorner(6, 2);
        const c3 = ghostCorner(4, 2);
        const [ghostPoly] = ghostFootprints([{
          expressId: 99,
          positions: new Float32Array([...c0, ...c1, ...c2, ...c3]),
          normals: new Float32Array(12),
          indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
          color: [0, 0, 0, 1],
        }], plane);
        assert.equal(pickPlanEntity(mapped.polygons, [5, 1.5]), 42);
        assert.ok(ghostPoly.every(([gx, gy]) => gx >= 3.99 && gx <= 6.01 && gy >= 0.99 && gy <= 2.01), `ghost footprint aligns with cut: ${JSON.stringify(ghostPoly)}`);
      } finally {
        modelRotationBaker.reconcile(new Map([['m1', { geometry, rotation: ZERO_ROTATION }]]));
        modelRotationBaker.clear();
      }
    });
  }
});
