/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parts of several colours through the real cutter (#16118): where the corners of every fill lie.
 * The meshes are open where two layers meet, as the slicer leaves them.
 */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { polygonSignedArea } from './math.js';
import { PolygonBuilder } from './polygon-builder.js';
import { SectionCutter } from './section-cutter.js';
import type { CutSegment, DrawingPolygon, Point2D } from './types.js';

type Color = [number, number, number, number];
type XZ = [number, number];
type XYZ = [number, number, number];

const RED: Color = [1, 0, 0, 1];
const GREEN: Color = [0, 1, 0, 1];
const BLUE: Color = [0, 0, 1, 1];
const GREY: Color = [0.5, 0.5, 0.5, 1];

/** One colour of the part: flat faces of three or more corners. */
function mesh(color: Color, faces: XYZ[][]): MeshData {
  const positions: number[] = [], indices: number[] = [];
  for (const face of faces) {
    const first = positions.length / 3;
    for (const corner of face) positions.push(...corner);
    for (let i = 1; i + 1 < face.length; i++) indices.push(first, first + i, first + i + 1);
  }
  return {
    expressId: 7, ifcType: 'IfcWall', modelIndex: 0, color,
    positions: new Float32Array(positions), normals: new Float32Array(positions.length), indices: new Uint32Array(indices),
  };
}

/** Upright faces, 2 m high, over the lines of a plan. */
const upright = (...lines: Array<[XZ, XZ]>): XYZ[][] =>
  lines.map(([a, b]) => [[a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], 2, b[1]], [a[0], 2, a[1]]]);

const path = (...points: XZ[]): Array<[XZ, XZ]> => points.slice(1).map((p, i) => [points[i], p]);
const box = (x0: number, x1: number, z0: number, z1: number): XZ[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

/** Cut lines of one colour as they are, for what the cutter would sort out as an open surface. */
const cut = (color: Color, ...lines: Array<[XZ, XZ]>): CutSegment[] => lines.map(([a, b]) => ({
  p0: { x: a[0], y: 0, z: a[1] }, p1: { x: b[0], y: 0, z: b[1] },
  p0_2d: { x: a[0], y: a[1] }, p1_2d: { x: b[0], y: b[1] }, entityId: 7, ifcType: 'IfcWall', modelIndex: 0, color,
}));

const cutAt = (position: number, ...meshes: MeshData[]): DrawingPolygon[] =>
  new SectionCutter({ axis: 'y', position, flipped: false }).cutMeshes(meshes).polygons;

/** A ring to a tenth of a millimetre, from its smallest corner on, always the same way round. */
function ring(points: Point2D[]): string {
  const turned = polygonSignedArea(points) < 0 ? [...points].reverse() : points;
  const corners = turned.map((p) => [p.x, p.y].map((v) => (Math.round(v * 1e4) / 1e4 + 0).toFixed(4)).join(' '));
  const first = corners.indexOf([...corners].sort()[0]);
  return [...corners.slice(first), ...corners.slice(0, first)].join(', ');
}

/** The corners of every fill of one colour. None of these parts has a hole in a layer. */
function corners(polygons: DrawingPolygon[], color: Color): string[] {
  const own = polygons.filter((p) => p.color?.every((v, i) => v === color[i]));
  for (const p of own) expect(p.polygon.holes).toHaveLength(0);
  return own.map((p) => ring(p.polygon.outer)).sort();
}

const rings = (...shapes: XZ[][]): string[] => shapes.map((s) => ring(s.map(([x, y]) => ({ x, y })))).sort();

/** The filled area of one colour. */
const area = (polygons: DrawingPolygon[], color: Color): number => polygons
  .filter((p) => p.color?.every((v, i) => v === color[i]))
  .reduce((sum, p) => sum + Math.abs(polygonSignedArea(p.polygon.outer)), 0);

/** Lines of a plan turned about the origin, then moved. */
const turned = (degrees: number, [dx, dz]: XZ) => (lines: Array<[XZ, XZ]>): Array<[XZ, XZ]> => {
  const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
  const at = ([x, z]: XZ): XZ => [x * c - z * s + dx, x * s + z * c + dz];
  return lines.map(([a, b]) => [at(a), at(b)]);
};

/** Whether the fills of one colour are these shapes: each has the corners of one of them, to a tenth of a millimetre. */
const near = (polygons: DrawingPolygon[], color: Color, shapes: XZ[][]): boolean => {
  const own = polygons.filter((p) => p.color?.every((v, i) => v === color[i])).map((p) => p.polygon.outer);
  return own.length === shapes.length && shapes.every((shape) => own.some((ring) => ring.length === shape.length
    && shape.every(([x, y]) => ring.some((p) => Math.abs(p.x - x) < 1e-4 && Math.abs(p.y - y) < 1e-4))));
};

describe('fills of a part of several colours', () => {
  it.each([0.5, 1, 2])('two members of a window frame with the same %d mm crack stay two members', (millimetres) => {
    const crack = millimetres / 1000;
    const member = (x: number): Array<[XZ, XZ]> =>
      path([x + 0.06, crack], [x + 0.06, 0.07], [x, 0.07], [x, 0], [x + 0.06, 0]);
    const polygons = cutAt(1,
      mesh(RED, upright(...member(0), ...member(1))),
      mesh(BLUE, upright(...path([0.06, 0.03], [1, 0.03], [1, 0.04], [0.06, 0.04], [0.06, 0.03]))));

    const open = (x: number): XZ[] => [[x + 0.06, crack], [x + 0.06, 0.07], [x, 0.07], [x, 0], [x + 0.06, 0]];
    const closed = (x: number): XZ[] => box(x, x + 0.06, 0, 0.07);
    const drawn = corners(polygons, RED);
    expect(drawn).toHaveLength(2);
    for (const [i, x] of [0, 1].entries()) expect([rings(open(x))[0], rings(closed(x))[0]]).toContain(drawn[i]);
    expect(corners(polygons, BLUE)).toEqual(rings(box(0.06, 1, 0.03, 0.04)));
  });

  it('a level cut through a slab with falls both ways, which meets neither its top nor its bottom', () => {
    // 6 x 4 m, layers of 13, 4 and 13 cm, 2 % along both sides: a layer is a slanted band between two lines x + z.
    const levels = [0, 0.13, 0.17, 0.3];
    const at = (level: number, [x, z]: XZ): XYZ => [x, levels[level] + 0.02 * x + 0.02 * z, z];
    const plan = box(0, 6, 0, 4);
    const layer = (i: number): XYZ[][] => plan.map((a, k) => {
      const b = plan[(k + 1) % 4];
      return [at(i, a), at(i, b), at(i + 1, b), at(i + 1, a)];
    });
    const polygons = cutAt(0.2905,
      mesh(RED, [...layer(0), plan.map((p) => at(0, p))]),
      mesh(GREEN, layer(1)),
      mesh(BLUE, [...layer(2), plan.map((p) => at(3, p))]));

    expect(corners(polygons, RED)).toEqual(rings([[6, 2.025], [6, 4], [4.025, 4]]));
    expect(corners(polygons, GREEN)).toEqual(rings([[6, 0.025], [6, 2.025], [4.025, 4], [2.025, 4]]));
    expect(corners(polygons, BLUE)).toEqual(rings([[0, 0], [6, 0], [6, 0.025], [2.025, 4], [0, 4]]));
  });

  it('a wall shorter than it is thick, with one slanted reveal', () => {
    const z = [0, 0.1, 0.26, 0.36];
    const reveal = (depth: number): XZ => [0.27 - 0.2 * depth, depth];
    const ends = (i: number): Array<[XZ, XZ]> => [
      [[0, z[i]], [0, z[i + 1]]], [[0.05, z[i]], [0.05, z[i + 1]]],
      [reveal(z[i]), reveal(z[i + 1])], [[0.3, z[i]], [0.3, z[i + 1]]],
    ];
    const face = (depth: number): Array<[XZ, XZ]> => [[[0, depth], [0.05, depth]], [reveal(depth), [0.3, depth]]];
    const polygons = cutAt(1,
      mesh(RED, upright(...ends(0), ...face(0))),
      mesh(GREEN, upright(...ends(1))),
      mesh(BLUE, upright(...ends(2), ...face(0.36))));

    for (const [i, color] of [RED, GREEN, BLUE].entries()) {
      expect(corners(polygons, color)).toEqual(rings(
        box(0, 0.05, z[i], z[i + 1]),
        [reveal(z[i]), [0.3, z[i]], [0.3, z[i + 1]], reveal(z[i + 1])],
      ));
    }
  });

  it('two blocks with a painted end face between two boards stay two blocks', () => {
    const polygons = cutAt(1,
      mesh(GREY, upright(...path([1, 0], [0, 0], [0, 0.5], [1, 0.5]), ...path([5, 0], [6, 0], [6, 0.5], [5, 0.5]))),
      mesh(RED, upright([[1, 0], [1, 0.5]], [[5, 0], [5, 0.5]])),
      mesh(BLUE, upright(...[[-0.1, 0], [0.5, 0.6]].flatMap(([a, b]) => path(...box(-1, 7, a, b), [-1, a])))));

    expect(corners(polygons, GREY)).toEqual(rings(box(0, 1, 0, 0.5), box(5, 6, 0, 0.5)));
    expect(corners(polygons, BLUE)).toEqual(rings(box(-1, 7, -0.1, 0), box(-1, 7, 0.5, 0.6)));
  });

  it('a strip missing from one layer leaves the other pieces of its colour where they are', () => {
    // RED twice, as the outer layer and inside; the outer one has no end strip at x = 4.
    const strips = (a: number, b: number): Array<[XZ, XZ]> => [0, 4, 6, 10].map((x) => [[x, a], [x, b]]);
    const polygons = new PolygonBuilder().buildPolygons([
      ...cut(RED, ...strips(0, 0.2).filter(([p]) => p[0] !== 4), [[0, 0], [4, 0]], [[6, 0], [10, 0]], ...strips(0.4, 0.6)),
      ...cut(GREEN, ...strips(0.2, 0.4)),
      ...cut(BLUE, ...strips(0.6, 0.8), [[0, 0.8], [4, 0.8]], [[6, 0.8], [10, 0.8]]),
    ]);

    const red = corners(polygons, RED);
    for (const whole of rings(box(6, 10, 0, 0.2), box(0, 4, 0.4, 0.6), box(6, 10, 0.4, 0.6))) expect(red).toContain(whole);
    expect(red).toHaveLength(4);
    expect(corners(polygons, GREEN)).toEqual(rings(box(0, 4, 0.2, 0.4), box(6, 10, 0.2, 0.4)));
  });

  it('a niche as deep as two layers: its back belongs to the third one, whichever layer the cut gives it to', () => {
    // duplex #4465. GREEN stops at the niche, and the back of the niche comes with its mesh.
    const strips = (a: number, b: number): Array<[XZ, XZ]> => [0, 1, 3, 4].map((x) => [[x, a], [x, b]]);
    const ends = (a: number, b: number): Array<[XZ, XZ]> => [[[0, a], [0, b]], [[4, a], [4, b]]];
    const polygons = cutAt(1,
      mesh(RED, upright(...strips(0, 0.02), [[0, 0], [1, 0]], [[3, 0], [4, 0]], ...ends(0.2, 0.25), [[0, 0.25], [4, 0.25]])),
      mesh(GREEN, upright(...strips(0.02, 0.06), [[1, 0.06], [3, 0.06]])),
      mesh(BLUE, upright(...ends(0.06, 0.1), ...ends(0.15, 0.2))),
      mesh(GREY, upright(...ends(0.1, 0.15))));

    expect(corners(polygons, RED)).toEqual(rings(box(0, 1, 0, 0.02), box(3, 4, 0, 0.02), box(0, 4, 0.2, 0.25)));
    expect(corners(polygons, GREEN)).toEqual(rings(box(0, 1, 0.02, 0.06), box(3, 4, 0.02, 0.06)));
    expect(corners(polygons, BLUE)).toEqual(rings(box(0, 4, 0.06, 0.1), box(0, 4, 0.15, 0.2)));
    expect(corners(polygons, GREY)).toEqual(rings(box(0, 4, 0.1, 0.15)));
  });

  it.each([1, 20, 77])('painted end faces of two blocks enclose nothing, the part turned by %d degrees', (degrees) => {
    // Each face has a corner in its middle, which rounding takes a little off the straight line.
    const halves = (...lines: Array<[XZ, XZ]>): Array<[XZ, XZ]> => lines.flatMap(([a, b]): Array<[XZ, XZ]> => {
      const middle: XZ = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      return [[a, middle], [middle, b]];
    });
    const turn = turned(degrees, [3.3, 1.7]);
    const polygons = cutAt(0.7,
      mesh(GREY, upright(...turn(halves(...path([1, 0], [0, 0], [0, 0.5], [1, 0.5]), ...path([6, 0], [5, 0], [5, 0.5], [6, 0.5]))))),
      mesh(RED, upright(...turn(halves([[1, 0], [1, 0.5]], [[6, 0], [6, 0.5]])))));

    expect(area(polygons, GREY)).toBeCloseTo(1, 4);
    expect(area(polygons, RED)).toBeCloseTo(0, 4);
  });

  it.each([0, 20, 77])('two painted blocks with a third body between them stay two blocks, turned by %d degrees', (degrees) => {
    const turn = turned(degrees, [0, 0]);
    const shut = (x0: number, x1: number, z0: number, z1: number): Array<[XZ, XZ]> => path(...box(x0, x1, z0, z1), [x0, z0]);
    const polygons = cutAt(0.7,
      mesh(GREY, upright(...turn([...path([1, 0], [0, 0], [0, 0.5], [1, 0.5]), ...path([5, 0], [6, 0], [6, 0.5], [5, 0.5])]))),
      mesh(RED, upright(...turn([[[1, 0], [1, 0.5]], [[5, 0], [5, 0.5]]]))),
      mesh(GREEN, upright(...turn(shut(1, 5, 0, 0.5)))),
      mesh(BLUE, upright(...turn([...shut(-1, 7, -0.1, 0), ...shut(-1, 7, 0.5, 0.6)]))));

    const placed = (ring: XZ[]): XZ[] => turn(path(...ring, ring[0])).map(([a]) => a);
    expect(near(polygons, GREY, [placed(box(0, 1, 0, 0.5)), placed(box(5, 6, 0, 0.5))])).toBe(true);
    expect(near(polygons, GREEN, [placed(box(1, 5, 0, 0.5))])).toBe(true);
  });

  it('a stripe of paint opposite a gap in the paint is not joined through the bodies between them', () => {
    // Three bodies in a stack. The top of BLUE is painted RED from 1 to 3, the bottom of GREY is painted BLUE there.
    const polygons = cutAt(1,
      mesh(GREY, upright([[1, 0], [0, 0]], ...path([0, 0], [0, 0.09], [4, 0.09], [4, 0], [3, 0]))),
      mesh(GREEN, upright(...path(...box(0, 4, 0.09, 0.17), [0, 0.09]))),
      mesh(BLUE, upright(...path([1, 0.18], [0, 0.18], [0, 0.17], [4, 0.17], [4, 0.18], [3, 0.18]), [[1, 0], [3, 0]])),
      mesh(RED, upright([[1, 0.18], [3, 0.18]])));

    expect(corners(polygons, GREY)).toEqual(rings(box(0, 4, 0, 0.09)));
    expect(corners(polygons, GREEN)).toEqual(rings(box(0, 4, 0.09, 0.17)));
    expect(area(polygons, BLUE)).toBeCloseTo(0.04, 4);
  });

  it.each(['up', 'down'])('a block without its lower edge is not joined through the body below it, the cut lines running %s', (way) => {
    // From below: BLUE, GREEN on it, a gap, and a second BLUE block whose lower edge at 0.54 is missing.
    const lines = (color: Color, ...points: XZ[]): CutSegment[] => cut(color, ...path(...(way === 'up' ? points : points.reverse())));
    const polygons = new PolygonBuilder().buildPolygons([
      ...lines(BLUE, [0, 0], [0, 0.22]), ...lines(BLUE, [0, 0], [1, 0], [1, 0.22]),
      ...lines(BLUE, [0, 0.54], [0, 0.83]), ...lines(BLUE, [1, 0.54], [1, 0.83], [0, 0.83]),
      ...lines(GREEN, [0, 0.22], [0, 0.52]), ...lines(GREEN, [1, 0.22], [1, 0.52], [0, 0.52]),
    ]);

    expect(corners(polygons, BLUE)).toEqual(rings(box(0, 1, 0, 0.22), box(0, 1, 0.54, 0.83)));
    expect(corners(polygons, GREEN)).toEqual(rings(box(0, 1, 0.22, 0.52)));
  });

  it('a part with thousands of open pieces is not searched once for each of them', () => {
    const count = 3000, crack = 0.001;
    const members = Array.from({ length: count }, (_, i) => i * 0.1).flatMap((x) =>
      path([x + 0.04, crack], [x + 0.04, 0.05], [x, 0.05], [x, 0], [x + 0.04, 0]));
    const [probe, ...board] = cut(BLUE, ...path(...box(-1, count, -0.1, -0.05), [-1, -0.1]));
    let passes = 0;
    const start = probe.p0_2d;
    const counted: CutSegment = { ...probe, get p0_2d() { passes++; return start; } };
    const polygons = new PolygonBuilder().buildPolygons([...cut(RED, ...members), counted, ...board]);

    expect(corners(polygons, RED)).toHaveLength(count);
    expect(passes).toBeLessThan(100);
  });
});
