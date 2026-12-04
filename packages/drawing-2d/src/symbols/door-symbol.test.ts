/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { DoorSymbolGenerator } from './door-symbol.js';
import type { DoorSwingParameters, Line2D, OpeningInfo, Point2D } from '../types.js';

describe('DoorSymbolGenerator.generateSymbol (single swing)', () => {
  const generator = new DoorSymbolGenerator();
  const center = { x: 10, y: 0 };
  const width = 2;
  const wallDir = { x: 1, y: 0 };
  const swingDir = { x: 0, y: 1 };

  it('places the hinge on the -wallDir side of center for a left-hinged door', () => {
    const result = generator.generateSymbol(center, width, 'SINGLE_SWING_LEFT', wallDir, swingDir);
    const params = result.symbol.parameters as DoorSwingParameters;
    // hingeOffset = -halfWidth along wallDir => hinge x < center.x
    expect(params.hingePoint.x).toBeLessThan(center.x);
  });

  it('places the hinge on the +wallDir side of center for a right-hinged door', () => {
    const result = generator.generateSymbol(center, width, 'SINGLE_SWING_RIGHT', wallDir, swingDir);
    const params = result.symbol.parameters as DoorSwingParameters;
    expect(params.hingePoint.x).toBeGreaterThan(center.x);
  });
});

describe('DoorSymbolGenerator: swing arc must agree with the leaf line', () => {
  // A door symbol's swing arc traces the path of the leaf's free (non-hinge) tip as it
  // rotates from closed (flat against the wall) to open. Therefore the arc MUST end exactly
  // where the leaf line ends — anything else means the drawing shows the leaf swinging into
  // a different room than the arc.
  //
  // wallDir and swingDir are deliberately non-axis-aligned, and each has two non-zero
  // components, so a swapped x/y basis (or a sign flip on only one axis) cannot hide behind
  // a coincidental zero component the way an axis-aligned fixture would.
  const generator = new DoorSymbolGenerator();
  const center = { x: 10, y: 5 };
  const width = 2;
  const halfWidth = width / 2;
  // wallDir is a unit vector along (3, 4); swingDir is wallDir rotated +90 degrees (CCW),
  // matching DoorSymbolGenerator.getPerpendicularDirection / generateFromOpening's convention.
  const wallDir = { x: 0.6, y: 0.8 };
  const swingDir = { x: -0.8, y: 0.6 };

  function expectPointCloseTo(actual: { x: number; y: number }, expected: { x: number; y: number }) {
    expect(actual.x).toBeCloseTo(expected.x, 9);
    expect(actual.y).toBeCloseTo(expected.y, 9);
  }

  it.each([
    ['SINGLE_SWING_LEFT', 'left'],
    ['SINGLE_SWING_RIGHT', 'right'],
    ['DOUBLE_SWING_LEFT', 'left'],
    ['DOUBLE_SWING_RIGHT', 'right'],
  ] as const)('%s: arc end and leaf tip coincide, arc start is the opposite jamb', (operation, hingeSide) => {
    const result = generator.generateSymbol(center, width, operation, wallDir, swingDir);

    const hingeOffset = hingeSide === 'left' ? -halfWidth : halfWidth;
    const expectedHinge = {
      x: center.x + wallDir.x * hingeOffset,
      y: center.y + wallDir.y * hingeOffset,
    };
    const expectedLeafEnd = {
      x: expectedHinge.x + swingDir.x * width,
      y: expectedHinge.y + swingDir.y * width,
    };
    // Closed position: the leaf lies flat along the wall, reaching the opposite jamb.
    const expectedArcStart = {
      x: expectedHinge.x + wallDir.x * (hingeSide === 'left' ? width : -width),
      y: expectedHinge.y + wallDir.y * (hingeSide === 'left' ? width : -width),
    };

    const params = result.symbol.parameters as DoorSwingParameters;
    expectPointCloseTo(params.hingePoint, expectedHinge);

    const leaf = result.lines[0];
    expectPointCloseTo(leaf.start, expectedHinge);
    expectPointCloseTo(leaf.end, expectedLeafEnd);

    const arcSegments = generator['config'].arcSegments as number;
    const arcFirst = result.lines[1];
    const arcLast = result.lines[arcSegments];

    expectPointCloseTo(arcFirst.start, expectedArcStart);
    // The critical assertion: the arc's open end must coincide with the leaf's open tip.
    expectPointCloseTo(arcLast.end, expectedLeafEnd);

    // The SVG arc path must agree too: it also has to end at the leaf tip.
    expect(result.arcPath).toBeDefined();
    const match = result.arcPath?.match(
      /^M\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+A\s+[\d.eE+-]+\s+[\d.eE+-]+\s+0\s+\d\s+\d\s+([\d.eE+-]+)\s+([\d.eE+-]+)$/
    );
    expect(match).not.toBeNull();
    if (match) {
      const svgStart = { x: parseFloat(match[1]), y: parseFloat(match[2]) };
      const svgEnd = { x: parseFloat(match[3]), y: parseFloat(match[4]) };
      expectPointCloseTo(svgStart, expectedArcStart);
      expectPointCloseTo(svgEnd, expectedLeafEnd);
    }
  });
});

// #8232: hinge side from the door's own frame (IFC4.3 IfcDoorTypeOperationEnum: LEFT hinges on
// local -X seen along +Y; the leaf opens to +Y), so a mirrored placement flips the hand.
describe('DoorSymbolGenerator.generateFromOpening with the door frame (#8232)', () => {
  const generator = new DoorSymbolGenerator();
  const bounds = { min: { x: 9, y: -0.1 }, max: { x: 11, y: 0.1 } };
  const opening = (doorOperation: 'SINGLE_SWING_LEFT' | 'SINGLE_SWING_RIGHT') =>
    ({ type: 'door', openingId: 1, hostElementId: 2, width: 2, height: 2.1, doorOperation }) as unknown as OpeningInfo;
  const X = { x: 1, y: 0 };
  const Y = { x: 0, y: 1 };
  const hinge = (op: 'SINGLE_SWING_LEFT' | 'SINGLE_SWING_RIGHT', x: Point2D, y: Point2D) => {
    const r = generator.generateFromOpening(opening(op), bounds, X, { x, y });
    const lines = r.lines;
    const p = r.symbol.parameters as DoorSwingParameters;
    // leaf is lines[0]: hinge -> tip; the tip must agree with the arc's last point.
    const tip = lines[0].end;
    const arcEnd = lines[lines.length - 1].end;
    return { hinge: p.hingePoint, tip, arcEnd, arcStart: lines[1].start };
  };

  it('right-handed frame: LEFT hinges on -X, RIGHT on +X, both swing to +Y', () => {
    expect(hinge('SINGLE_SWING_LEFT', X, Y).hinge.x).toBeCloseTo(9);
    expect(hinge('SINGLE_SWING_RIGHT', X, Y).hinge.x).toBeCloseTo(11);
    expect(hinge('SINGLE_SWING_LEFT', X, Y).tip.y).toBeGreaterThan(0);
  });

  it('mirrored frame (X reversed, negative determinant) flips the hand', () => {
    const mirrored = { x: -1, y: 0 };
    expect(hinge('SINGLE_SWING_LEFT', mirrored, Y).hinge.x).toBeCloseTo(11);
    expect(hinge('SINGLE_SWING_RIGHT', mirrored, Y).hinge.x).toBeCloseTo(9);
  });

  it('mirrored frame (Y reversed) swings to -Y, with the arc still closing on the leaf tip and the opposite jamb', () => {
    const r = hinge('SINGLE_SWING_LEFT', X, { x: 0, y: -1 });
    expect(r.tip.y).toBeLessThan(0);
    expect(r.arcEnd.x).toBeCloseTo(r.tip.x, 9);
    expect(r.arcEnd.y).toBeCloseTo(r.tip.y, 9);
    expect(r.arcStart.x).toBeCloseTo(11, 9); // closed leaf lies along the wall to the far jamb
    expect(r.arcStart.y).toBeCloseTo(0, 9);
  });

  it('without a frame it keeps using wallDirection', () => {
    const r = generator.generateFromOpening(opening('SINGLE_SWING_RIGHT'), bounds, X);
    expect((r.symbol.parameters as DoorSwingParameters).hingePoint.x).toBeCloseTo(11);
  });

  it('a non-finite frame falls back to wallDirection', () => {
    const nan = { x: { x: Number.NaN, y: 0 }, y: { x: 0, y: 1 } };
    const r = generator.generateFromOpening(opening('SINGLE_SWING_RIGHT'), bounds, X, nan);
    expect((r.symbol.parameters as DoorSwingParameters).hingePoint.x).toBeCloseTo(11);
  });
});

// #12620: DOUBLE_DOOR_DOUBLE_SWING leaves swing both ways (IFC4.3 IfcDoorTypeOperationEnum), so
// each one also gets an arc on the side opposite the swing direction.
describe('DoorSymbolGenerator: DOUBLE_DOOR_DOUBLE_SWING (#12620)', () => {
  const generator = new DoorSymbolGenerator();
  const center = { x: 10, y: 0 };
  const X = { x: 1, y: 0 };
  const frames: Array<[string, Point2D, Point2D]> = [
    ['right-handed', X, { x: 0, y: 1 }],
    ['X reversed', { x: -1, y: 0 }, { x: 0, y: 1 }],
    ['Y reversed', X, { x: 0, y: -1 }],
  ];
  const side = (p: Point2D, swing: Point2D) => (p.x - center.x) * swing.x + (p.y - center.y) * swing.y;

  for (const [name, wall, swing] of frames) {
    it(`${name}: each leaf gets an arc on the far side too, closing on its tip and on the closed leaf`, () => {
      const lines = generator.generateSymbol(center, 2, 'DOUBLE_DOOR_DOUBLE_SWING', wall, swing).lines;
      const single = generator.generateSymbol(center, 2, 'DOUBLE_DOOR_SINGLE_SWING', wall, swing).lines;
      expect(single).toHaveLength(2 + 2 * 16);
      expect(lines).toHaveLength(2 + 4 * 16);
      expect(lines.slice(0, single.length)).toEqual(single);
      const hinges = [-1, 1].map((s) => ({ x: center.x + wall.x * s, y: center.y + wall.y * s }));
      const extra = lines.slice(single.length);
      for (const l of extra) {
        for (const p of [l.start, l.end]) {
          expect(side(p, swing)).toBeLessThan(1e-9);
          const r = hinges.map((h) => Math.hypot(p.x - h.x, p.y - h.y));
          expect(Math.min(...r.map((v) => Math.abs(v - 1)))).toBeLessThan(1e-9);
        }
      }
      hinges.forEach((h, i) => {
        const tip = { x: h.x - swing.x, y: h.y - swing.y };
        const own = extra.slice(i * 16, (i + 1) * 16);
        for (const l of own) expect(Math.hypot(l.start.x - h.x, l.start.y - h.y)).toBeCloseTo(1, 9);
        const ends = [own[0].start, own[own.length - 1].end];
        expect(ends.some((p) => Math.hypot(p.x - tip.x, p.y - tip.y) < 1e-9)).toBe(true);
        // the other end rests on the closed leaf, whose free edge is the centre of the opening
        expect(ends.some((p) => Math.hypot(p.x - center.x, p.y - center.y) < 1e-9)).toBe(true);
      });
    });
  }
});

// #12632: a sliding or folding door shows its operation. Left is local -X, as for swing doors
// "viewed in the direction of the positive y-axis"; the symbol sits on the local +Y side.
describe('DoorSymbolGenerator: sliding and folding doors show their operation (#12632)', () => {
  const generator = new DoorSymbolGenerator();
  const center = { x: 10, y: 5 };
  const width = 1;
  const frames: Array<[string, Point2D, Point2D]> = [
    ['right-handed', { x: 1, y: 0 }, { x: 0, y: 1 }],
    ['X reversed', { x: -1, y: 0 }, { x: 0, y: 1 }],
    ['Y reversed', { x: 1, y: 0 }, { x: 0, y: -1 }],
    ['rotated', { x: Math.SQRT1_2, y: Math.SQRT1_2 }, { x: -Math.SQRT1_2, y: Math.SQRT1_2 }],
  ];
  const near = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-9;
  /** Local (u along the wall, v to the swing side) coordinates of a sheet point. */
  const localOf = (wall: Point2D, swing: Point2D) => (p: Point2D) => ({
    u: (p.x - center.x) * wall.x + (p.y - center.y) * wall.y,
    v: (p.x - center.x) * swing.x + (p.y - center.y) * swing.y,
  });
  /** Arrow tips: points where at least three off-leaf line ends meet (shaft end and both head strokes). */
  const tips = (lines: Line2D[]) => {
    const ends = lines.flatMap((l) => [l.start, l.end]);
    return ends.filter((p, i) => ends.findIndex((q) => near(p, q)) === i && ends.filter((q) => near(p, q)).length >= 3);
  };

  for (const [name, wall, swing] of frames) {
    const local = localOf(wall, swing);
    const leafAndArrows = (op: 'SLIDING_TO_LEFT' | 'SLIDING_TO_RIGHT' | 'DOUBLE_DOOR_SLIDING') => {
      const lines = generator.generateSymbol(center, width, op, wall, swing).lines;
      const onAxis = lines.filter((l) => Math.abs(local(l.start).v) < 1e-9 && Math.abs(local(l.end).v) < 1e-9);
      const arrows = lines.filter((l) => !onAxis.includes(l));
      return { onAxis, arrows };
    };

    for (const [op, sign] of [['SLIDING_TO_LEFT', -1], ['SLIDING_TO_RIGHT', 1]] as const) {
      it(`${name}: ${op} has the leaf across the opening and an arrow off it pointing ${sign < 0 ? '-X' : '+X'}`, () => {
        const { onAxis, arrows } = leafAndArrows(op);
        const span = onAxis.flatMap((l) => [local(l.start).u, local(l.end).u]);
        expect(Math.min(...span)).toBeCloseTo(-width / 2, 9);
        expect(Math.max(...span)).toBeCloseTo(width / 2, 9);
        expect(arrows.length).toBeGreaterThanOrEqual(3);
        for (const l of arrows) for (const p of [l.start, l.end]) expect(local(p).v).toBeGreaterThan(1e-3);
        const [tip, ...more] = tips(arrows);
        expect(more).toEqual([]);
        const tipU = local(tip).u;
        for (const l of arrows) for (const p of [l.start, l.end]) expect(sign * (tipU - local(p).u)).toBeGreaterThanOrEqual(-1e-9);
        expect(Math.sign(tipU)).toBe(sign);
      });
    }

    it(`${name}: DOUBLE_DOOR_SLIDING has an arrow on each leaf pointing away from the centre`, () => {
      const { arrows } = leafAndArrows('DOUBLE_DOOR_SLIDING');
      for (const l of arrows) for (const p of [l.start, l.end]) expect(local(p).v).toBeGreaterThan(1e-3);
      expect(tips(arrows).map((p) => Math.sign(local(p).u)).sort()).toEqual([-1, 1]);
    });

    for (const [op, stack] of [['FOLDING_TO_LEFT', -1], ['FOLDING_TO_RIGHT', 1]] as const) {
      it(`${name}: ${op} is one connected zigzag folded against the ${stack < 0 ? '-X' : '+X'} jamb, on the +Y side`, () => {
        const lines = generator.generateSymbol(center, width, op, wall, swing).lines;
        expect(lines.length).toBeGreaterThanOrEqual(2);
        for (let i = 1; i < lines.length; i++) expect(near(lines[i - 1].end, lines[i].start)).toBe(true);
        const vertices = [lines[0].start, ...lines.map((l) => l.end)].map(local);
        expect(vertices[0].u).toBeCloseTo((stack * width) / 2, 9);
        expect(vertices[0].v).toBeCloseTo(0, 9);
        for (const p of vertices) {
          expect(p.v).toBeGreaterThanOrEqual(-1e-9);
          expect(stack * p.u).toBeGreaterThanOrEqual(-1e-9); // stacked on the half it folds to
        }
        // a zigzag: consecutive vertices alternate between the axis and the fold side
        for (let i = 1; i < vertices.length; i++) expect(Math.abs(vertices[i].v - vertices[i - 1].v)).toBeGreaterThan(1e-3);
        // equal panels that together are the leaf width
        const lengths = lines.map((l) => Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y));
        for (const len of lengths) expect(len).toBeCloseTo(width / lines.length, 9);
      });
    }
  }
});
