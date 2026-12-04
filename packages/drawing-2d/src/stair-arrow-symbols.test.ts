/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { generateFloorPlan } from './drawing-generator.js';
import { exportToSVG } from './svg-exporter.js';
import { buildStairArrowSymbols } from './symbols/stair-arrow-symbols.js';
import { exportToDXF } from './dxf-exporter.js';
import { box } from './drawing-stream.fixtures.test.js';
import type { Drawing2D, StairArrowParameters } from './types.js';

/** A drawn box covering the whole plan, for calling the builder without a drawing. */
const everywhere = { min: { x: -1e9, y: -1e9 }, max: { x: 1e9, y: 1e9 } };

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

  it('skips a flight below the projection depth, as its body is', async () => {
    // generateFloorPlan projects 3 m below the cut; this flight tops out 6.7 m below a 2.5 m cut.
    expect(arrows(await generateFloorPlan(flight(5, [0, -6, 0], 1, 0), 2.5, options))).toEqual([]);
  });

  it('skips a flight hidden under the floor slab, as its body is', async () => {
    // The flight from the storey below ends under a solid slab; only this storey's flight shows.
    // Hidden-line removal runs with includeHiddenLines; without it the covered body is drawn too.
    const slab = box(7, [-1, -0.2, -1], [4, 0, 1], { ifcType: 'IfcSlab' });
    const meshes = [...flight(5, [0, -3, 0], 1, 0), slab, ...flight(6, [0, 0, 0], 1, 0)];
    expect(arrows(await generateFloorPlan(meshes, 1.2, { ...options, includeHiddenLines: true })).map((s) => s.entityId)).toEqual([6]);
  });

  it('draws no arrow without projection, where no treads below the cut are drawn', async () => {
    // Only the cut sections show: flight 6 is cut at its top two treads, too short for an arrow.
    const meshes = [...flight(5, [0, 0, 0], 1, 0), ...flight(6, [0, 1, 5], 1, 0)];
    expect(arrows(await generateFloorPlan(meshes, 2.5, { ...options, includeProjection: false }))).toEqual([]);
  });

  it('runs the arrow only over the part of a flight seen through the slab opening', async () => {
    // The storey-below flight is hidden under the slab up to x = 2.2 and seen in the opening beyond.
    const slab = box(7, [-1, -0.2, -1], [2.2, 0, 1], { ifcType: 'IfcSlab' });
    const drawing = await generateFloorPlan([...flight(5, [0, -3, 0], 1, 0), slab], 1.2, { ...options, includeHiddenLines: true });
    const [shaft] = arrows(drawing)[0].lines;
    expect(shaft.start.x).toBeGreaterThan(2.0);
    expect(shaft.end.x).toBeCloseTo(2.8, 1);
  });

  it('draws no IfcStair arrow over a drawn flight that has none of its own', async () => {
    // The flight is flat (a landing typed as a flight), so it gets no arrow; the stair body over it adds none either.
    const meshes = [box(5, [0, 0, -0.5], [2.8, 0.2, 0.5], { ifcType: 'IfcStairFlight' }), ...flight(9, [0, 0, 0], 1, 0, 10, 'IfcStair')];
    expect(arrows(await generateFloorPlan(meshes, 2.5, options))).toEqual([]);
  });

  it('keeps an IfcStair arrow over a flight of the storey below', async () => {
    const meshes = [...flight(5, [0, -2.5, 0], 1, 0), ...flight(9, [0, 0, 0], 1, 0, 10, 'IfcStair')];
    expect(arrows(await generateFloorPlan(meshes, 1.2, options)).map((s) => s.entityId)).toEqual([5, 9]);
  });

  it('draws one arrow when an IfcStair body covers its own flight', async () => {
    const meshes = [...flight(5, [0, 0, 0], 1, 0), ...flight(9, [0, 0, 0], 1, 0, 10, 'IfcStair')];
    expect(arrows(await generateFloorPlan(meshes, 2.5, options)).map((s) => s.entityId)).toEqual([5]);
  });

  it('starts the arrow where the drawn treads start, at the projection depth', async () => {
    // A flight from -2.5 to -0.7 m under a 1.2 m cut: edges below 1.2 - 3 = -1.8 m are not projected.
    const [shaft] = arrows(await generateFloorPlan(flight(5, [0, -2.5, 0], 1, 0), 1.2, options))[0].lines;
    expect(shaft.start.x).toBeGreaterThan(0.8);
    expect(shaft.start.x).toBeLessThan(1.4);
    expect(shaft.end.x).toBeCloseTo(2.8, 1);
  });

  it('keeps the IfcStair arrow when its covering flight is not drawn', () => {
    const meshes = [...flight(5, [0, 0, 0], 1, 0), ...flight(9, [0, 0, 0], 1, 0, 10, 'IfcStair')];
    const plane = { axis: 'y' as const, position: 2.5, flipped: false };
    const drawn = buildStairArrowSymbols(meshes, plane, (_m, id) => (id === 5 ? undefined : everywhere));
    expect(drawn.map((s) => s.entityId)).toEqual([9]);
  });

  it('draws no arrows on a plan looking up', () => {
    expect(buildStairArrowSymbols(flight(5, [0, 0, 0], 1, 0), { axis: 'y', position: 2.5, flipped: true }, () => everywhere)).toEqual([]);
  });

  it('runs the arrow along the treads, not over a landing in the same mesh', async () => {
    // Ten treads to x = 2.8 at 1.8 m, then a 1.2 m landing at that height, one element.
    const landing = box(5, [2.8, 1.6, -0.5], [4, 1.8, 0.5], { ifcType: 'IfcStairFlight' });
    const [shaft] = arrows(await generateFloorPlan([...flight(5, [0, 0, 0], 1, 0), landing], 2.5, options))[0].lines;
    expect(shaft.start.x).toBeCloseTo(0, 1);
    expect(shaft.end.x).toBeGreaterThan(2.4);
    expect(shaft.end.x).toBeLessThan(3.3);
    expect(shaft.start.y).toBeCloseTo(0, 1);
  });

  it('leaves a flat landing without an arrow', async () => {
    const landing = box(8, [0, 0, 0], [2, 0.2, 2], { ifcType: 'IfcStairFlight' });
    expect(arrows(await generateFloorPlan([landing], 2.5, options))).toEqual([]);
  });
});
