/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { generateFloorPlan } from './drawing-generator.js';
import { exportToSVG } from './svg-exporter.js';
import { exportToDXF } from './dxf-exporter.js';
import { box } from './drawing-stream.fixtures.test.js'; // a flat landing only
import type { Drawing2D, StairArrowParameters } from './types.js';

type V3 = [number, number, number];

/**
 * A straight flight of `steps` treads as stacked boxes, Y-up world. It rises
 * along `(dx, dz)` (a unit plan direction) from `from`; each step is `run` long
 * and `rise` high, 1 m across, so a diagonal flight has oriented treads.
 */
function flight(id: number, from: V3, dx: number, dz: number, steps = 10, ifcType = 'IfcStairFlight'): MeshData[] {
  const run = 0.28, rise = 0.18, half = 0.5;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < steps; i++) {
    const base = positions.length / 3;
    for (const h of [from[1], from[1] + rise * (i + 1)]) {
      for (const [s, t] of [[i * run, -half], [(i + 1) * run, -half], [(i + 1) * run, half], [i * run, half]]) {
        positions.push(from[0] + dx * s - dz * t, h, from[2] + dz * s + dx * t);
      }
    }
    for (const [a, b, c] of [[0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6], [0, 4, 5], [0, 5, 1], [1, 5, 6], [1, 6, 2], [2, 6, 7], [2, 7, 3], [3, 7, 4], [3, 4, 0]]) {
      indices.push(base + a, base + b, base + c);
    }
  }
  const verts = new Float32Array(positions);
  return [{ expressId: id, ifcType, modelIndex: 0, positions: verts, normals: new Float32Array(verts.length), indices: new Uint32Array(indices), color: [0.8, 0.8, 0.8, 1] }];
}

const options = { useGPU: false, includeHiddenLines: false, stairArrows: true } as const;
const arrows = (d: Drawing2D) => (d.planSymbols ?? []).filter((s) => s.kind === 'stair-arrow');
const params = (d: Drawing2D, id: number): StairArrowParameters => {
  const p = arrows(d).find((s) => s.entityId === id)?.symbol.parameters as StairArrowParameters | undefined;
  if (!p) throw new Error(`no stair arrow for ${id}`);
  return p;
};

describe('plans draw the walking-line UP arrow of a stair flight (#12694)', () => {
  it.each([
    ['+X', 1, 0],
    ['-X', -1, 0],
    ['+Z', 0, 1],
    ['-Z', 0, -1],
    ['diagonal', Math.SQRT1_2, -Math.SQRT1_2],
  ])('starts at the bottom step and points up the run (%s)', async (_name, dx, dz) => {
    const drawing = await generateFloorPlan(flight(5, [10, 0, 10], dx, dz), 2.5, options);
    const [arrow] = arrows(drawing);
    const [shaft] = arrow.lines;
    // The flight rises 1.8 m over 2.8 m of run below a 2.5 m cut, so the arrow spans all of it.
    expect(shaft.start.x).toBeCloseTo(10, 2);
    expect(shaft.start.y).toBeCloseTo(10, 2);
    const run = { x: shaft.end.x - shaft.start.x, y: shaft.end.y - shaft.start.y };
    expect(Math.hypot(run.x, run.y)).toBeCloseTo(2.8, 1);
    // Plan y is world z; the arrow follows the run, away from the bottom step.
    expect(run.x * dx + run.y * dz).toBeGreaterThan(2.7);
    expect(params(drawing, 5).direction).toBe('up');
    expect(arrow.lines).toHaveLength(3);
  });

  it('ends at the cut for a flight that crosses it and skips one entirely above it', async () => {
    const meshes = [...flight(5, [0, 0, 0], 1, 0), ...flight(6, [0, 3, 5], 1, 0)];
    const drawing = await generateFloorPlan(meshes, 0.9, options);
    expect(arrows(drawing).map((s) => s.entityId)).toEqual([5]);
    const [shaft] = arrows(drawing)[0].lines;
    // 0.9 m is the fifth tread, 1.12 to 1.4 m along the 2.8 m run.
    const length = shaft.end.x - shaft.start.x;
    expect(length).toBeGreaterThan(1.0);
    expect(length).toBeLessThan(1.5);
  });

  it('draws only IfcStairFlight and IfcStair, only on request, and into the SVG and DXF', async () => {
    const meshes = [...flight(5, [0, 0, 0], 1, 0, 10, 'IfcStair'), ...flight(6, [0, 0, 5], 1, 0, 10, 'IfcSlab'), ...flight(7, [0, 0, 9], 1, 0, 10, 'IfcStairFlightX')];
    const drawing = await generateFloorPlan(meshes, 2.5, options);
    expect(arrows(drawing).map((s) => s.entityId)).toEqual([5]);
    expect(exportToSVG(drawing)).toContain('data-symbol="stair-arrow"');
    expect(exportToDXF(drawing)).toContain('IFC-SYMBOLS');
    const off = await generateFloorPlan(meshes, 2.5, { ...options, stairArrows: false });
    expect(off.planSymbols).toBeUndefined();
  });

  it('leaves a flat landing without an arrow', async () => {
    const landing = box(8, [0, 0, 0], [2, 0.2, 2], { ifcType: 'IfcStairFlight' });
    expect(arrows(await generateFloorPlan([landing], 2.5, options))).toEqual([]);
  });
});
