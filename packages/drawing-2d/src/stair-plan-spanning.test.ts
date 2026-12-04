/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import { box } from './drawing-stream.fixtures.test.js';
import { projectTo2D } from './math.js';
import type { DrawingLine, MeshOutline2D, SectionAxis, SectionConfig } from './types.js';

/**
 * A straight stair flight tread surface: 1 m wide (x), 4 m of run (z), rising
 * from y = 0 to y = 3 (Y-up). Cut at y = 1.2 it crosses the plan cut at run
 * z = 1.6: the run below 1.6 is under the cut, the rest is above it.
 */
const flight = (drop = 0): MeshData => ({
  expressId: 1891, ifcType: 'IfcStairFlight', modelIndex: 0, color: [1, 1, 1, 1],
  positions: new Float32Array([0, -drop, 0, 1, -drop, 0, 1, 3 - drop, 4, 0, 3 - drop, 4]),
  normals: new Float32Array(12),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
});

/** Footprint-rectangle stand-in for the Rust `meshOutline2d` (axis y only). */
function outlineOf(mesh: MeshData, axis: SectionAxis): MeshOutline2D | null {
  expect(axis).toBe('y');
  const p = mesh.positions;
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  for (let i = 0; i < p.length; i += 3) { xs.push(p[i]); ys.push(p[i + 1]); zs.push(p[i + 2]); }
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const ring = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].flatMap(([x, z]) => {
    const q = projectTo2D({ x, y: 0, z }, 'y', false);
    return [q.x, q.y];
  });
  return { contours: [new Float32Array(ring)], axisMin: Math.min(...ys), axisMax: Math.max(...ys) };
}

const planConfig = (cutY: number): SectionConfig => ({
  plane: { axis: 'y', position: cutY, flipped: false },
  projectionDepth: 5, projectionBelowDepth: 5, projectionAboveDepth: 5,
  includeHiddenLines: false, creaseAngle: 30, scale: 100,
});
const planOptions = { useGPU: false, includeHiddenLines: false, includeProjection: true, includeEdges: true, mergeLines: false } as const;

type Outliner = (mesh: MeshData, axis: SectionAxis) => MeshOutline2D | null;
const projectionLines = async (meshes: MeshData[], config: SectionConfig, outlineProvider?: Outliner) =>
  (await new Drawing2DGenerator().generate(meshes, config, { ...planOptions, outlineProvider }))
    .lines.filter((l) => l.category === 'projection');

// The run coordinate in drawing space: whichever axis of the 2D plane z maps to.
const at = (z: number) => projectTo2D({ x: 0, y: 0, z }, 'y', false);
const useX = Math.abs(at(4).x - at(0).x) > Math.abs(at(4).y - at(0).y);
const run = (q: { x: number; y: number }) => (useX ? q.x : q.y);
const ends = (ls: DrawingLine[]) => ls.flatMap((l) => [run(l.line.start), run(l.line.end)]);
const TOL = 1e-4;
const near = (r: number, a: number) => Math.abs(r - a) < TOL;
/** A side of the flight: a line along the run, not across it. */
const along = (l: DrawingLine) => !near(run(l.line.end), run(l.line.start));

/** Run endpoints `rs` lie within a..b and reach both ends. */
function expectSpan(rs: number[], a: number, b: number) {
  expect(rs.length).toBeGreaterThan(0);
  expect(rs.filter((r) => r < Math.min(a, b) - TOL || r > Math.max(a, b) + TOL), `outside ${a}..${b}`).toEqual([]);
  expect(rs.some((r) => near(r, a)), `reaches ${a}`).toBe(true);
  expect(rs.some((r) => near(r, b)), `reaches ${b}`).toBe(true);
}

async function plan(cutY: number, config: Partial<SectionConfig> = {}) {
  const lines = await projectionLines([flight()], { ...planConfig(cutY), ...config }, outlineOf);
  // The run reaches the cut height at z = cutY / 0.75 (1.6 for a cut at 1.2).
  const [a0, aCut, a4] = [run(at(0)), run(at(cutY / 0.75)), run(at(4))];
  const dashedLines = lines.filter((l) => l.visibility === 'hidden');
  return {
    // Sides only: a cross-line at the cut or far end would satisfy a reach check alone.
    solid: ends(lines.filter((l) => l.visibility === 'visible' && along(l))),
    dashed: ends(dashedLines.filter(along)),
    // The lines across the run, checked on their own.
    solidCross: ends(lines.filter((l) => l.visibility === 'visible' && !along(l))),
    dashedCross: ends(dashedLines.filter((l) => !along(l))),
    dashedSegs: dashedLines.map((l) => [run(l.line.start), run(l.line.end)]),
    start: a0, cutRun: aCut, far: a4,
  };
}

describe('stair flight crossing the plan cut (#12652)', () => {
  // 1.3 and 0.7 have no exact float32 value, so the clipped halves reach the cut only up to rounding.
  it.each([
    [1.2, false], [1.3, false], [0.7, false], [1.2, true], [1.3, true], [0.7, true],
  ])('draws the run below a cut at %s solid and the run above it dashed (bounded %s)', async (cutY, clipProjectionBands) => {
    const { solid, dashed, solidCross, dashedCross, start, cutRun, far } = await plan(cutY, { clipProjectionBands });
    // Solid from the start of the run up to the cut, dashed from there to the far end.
    expectSpan(solid, start, cutRun);
    expectSpan(dashed, cutRun, far);
    // Solid edges across the run at the start and the cut, dashed only at the far end.
    expectSpan(solidCross, start, cutRun);
    expect(solidCross.filter((r) => !near(r, start) && !near(r, cutRun))).toEqual([]);
    expectSpan(dashedCross, far, far);
  });

  it('keeps the whole footprint below a shallow projection depth, as it did unsplit', async () => {
    // The run below the cut reaches 1.2 m down, past a 0.5 m depth; the default path never truncates.
    const { solid, start } = await plan(1.2, { projectionBelowDepth: 0.5 });
    expect(solid.some((r) => near(r, start))).toBe(true);
  });

  it('keeps an element resting on the cut dashed, without a solid base face', async () => {
    // A 1 m box from y = 1.5 (exact in float32) up: the below window keeps only its base face.
    const resting = box(7, [0, 1.5, 0], [1, 2.5, 1], { ifcType: 'IfcFurnishingElement' });
    for (const clipProjectionBands of [false, true]) {
      const lines = await projectionLines([resting], { ...planConfig(1.5), clipProjectionBands }, outlineOf);
      expect(lines.filter((l) => l.visibility === 'visible')).toEqual([]);
      expect(lines.some((l) => l.visibility === 'hidden')).toBe(true);
    }
  });

  it('does not draw the shared cut boundary a second time as a dashed line', async () => {
    const { dashedSegs, cutRun } = await plan(1.2);
    expect(dashedSegs.length).toBeGreaterThan(0);
    expect(dashedSegs.some(([a, b]) => near(a, cutRun) && near(b, cutRun))).toBe(false);
  });

  it('keeps a flight wholly below the cut solid and wholly above it dashed', async () => {
    const visibilities = async (cutY: number) =>
      new Set((await projectionLines([flight()], planConfig(cutY), outlineOf)).map((l) => l.visibility));
    expect(await visibilities(4)).toEqual(new Set(['visible']));
    expect(await visibilities(-1)).toEqual(new Set(['hidden']));
  });

  it('draws a flight the provider cannot outline as it did unsplit, from its own silhouette', async () => {
    expect(await projectionLines([flight()], planConfig(1.2), () => null))
      .toEqual(await projectionLines([flight()], planConfig(1.2)));
  });

  it('trims overhead across every mesh of one element, as the bounded path does', async () => {
    // Two pieces of one element crossing the cut at z = 1.6 and z = 2.6: the first one's dashed
    // sides over 1.6..2.6 lie on the second one's solid sides.
    const lines = (clipProjectionBands: boolean) =>
      projectionLines([flight(), flight(0.75)], { ...planConfig(1.2), clipProjectionBands }, outlineOf);
    const sorted = (ls: DrawingLine[]) => ls.map((l) => JSON.stringify(l)).sort();
    const unbounded = await lines(false);
    expect(sorted(unbounded)).toEqual(sorted(await lines(true)));
    // Independent of the trim: dashed sides (lines along the run) lie within 2.6..4 and reach both
    // ends; dashed cross-lines sit only at the far end, none at the cut.
    const dashed = unbounded.filter((l) => l.visibility === 'hidden');
    expectSpan(ends(dashed.filter(along)), run(at(2.6)), run(at(4)));
    expectSpan(ends(dashed.filter((l) => !along(l))), run(at(4)), run(at(4)));
  });
});
