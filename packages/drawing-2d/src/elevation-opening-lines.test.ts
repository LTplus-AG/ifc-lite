/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator, generateSection } from './drawing-generator.js';
import { createSectionConfig } from './section-config.js';
import { generateWithPlanSymbols, type PlanOpeningInfo } from './symbols/opening-symbols.js';
import { withoutSymbolizedBodies } from './symbols/symbolized-bodies.js';
import { exportToSVG } from './svg-exporter.js';
import { exportToDXF } from './dxf-exporter.js';
import { box } from './drawing-stream.fixtures.test.js';
import { makeEntityKey, type Drawing2D, type Point2D } from './types.js';

type V3 = [number, number, number];

/** A 0.9 x 2.1 m door standing out of a wall, x 1 to 1.9 (to `maxX`); `localToWorld` rows are the placement's (row-major, Y-up). */
function door(id: number, rows: { x?: V3; z?: V3 } = {}, ifcType = 'IfcDoor', maxX = 1.9): MeshData {
  const x = rows.x ?? [1, 0, 0];
  const z = rows.z ?? [0, 0, 1];
  const localToWorld = [x[0], 0, z[0], 1, x[1], 1, z[1], 0, x[2], 0, z[2], 0, 0, 0, 0, 1];
  return box(id, [1, 0, -0.1], [maxX, 2.1, 0], { ifcType, localToWorld });
}
const wall = box(1, [-2, 0, -0.3], [4, 2.7, -0.1]);

/** A door rotated by `degrees` about the vertical axis, centred where the upright one is. */
function turned(id: number, degrees: number): MeshData {
  const r = (degrees * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const centre = [1.45, 0, -0.05];
  const base = door(id);
  const positions = new Float32Array(base.positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const dx = base.positions[i] - centre[0];
    const dz = base.positions[i + 2] - centre[2];
    positions.set([centre[0] + dx * c + dz * s, base.positions[i + 1], centre[2] - dx * s + dz * c], i);
  }
  const localToWorld = [c, 0, s, 1.45, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1];
  return { ...base, positions, localToWorld };
}

const info = (operationType: string): Map<number, PlanOpeningInfo> => new Map([[20, { operationType }]]);

async function elevation(meshes: MeshData[], openings: Map<number, PlanOpeningInfo>, view: { flipped?: boolean; position?: number } = {}): Promise<Drawing2D> {
  const generator = new Drawing2DGenerator();
  try {
    await generator.initialize();
    const config = createSectionConfig('z', view.position ?? 1, { projectionDepth: 5, scale: 100 });
    config.plane.flipped = view.flipped ?? false;
    const keyed = new Map([...openings].map(([id, v]) => [makeEntityKey(0, id), v]));
    return await generateWithPlanSymbols(meshes, config, { openingSymbols: true, openings: keyed }, (drawn) => generator.generate(drawn, config, { useGPU: false, includeHiddenLines: false }));
  } finally {
    generator.dispose();
  }
}

const linesOf = (d: Drawing2D, id = 20): Array<{ start: Point2D; end: Point2D }> =>
  (d.planSymbols ?? []).filter((s) => s.kind === 'opening-lines' && s.entityId === id).flatMap((s) => s.lines);
const points = (d: Drawing2D, id = 20): Point2D[] => linesOf(d, id).flatMap((l) => [l.start, l.end]);
const has = (pts: Point2D[], x: number, y: number) => pts.some((p) => Math.abs(p.x - x) < 1e-4 && Math.abs(p.y - y) < 1e-4);
const xRange = (pts: Point2D[]) => [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x))];

describe('elevations draw door and window opening lines (#13064)', () => {
  it('draws a dashed triangle from the far corners to the middle of the hinge side', async () => {
    const left = await elevation([wall, door(20)], info('SINGLE_SWING_LEFT'));
    const pts = points(left);
    expect(has(pts, 1, 1.05)).toBe(true); // apex: middle of the left side
    expect(has(pts, 1.9, 0)).toBe(true);
    expect(has(pts, 1.9, 2.1)).toBe(true);
    expect(xRange(pts)[0]).toBeCloseTo(1, 4);
    expect(linesOf(left).length).toBeGreaterThan(4); // dashed, not two plain sides
    for (const l of linesOf(left)) expect(Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y)).toBeLessThan(0.5);

    const right = points(await elevation([wall, door(20)], info('.SINGLE_SWING_RIGHT.')));
    expect(has(right, 1.9, 1.05)).toBe(true);
    expect(has(right, 1, 0)).toBe(true);
  });

  it('mirrors the hinge side for a view from the other side and for a mirrored placement', async () => {
    // From behind (flipped) the sheet x is -x: a left hinge, at world x = 1, is the right-most point.
    const behind = points(await elevation([wall, door(20)], info('SINGLE_SWING_LEFT'), { flipped: true, position: -1 }));
    expect(has(behind, -1, 1.05)).toBe(true);
    expect(xRange(behind)[1]).toBeCloseTo(-1, 4);
    // A placement whose local X runs the other way hinges on the other side.
    const mirrored = points(await elevation([wall, door(20, { x: [-1, 0, 0] })], info('SINGLE_SWING_LEFT')));
    expect(has(mirrored, 1.9, 1.05)).toBe(true);
  });

  it('draws one triangle per leaf of a double door and half a door for a fixed panel beside the leaf', async () => {
    const double = points(await elevation([wall, door(20)], info('DOUBLE_DOOR_SINGLE_SWING')));
    expect(has(double, 1, 1.05)).toBe(true);
    expect(has(double, 1.9, 1.05)).toBe(true);
    const fixed = points(await elevation([wall, door(20)], info('SWING_FIXED_LEFT')));
    expect(xRange(fixed)[1]).toBeCloseTo(1.45, 4);
    expect(has(fixed, 1, 1.05)).toBe(true);
  });

  it('draws an arrow in the slide direction', async () => {
    const left = points(await elevation([wall, door(20)], info('SLIDING_TO_LEFT')));
    const [lo, hi] = xRange(left);
    expect(has(left, lo, 1.05)).toBe(true); // the tip
    expect(has(left, hi, 1.05)).toBe(true); // the tail
    expect(Math.max(...left.map((p) => p.y))).toBeLessThan(1.3);
    expect(left.filter((p) => p.x === lo).length).toBeGreaterThan(1); // the head's two barbs meet at the tip
    // The right arrow's tip is at 0.8 of the leaf, x = 1.72: the shaft and both barbs end there, and the tail is at x = 1.18.
    const right = points(await elevation([wall, door(20)], info('SLIDING_TO_RIGHT')));
    expect(xRange(right)[0]).toBeCloseTo(1.18, 4);
    expect(xRange(right)[1]).toBeCloseTo(1.72, 4);
    expect(right.filter((p) => Math.abs(p.x - 1.72) < 1e-4 && Math.abs(p.y - 1.05) < 1e-4).length).toBeGreaterThanOrEqual(3);
  });

  it('keeps the barbs of an arrow shorter than its dash gap whole, not reversed past their ends', async () => {
    // A 0.8 m door at scale 1:100: the barbs are 0.089 m long against a 0.1 m gap, so they cannot be cut in two.
    const narrow = door(20, {}, 'IfcDoor', 1.8);
    const pts = points(await elevation([wall, narrow], info('SLIDING_TO_LEFT')));
    // Barbs run from (1.24, 1.01 or 1.09) to the tip (1.16, 1.05); a dash of negative length would leave that box.
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(1.16 - 1e-4);
      expect(p.y).toBeGreaterThanOrEqual(1.01 - 1e-4);
      expect(p.y).toBeLessThanOrEqual(1.09 + 1e-4);
    }
    expect(has(pts, 1.24, 1.09)).toBe(true);
    expect(has(pts, 1.24, 1.01)).toBe(true);

    // A 0.9 m door at scale 1:100: each barb is 0.100623 m long (just over the 0.1 m gap) and must stay one whole barb, not two endpoint dots.
    const standard = await elevation([wall, door(20)], info('SLIDING_TO_LEFT'));
    const barbs = linesOf(standard).filter((l) => Math.abs(l.start.y - l.end.y) > 1e-4);
    expect(barbs).toHaveLength(2);
    for (const b of barbs) {
      expect(Math.hypot(b.end.x - b.start.x, b.end.y - b.start.y)).toBeCloseTo(Math.hypot(0.09, 0.045), 4);
    }
    const shaft = linesOf(standard).filter((l) => Math.abs(l.start.y - l.end.y) <= 1e-4);
    expect(shaft.length).toBeGreaterThan(1);
  });

  it('draws nothing for a door at a glancing angle or edge-on, and does at a slight angle', async () => {
    for (const degrees of [60, 90]) {
      const d = await elevation([wall, turned(20, degrees)], info('SINGLE_SWING_LEFT'));
      expect(d.planSymbols ?? [], `${degrees} degrees`).toEqual([]);
    }
    expect(linesOf(await elevation([wall, turned(20, 10)], info('SINGLE_SWING_LEFT'))).length).toBeGreaterThan(0);
  });

  it('draws nothing for a door with no stated operation, folding, or one in front of the view plane', async () => {
    expect((await elevation([wall, door(20)], new Map())).planSymbols ?? []).toEqual([]);
    expect((await elevation([wall, door(20)], info('FOLDING_TO_LEFT'))).planSymbols ?? []).toEqual([]);
    expect((await elevation([wall, door(20)], info('SINGLE_SWING_LEFT'), { position: -0.05 })).planSymbols ?? []).toEqual([]);
  });

  it('draws window panels from their operations: a hinged panel its triangle, a fixed one nothing', async () => {
    const window = (): MeshData => door(20, {}, 'IfcWindow');
    const casement = points(await elevation([wall, window()], new Map([[20, { partitioningType: 'DOUBLE_PANEL_VERTICAL', panelOperations: ['FIXEDCASEMENT', 'SIDEHUNGRIGHTHAND'] }]])));
    expect(has(casement, 1.9, 1.05)).toBe(true); // apex on the right of the right panel
    expect(xRange(casement)[0]).toBeCloseTo(1.45, 4); // nothing on the fixed left panel
    const fixed = await elevation([wall, window()], new Map([[20, { panelOperations: ['FIXEDCASEMENT'] }]]));
    expect(fixed.planSymbols ?? []).toEqual([]);
    const none = await elevation([wall, window()], new Map([[20, { partitioningType: 'SINGLE_PANEL' }]]));
    expect(none.planSymbols ?? []).toEqual([]);
    const tilt = points(await elevation([wall, window()], new Map([[20, { panelOperations: ['TILTANDTURNLEFTHAND'] }]])));
    expect(has(tilt, 1, 1.05)).toBe(true);
    expect(has(tilt, 1.45, 0)).toBe(true); // the tilt triangle's apex, in the middle of the bottom
  });

  it('reaches the lines through generateSection with openingSymbols, and leaves a section without it unchanged', async () => {
    const options = { useGPU: false, includeHiddenLines: false };
    const operations = new Map([[makeEntityKey(0, 20), { operationType: 'SINGLE_SWING_LEFT' }]]);
    const with_ = await generateSection([wall, door(20)], 'z', 1, { ...options, openingSymbols: true, openings: operations });
    expect(has(points(with_), 1, 1.05)).toBe(true);
    const without = await generateSection([wall, door(20)], 'z', 1, options);
    expect(without.planSymbols ?? []).toEqual([]);
  });

  it('exports the lines through the SVG and DXF symbol layers while keeping the door body', async () => {
    const d = await elevation([wall, door(20)], info('SINGLE_SWING_LEFT'));
    expect(withoutSymbolizedBodies(d)).toBe(d);
    const n = linesOf(d).length;
    const svg = exportToSVG(d);
    expect(svg).toContain('data-symbol="opening-lines"');
    expect(svg).toMatch(/<line\b[^>]*data-entity-id="20"[^>]*\/>/);
    expect(svg.match(/<g data-entity-id="20" data-ifc-type="IfcDoor" data-symbol="opening-lines"[^>]*>([^]*?)<\/g>/)?.[1].match(/<line /g)).toHaveLength(n);
    expect(exportToDXF(d)).toContain('IFC-SYMBOLS');
  });
});
