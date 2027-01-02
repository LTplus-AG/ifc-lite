/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parts of several colours through the real cutter (#16118): where the corners of every fill lie.
 * The meshes are open where two layers meet, as the slicer leaves them. Lines of a plan run with
 * the body on their left, so that the faces over them are wound as a closed body's are.
 */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { polygonSignedArea } from './math.js';
import { PolygonBuilder } from './polygon-builder.js';
import { SectionCutter } from './section-cutter.js';
import { pointInPolygon } from './polygon-loop-assembly.js';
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
const cut = (color: Color | undefined, ...lines: Array<[XZ, XZ]>): CutSegment[] => lines.map(([a, b]) => ({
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
      [[0, z[i + 1]], [0, z[i]]], [[0.05, z[i]], [0.05, z[i + 1]]],
      [reveal(z[i + 1]), reveal(z[i])], [[0.3, z[i]], [0.3, z[i + 1]]],
    ];
    const front: Array<[XZ, XZ]> = [[[0, 0], [0.05, 0]], [reveal(0), [0.3, 0]]];
    const back: Array<[XZ, XZ]> = [[[0.05, 0.36], [0, 0.36]], [[0.3, 0.36], reveal(0.36)]];
    const polygons = cutAt(1,
      mesh(RED, upright(...ends(0), ...front)),
      mesh(GREEN, upright(...ends(1))),
      mesh(BLUE, upright(...ends(2), ...back)));

    for (const [i, color] of [RED, GREEN, BLUE].entries()) {
      expect(corners(polygons, color)).toEqual(rings(
        box(0, 0.05, z[i], z[i + 1]),
        [reveal(z[i]), [0.3, z[i]], [0.3, z[i + 1]], reveal(z[i + 1])],
      ));
    }
  });

  it('two blocks with a painted end face between two boards stay two blocks', () => {
    const polygons = cutAt(1,
      mesh(GREY, upright(...path([1, 0.5], [0, 0.5], [0, 0], [1, 0]), ...path([5, 0], [6, 0], [6, 0.5], [5, 0.5]))),
      mesh(RED, upright([[1, 0], [1, 0.5]], [[5, 0.5], [5, 0]])),
      mesh(BLUE, upright(...[[-0.1, 0], [0.5, 0.6]].flatMap(([a, b]) => path(...box(-1, 7, a, b), [-1, a])))));

    expect(corners(polygons, GREY)).toEqual(rings(box(0, 1, 0, 0.5), box(5, 6, 0, 0.5)));
    expect(corners(polygons, BLUE)).toEqual(rings(box(-1, 7, -0.1, 0), box(-1, 7, 0.5, 0.6)));
  });

  it('a strip missing from one layer leaves the other pieces of its colour where they are', () => {
    // RED twice, as the outer layer and inside; the outer one has no end strip at x = 4.
    const strips = (a: number, b: number): Array<[XZ, XZ]> => [0, 4, 6, 10].map((x, i) => (i % 2 ? [[x, a], [x, b]] : [[x, b], [x, a]]));
    const polygons = new PolygonBuilder().buildPolygons([
      ...cut(RED, ...strips(0, 0.2).filter(([p]) => p[0] !== 4), [[0, 0], [4, 0]], [[6, 0], [10, 0]], ...strips(0.4, 0.6)),
      ...cut(GREEN, ...strips(0.2, 0.4)),
      ...cut(BLUE, ...strips(0.6, 0.8), [[4, 0.8], [0, 0.8]], [[10, 0.8], [6, 0.8]]),
    ]);

    const red = corners(polygons, RED);
    for (const whole of rings(box(6, 10, 0, 0.2), box(0, 4, 0.4, 0.6), box(6, 10, 0.4, 0.6))) expect(red).toContain(whole);
    expect(red).toHaveLength(4);
    expect(corners(polygons, GREEN)).toEqual(rings(box(0, 4, 0.2, 0.4), box(6, 10, 0.2, 0.4)));
  });

  it('a niche as deep as two layers: its back belongs to the third one, whichever layer the cut gives it to', () => {
    // duplex #4465. GREEN stops at the niche, and the back of the niche comes with its mesh.
    const strips = (a: number, b: number): Array<[XZ, XZ]> => [0, 1, 3, 4].map((x, i) => (i % 2 ? [[x, a], [x, b]] : [[x, b], [x, a]]));
    const ends = (a: number, b: number): Array<[XZ, XZ]> => [[[0, b], [0, a]], [[4, a], [4, b]]];
    const polygons = cutAt(1,
      mesh(RED, upright(...strips(0, 0.02), [[0, 0], [1, 0]], [[3, 0], [4, 0]], ...ends(0.2, 0.25), [[4, 0.25], [0, 0.25]])),
      mesh(GREEN, upright(...strips(0.02, 0.06), [[1, 0.06], [3, 0.06]])),
      mesh(BLUE, upright(...ends(0.06, 0.1), ...ends(0.15, 0.2))),
      mesh(GREY, upright(...ends(0.1, 0.15))));

    expect(corners(polygons, RED)).toEqual(rings(box(0, 1, 0, 0.02), box(3, 4, 0, 0.02), box(0, 4, 0.2, 0.25)));
    // Two pieces, drawn as one outline that follows the back of the niche from one to the other.
    expect(corners(polygons, GREEN)).toEqual(rings([[0, 0.02], [1, 0.02], [1, 0.06], [3, 0.06], [3, 0.02], [4, 0.02], [4, 0.06], [0, 0.06]]));
    expect(area(polygons, GREEN)).toBeCloseTo(0.08, 6);
    expect(corners(polygons, BLUE)).toEqual(rings(box(0, 4, 0.06, 0.1), box(0, 4, 0.15, 0.2)));
    expect(corners(polygons, GREY)).toEqual(rings(box(0, 4, 0.1, 0.15)));
  });

  it('a door that ends exactly on an interface, which draws no line across its mouth', () => {
    // dental_clinic #424. RED stops at the door, GREEN has a recess there down to its other side.
    const strips = (a: number, b: number): Array<[XZ, XZ]> => [0, 1, 3, 4].map((x, i) => (i % 2 ? [[x, a], [x, b]] : [[x, b], [x, a]]));
    const polygons = cutAt(1,
      mesh(RED, upright(...strips(0, 0.02), [[0, 0], [1, 0]], [[3, 0], [4, 0]])),
      mesh(GREEN, upright([[0, 0.1], [0, 0.02]], [[4, 0.02], [4, 0.1]], ...path([1, 0.02], [1, 0.08], [3, 0.08], [3, 0.02]))),
      mesh(BLUE, upright(...path([4, 0.1], [4, 0.12], [0, 0.12], [0, 0.1]))));

    expect(corners(polygons, RED)).toEqual(rings(box(0, 1, 0, 0.02), box(3, 4, 0, 0.02)));
    expect(corners(polygons, GREEN)).toEqual(rings([[0, 0.02], [1, 0.02], [1, 0.08], [3, 0.08], [3, 0.02], [4, 0.02], [4, 0.1], [0, 0.1]]));
    expect(corners(polygons, BLUE)).toEqual(rings(box(0, 4, 0.1, 0.12)));
  });

  it.each([0.2, 0.6, 1.4])('a deeper panel between two rails leaves them two rails, %d mm between it and them', (millimetres) => {
    const gap = millimetres / 1000;
    const rails: Array<[XZ, XZ]> = [...path([0.1, 0.08], [0, 0.08], [0, 0], [0.1, 0]), ...path([1.1, 0], [1.2, 0], [1.2, 0.08], [1.1, 0.08])];
    const panel = box(0.1 + gap, 1.1 - gap, -0.02, 0.1);
    const polygons = cutAt(1,
      mesh(GREEN, upright(...path(...panel, panel[0]))),
      mesh(GREY, upright(...rails)),
      mesh(RED, upright([[0.1, 0], [0.1, 0.08]])),
      mesh(BLUE, upright([[1.1, 0.08], [1.1, 0]])));

    expect(corners(polygons, GREY)).toEqual(rings(box(0, 0.1, 0, 0.08), box(1.1, 1.2, 0, 0.08)));
    expect(corners(polygons, GREEN)).toEqual(rings(panel));
    expect(area(polygons, RED) + area(polygons, BLUE)).toBeCloseTo(0, 6);
  });

  it.each([4.9, 5.1, 8])('a core of %d mm between two skins of one material, upright members at both ends', (millimetres) => {
    const inner = 0.05 + millimetres / 1000, outer = inner + 0.05;
    const member = (x: number): XZ[] => box(x, x + 0.04, -0.45, 0.55);
    const polygons = cutAt(1,
      mesh(BLUE, upright(...[-0.04, 1].flatMap((x) => path(...member(x), member(x)[0])))),
      mesh(GREEN, upright([[0, inner], [0, 0.05]], [[1, 0.05], [1, inner]])),
      mesh(RED, upright(...path([0, 0.05], [0, 0], [1, 0], [1, 0.05]), ...path([1, inner], [1, outer], [0, outer], [0, inner]))));

    expect(corners(polygons, RED)).toEqual(rings(box(0, 1, 0, 0.05), box(0, 1, inner, outer)));
    expect(corners(polygons, GREEN)).toEqual(rings(box(0, 1, 0.05, inner)));
    expect(corners(polygons, BLUE)).toEqual(rings(member(-0.04), member(1)));
  });

  it.each([false, true])('keeps the corner behind a split 0.09 mm before it, with and without a door (%s) to repair', (door) => {
    // A 20 m wall: taking the split for the corner loses 9 cm² of the thin layer.
    const pieces: Array<[number, number]> = door ? [[0, 8], [9, 20]] : [[0, 20]];
    const layer = (from: number, to: number, faces: 'front' | 'back' | 'none'): Array<[XZ, XZ]> => pieces.flatMap(([a, b]): Array<[XZ, XZ]> => [
      ...path([a, to], ...(faces === 'front' ? [[a, to - 9e-5] as XZ] : []), [a, from]),
      ...path([b, from], ...(faces === 'front' ? [[b, to - 9e-5] as XZ] : []), [b, to]),
      ...(faces === 'front' ? path([a, from], [b, from]) : faces === 'back' ? path([b, to], [a, to]) : []),
    ]);
    const polygons = cutAt(1,
      mesh(RED, upright(...layer(0, 0.02, 'front'), ...layer(0.1, 0.12, 'none'))),
      mesh(GREEN, upright(...layer(0.02, 0.1, 'none'))),
      mesh(BLUE, upright(...layer(0.12, 0.14, 'back'))));

    const shapes = (from: number, to: number): XZ[][] => pieces.map(([a, b]) => box(a, b, from, to));
    expect(near(polygons, RED, [...shapes(0, 0.02), ...shapes(0.1, 0.12)])).toBe(true);
    expect(near(polygons, GREEN, shapes(0.02, 0.1))).toBe(true);
    expect(near(polygons, BLUE, shapes(0.12, 0.14))).toBe(true);
    expect(area(polygons, RED)).toBeCloseTo(door ? 0.76 : 0.8, 5);
  });

  it('a tilted cut, in which the two ends of the wall and its top are longer than the line between two layers', () => {
    // A level cut shows two of a wall's three pairs of faces, a tilted one all three. The plane is
    // nearly the wall's own, so it leaves the wall at both ends and meets its front only near the top.
    const length = 0.25, height = 2, slope = { x: 0.35, y: 0.05 }, front = 0.48 * slope.x;
    const size = Math.hypot(slope.x, slope.y, 1), flat = Math.hypot(slope.x, 1);
    const normal = { x: slope.x / size, y: slope.y / size, z: 1 / size };
    const tangent = { x: 1 / flat, y: 0, z: -slope.x / flat };
    const bitangent = {
      x: normal.y * tangent.z - normal.z * tangent.y, y: normal.z * tangent.x - normal.x * tangent.z, z: normal.x * tangent.y - normal.y * tangent.x,
    };
    /** Where the plane is over a point of the wall's front, and that point in the drawing. */
    const depth = (x: number, y: number): number => front - slope.x * x - slope.y * y;
    const drawn = ([x, y]: XZ): XZ => {
      const z = depth(x, y);
      return [x * tangent.x + z * tangent.z, x * bitangent.x + y * bitangent.y + z * bitangent.z];
    };
    /** The point at height `y` where the plane is `z` deep, and the one at `x`. */
    const atHeight = (y: number, z: number): XZ => [(front - z - slope.y * y) / slope.x, y];
    const atEnd = (x: number, z: number): XZ => [x, (front - z - slope.x * x) / slope.y];

    const walls = [[RED, 0, 0.05], [GREEN, 0.05, 0.1], [RED, 0.1, 0.2]] as const;
    const faces = ([, from, to]: (typeof walls)[number]): XYZ[][] => [
      [[0, 0, to], [0, 0, from], [0, height, from], [0, height, to]], [[length, 0, from], [length, 0, to], [length, height, to], [length, height, from]],
      [[0, 0, to], [length, 0, to], [length, 0, from], [0, 0, from]], [[0, height, from], [length, height, from], [length, height, to], [0, height, to]],
      ...(from === 0 ? [[[0, 0, 0], [length, 0, 0], [length, height, 0], [0, height, 0]] as XYZ[]] : []),
      ...(to === 0.2 ? [[[length, 0, to], [0, 0, to], [0, height, to], [length, height, to]] as XYZ[]] : []),
    ];
    const { polygons } = new SectionCutter({
      axis: 'z', position: 0, flipped: false, customPlane: { normal, tangent, bitangent, origin: { x: 0, y: 0, z: 0 }, distance: front / size },
    }).cutMeshes([mesh(RED, [...faces(walls[0]), ...faces(walls[2])]), mesh(GREEN, faces(walls[1]))]);

    // Corner by corner, on the lines where the plane is 0, 50 and 100 mm deep.
    const thin: XZ[] = [atEnd(length, 0.05), atEnd(length, 0), atHeight(height, 0), atHeight(height, 0.05)];
    const middle: XZ[] = [atHeight(0, 0.1), [length, 0], atEnd(length, 0.05), atHeight(height, 0.05), [0, height], atEnd(0, 0.1)];
    const behind: XZ[] = [[0, 0], atHeight(0, 0.1), atEnd(0, 0.1)];
    expect(near(polygons, GREEN, [middle.map(drawn)])).toBe(true);
    expect(near(polygons, RED, [thin.map(drawn), behind.map(drawn)])).toBe(true);
  });

  it.each([1, 20, 77])('painted end faces of two blocks enclose nothing, the part turned by %d degrees', (degrees) => {
    // Each face has a corner in its middle, which rounding takes a little off the straight line.
    const halves = (...lines: Array<[XZ, XZ]>): Array<[XZ, XZ]> => lines.flatMap(([a, b]): Array<[XZ, XZ]> => {
      const middle: XZ = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      return [[a, middle], [middle, b]];
    });
    const turn = turned(degrees, [3.3, 1.7]);
    const polygons = cutAt(0.7,
      mesh(GREY, upright(...turn(halves(...path([1, 0.5], [0, 0.5], [0, 0], [1, 0]), ...path([6, 0.5], [5, 0.5], [5, 0], [6, 0]))))),
      mesh(RED, upright(...turn(halves([[1, 0], [1, 0.5]], [[6, 0], [6, 0.5]])))));

    expect(area(polygons, GREY)).toBeCloseTo(1, 4);
    expect(area(polygons, RED)).toBeCloseTo(0, 4);
  });

  it.each([0, 20, 77])('two painted blocks with a third body between them stay two blocks, turned by %d degrees', (degrees) => {
    const turn = turned(degrees, [0, 0]);
    const shut = (x0: number, x1: number, z0: number, z1: number): Array<[XZ, XZ]> => path(...box(x0, x1, z0, z1), [x0, z0]);
    const polygons = cutAt(0.7,
      mesh(GREY, upright(...turn([...path([1, 0.5], [0, 0.5], [0, 0], [1, 0]), ...path([5, 0], [6, 0], [6, 0.5], [5, 0.5])]))),
      mesh(RED, upright(...turn([[[1, 0], [1, 0.5]], [[5, 0.5], [5, 0]]]))),
      mesh(GREEN, upright(...turn(shut(1, 5, 0, 0.5)))),
      mesh(BLUE, upright(...turn([...shut(-1, 7, -0.1, 0), ...shut(-1, 7, 0.5, 0.6)]))));

    const placed = (ring: XZ[]): XZ[] => turn(path(...ring, ring[0])).map(([a]) => a);
    expect(near(polygons, GREY, [placed(box(0, 1, 0, 0.5)), placed(box(5, 6, 0, 0.5))])).toBe(true);
    expect(near(polygons, GREEN, [placed(box(1, 5, 0, 0.5))])).toBe(true);
  });

  it('a stripe of paint opposite a gap in the paint is not joined through the bodies between them', () => {
    // Three bodies in a stack. The top of BLUE is painted RED from 1 to 3, the bottom of GREY is painted BLUE there.
    const polygons = cutAt(1,
      mesh(GREY, upright([[0, 0], [1, 0]], ...path([3, 0], [4, 0], [4, 0.09], [0, 0.09], [0, 0]))),
      mesh(GREEN, upright(...path(...box(0, 4, 0.09, 0.17), [0, 0.09]))),
      mesh(BLUE, upright(...path([1, 0.18], [0, 0.18], [0, 0.17], [4, 0.17], [4, 0.18], [3, 0.18]), [[1, 0], [3, 0]])),
      mesh(RED, upright([[3, 0.18], [1, 0.18]])));

    expect(corners(polygons, GREY)).toEqual(rings(box(0, 4, 0, 0.09)));
    expect(corners(polygons, GREEN)).toEqual(rings(box(0, 4, 0.09, 0.17)));
    expect(area(polygons, BLUE)).toBeCloseTo(0.04, 4);
  });

  it.each(['up', 'down'])('a block without its lower edge is not joined through the body below it, the cut lines running %s', (way) => {
    // From below: BLUE, GREEN on it, a gap, and a second BLUE block whose lower edge at 0.54 is missing.
    const lines = (color: Color, ...points: XZ[]): CutSegment[] =>
      cut(color, ...path(...(way === 'up' ? points : points.reverse())));
    const polygons = new PolygonBuilder().buildPolygons([
      ...lines(BLUE, [0, 0], [0, 0.22]), ...lines(BLUE, [0, 0], [1, 0], [1, 0.22]),
      ...lines(BLUE, [0, 0.54], [0, 0.83]), ...lines(BLUE, [1, 0.54], [1, 0.83], [0, 0.83]),
      ...lines(GREEN, [0, 0.22], [0, 0.52]), ...lines(GREEN, [1, 0.22], [1, 0.52], [0, 0.52]),
    ]);

    expect(corners(polygons, BLUE)).toEqual(rings(box(0, 1, 0, 0.22), box(0, 1, 0.54, 0.83)));
    expect(corners(polygons, GREEN)).toEqual(rings(box(0, 1, 0.22, 0.52)));
  });

  it.each<[string, XYZ]>([['at the origin', [0, 0, 0]], ['2,900 km from it', [2_600_000, 0, 1_200_000]]])('two panels with painted ends, 30 mm apart, stay two panels %s', (_, origin) => {
    const panels = [box(0, 0.5, 0, 0.02), box(0.53, 1.03, 0, 0.02)];
    const polygons = cutAt(1, ...[
      mesh(GREY, upright(...path([0.5, 0.02], [0, 0.02], [0, 0], [0.5, 0]), ...path([0.53, 0], [1.03, 0], [1.03, 0.02], [0.53, 0.02]))),
      mesh(RED, upright([[0.5, 0], [0.5, 0.02]])),
      mesh(BLUE, upright([[0.53, 0.02], [0.53, 0]])),
    ].map((m) => ({ ...m, origin })));

    expect(near(polygons, GREY, panels.map((panel) => panel.map(([x, z]): XZ => [x + origin[0], z + origin[2]])))).toBe(true);
    expect(polygons).toHaveLength(2);
  });

  it.each([false, true])('a painted end wound the wrong way round does not fill the gap between two rails (flipped: %s)', (flipped) => {
    const meshes = [
      mesh(GREY, upright([[0, 0], [0.1, 0]], ...path([0.1, 0.08], [0, 0.08], [0, 0]), ...path([1.1, 0], [1.2, 0], [1.2, 0.08], [1.1, 0.08]))),
      mesh(RED, upright([[0.1, 0], [0.1, 0.08]])),
      mesh(BLUE, upright([[1.1, 0], [1.1, 0.08]])), // the body is on its right
    ];
    const { polygons } = new SectionCutter({ axis: 'y', position: 1, flipped }).cutMeshes(meshes);
    const shown = ([x, z]: XZ): XZ => [flipped ? -x : x, z];
    expect(near(polygons, GREY, [box(0, 0.1, 0, 0.08).map(shown), box(1.1, 1.2, 0, 0.08).map(shown)])).toBe(true);
    expect(polygons).toHaveLength(2);
  });

  it('a mirrored rail beside one that is not: both are filled, not the gap', () => {
    // Painted on the sides that face away from each other. Mirroring leaves the corners and turns every face round.
    const polygons = cutAt(1,
      mesh(GREY, upright(...path([0, 0], [0.2, 0], [0.2, 0.08], [0, 0.08]), ...path([0.4, 0], [0.3, 0], [0.3, 0.08], [0.4, 0.08]))),
      mesh(RED, upright([[0, 0.08], [0, 0]])),
      mesh(BLUE, upright([[0.4, 0.08], [0.4, 0]])));
    expect(near(polygons, GREY, [box(0, 0.2, 0, 0.08), box(0.3, 0.4, 0, 0.08)])).toBe(true);
    expect(polygons).toHaveLength(2);
  });

  // The layers of two panels that touch in no place, 5 mm apart: RED, GREEN, air, GREEN, RED.
  const twoPanels = [
    ...cut(RED, ...path([0.5, 0.06], [0, 0.06], [0, 0], [0.5, 0]), ...path([1.505, 0], [2.005, 0], [2.005, 0.06], [1.505, 0.06])),
    ...cut(GREEN, ...path([0.5, 0], [1, 0], [1, 0.06], [0.5, 0.06]), ...path([1.505, 0.06], [1.005, 0.06], [1.005, 0], [1.505, 0])),
  ];
  const expectTwoPanels = (polygons: DrawingPolygon[]): void => {
    expect(near(polygons, RED, [box(0, 0.5, 0, 0.06), box(1.505, 2.005, 0, 0.06)])).toBe(true);
    expect(near(polygons, GREEN, [box(0.5, 1, 0, 0.06), box(1.005, 1.505, 0, 0.06)])).toBe(true);
  };

  it.each([0, 0.00009])('a corner of a rail %s m off does not exchange the colours of two panels beside it', (off) => {
    const rail = cut(BLUE, ...path([4, 0.1], [4, 0]), ...path([4, -off], [10, 0]), ...path([10, 0], [10, 0.1]), ...path([10, 0.1], [4, 0.1]));
    const polygons = new PolygonBuilder().buildPolygons([...twoPanels, ...rail]);
    expectTwoPanels(polygons);
    expect(near(polygons, BLUE, [box(4, 10, 0, 0.1)])).toBe(true);
  });

  it.each([false, true])('a bore whose faces run the wrong way round does not exchange the colours of two panels beside it (turned: %s)', (turned) => {
    const bore = box(2.24, 2.26, 0.04, 0.055);
    if (!turned) bore.reverse();
    const block = box(2.2, 2.3, 0, 0.1);
    const polygons = new PolygonBuilder().buildPolygons([...twoPanels, ...cut(BLUE, ...path(...block, block[0]), ...path(...bore, bore[0]))]);
    expectTwoPanels(polygons);
    expect(polygons.filter((p) => p.color === BLUE).map((p) => p.polygon.holes.length)).toEqual([1]);
  });

  it('two blocks whose far ends are painted half way up: the gap between them stays empty', () => {
    // RED could run from one painted end to the other, with GREEN crossing its own outline below it.
    // One end is split, a micrometre off its line, as rounding leaves it.
    const polygons = new PolygonBuilder().buildPolygons([
      ...cut(GREEN, ...path([0, 0.11], [0, 0], [0.09, 0], [0.09, 0.25], [0, 0.25]), ...path([3.6, 0.25], [0.65, 0.25], [0.65, 0], [3.6, 0], [3.6, 0.11])),
      ...cut(RED, [[0, 0.25], [0, 0.11]], [[3.6, 0.11], [3.600001, 0.13]], [[3.600001, 0.13], [3.6, 0.25]]),
    ]);
    expect(near(polygons, GREEN, [box(0, 0.09, 0, 0.25), box(0.65, 3.6, 0, 0.25)])).toBe(true);
    expect(area(polygons, RED)).toBeLessThan(1e-6);
  });

  it('end faces without a colour are not joined across the gap between two rails', () => {
    const ends = cut(GREY, [[0.1, 0], [0.1, 0.08]], [[1.1, 0.08], [1.1, 0]]).map(({ color: _, ...s }) => ({ ...s, materialId: 99 }));
    const rails = cut(RED, ...path([0.1, 0.08], [0, 0.08], [0, 0], [0.1, 0]), ...path([1.1, 0], [1.2, 0], [1.2, 0.08], [1.1, 0.08]));
    const polygons = new PolygonBuilder().buildPolygons([...rails, ...ends]);

    expect(corners(polygons, RED)).toEqual(rings(box(0, 0.1, 0, 0.08), box(1.1, 1.2, 0, 0.08)));
    expect(polygons).toHaveLength(2);
  });

  // Two blocks whose bevels begin at the height up to which their far ends are painted: a line from one painted end to the other
  // runs exactly through the corners of both.
  const bevelled = (start: number): CutSegment[] => cut(GREEN,
    ...path([0, 0.1], [0, 0], [1, 0], [1, start], [0.9, 0.2], [0, 0.2]), ...path([3, 0.2], [2.1, 0.2], [2, start], [2, 0], [3, 0], [3, 0.1]));
  const expectBlocks = (polygons: DrawingPolygon[], start: number): void =>
    expect(near(polygons, GREEN, [[[0, 0], [1, 0], [1, start], [0.9, 0.2], [0, 0.2]], [[3, 0.2], [2.1, 0.2], [2, start], [2, 0], [3, 0]]])
      || near(polygons, GREEN, [[[0, 0.1], [0, 0], [1, 0], [1, start], [0.9, 0.2], [0, 0.2]], [[3, 0.2], [2.1, 0.2], [2, start], [2, 0], [3, 0], [3, 0.1]]])).toBe(true);

  it.each<[number, string]>([[0.1, 'with'], [0.10015, 'with'], [0.1003, 'with'], [0.1, 'without']])('two bevelled blocks with caps at their far ends, the bevels from %s m: the gap stays empty, %s a body over one cap', (start, insert) => {
    const caps = cut(RED, ...path([0, 0.2], [-0.02, 0.2], [-0.02, 0.1], [0, 0.1]), ...path([3, 0.1], [3.02, 0.1], [3.02, 0.2], [3, 0.2]));
    const body = box(-0.01, 0.01, 0.14, 0.16);
    const polygons = new PolygonBuilder().buildPolygons([...bevelled(start), ...caps, ...(insert === 'with' ? cut(BLUE, ...path(...body, body[0])) : [])]);
    expectBlocks(polygons, start);
    expect(near(polygons, RED, [box(-0.02, 0, 0.1, 0.2), box(3, 3.02, 0.1, 0.2)])).toBe(true);
  });

  it.each([false, true])('two bevelled blocks with painted far ends, without a colour: the gap stays empty (a body in it: %s)', (insert) => {
    const ends = cut(GREY, [[0, 0.2], [0, 0.1]], [[3, 0.1], [3, 0.2]]).map(({ color: _, ...s }) => ({ ...s, materialId: 99 })), body = box(1.45, 1.55, 0.12, 0.18);
    const polygons = new PolygonBuilder().buildPolygons([...bevelled(0.1), ...ends, ...(insert ? cut(BLUE, ...path(...body, body[0])) : [])]);
    expectBlocks(polygons, 0.1);
    expect(polygons).toHaveLength(insert ? 3 : 2);
  });

  // Two touching panels, one with a raised tab. Where their ends are capped or painted, a strip from end to end would fit every line of
  // the cut: the faces beside the tab would be backs of niches.
  const tabbed = (slit: number): CutSegment[] => cut(GREEN,
    ...path([0, 0.1], [0, 0], [1.5, 0], [1.5, 0.2], [1, 0.2], [1, 0.3], [0.5, 0.3], [0.5, 0.2], [0, 0.2]), ...path([3, 0.2], [1.5 + slit, 0.2], [1.5 + slit, 0], [3, 0], [3, 0.1]));

  const caps = (color: Color): CutSegment[] => cut(color, ...path([0, 0.2], [-0.02, 0.2], [-0.02, 0.1], [0, 0.1]), ...path([3, 0.1], [3.02, 0.1], [3.02, 0.2], [3, 0.2]));

  it.each([0, 0.002])('two touching panels with capped ends stay whole, a body over one cap %s m from the joint', (off) => {
    const body = box(off, off + 0.01, 0.12, 0.18);
    const polygons = new PolygonBuilder().buildPolygons([...tabbed(0), ...caps(RED), ...cut(BLUE, ...path(...body, body[0]))]);
    expect(area(polygons, GREEN)).toBeCloseTo(0.65, 6);
    expect(near(polygons, RED, [box(-0.02, 0, 0.1, 0.2), box(3, 3.02, 0.1, 0.2)])).toBe(true);
  });

  it.each([0, 0.15, 0.25, 0.35, 0.5])('two panels with painted ends stay whole, %s mm between them', (slit) => {
    const ends = cut(GREY, [[0, 0.2], [0, 0.1]], [[3, 0.1], [3, 0.2]]).map(({ color: _, ...s }) => ({ ...s, materialId: 99 }));
    const polygons = new PolygonBuilder().buildPolygons([...tabbed(slit / 1000), ...ends]);
    expect(area(polygons, GREEN)).toBeCloseTo(0.65 - 0.2 * slit / 1000, 6);
    expect(polygons).toHaveLength(2);
  });

  const moved = (segments: CutSegment[], dx: number, dy: number): CutSegment[] =>
    segments.map((s) => ({ ...s, p0_2d: { x: s.p0_2d.x + dx, y: s.p0_2d.y + dy }, p1_2d: { x: s.p1_2d.x + dx, y: s.p1_2d.y + dy } }));

  it.each([-3, -3.05])('the same panels twice, the second ones %s m along and 20 mm higher with other caps: all stay whole', (along) => {
    const polygons = new PolygonBuilder().buildPolygons([...tabbed(0), ...caps(RED), ...moved([...tabbed(0), ...caps(BLUE)], along, 0.02)]);
    expect(area(polygons, GREEN)).toBeCloseTo(1.3, 6);
    for (const color of [RED, BLUE]) expect(area(polygons, color)).toBeCloseTo(0.004, 6);
  });

  it.each<[string, Color | undefined, number | undefined, number | undefined, boolean]>([
    ['of the same layer, its ends closed to points', GREEN, undefined, undefined, true],
    ['of another material, the ends of the core closed to points', GREEN, undefined, 100, true],
    ['of the same layer', undefined, 99, 99, false],
  ])('a second solid in the core of a beam, %s: what was filled does not become a hole', (_, color, core, own, pointed) => {
    const as = (materialId: number | undefined, segments: CutSegment[]): CutSegment[] => materialId === undefined ? segments : segments.map((s) => ({ ...s, materialId }));
    const ends: Array<[XZ, XZ]> = pointed ? [...path([1.2, 0.45], [1.19, 0.4], [1.2, 0.35]), ...path([2.2, 0.35], [2.21, 0.4], [2.2, 0.45])]
      : [[[1.2, 0.35], [1.2, 0.45]], [[2.2, 0.35], [2.2, 0.45]]];
    const solid = box(1.21, 2.19, 0.355, 0.445);
    const polygons = new PolygonBuilder().buildPolygons([
      ...cut(GREY, ...path([1.2, 0.35], [1.2, 0.25], [2.2, 0.25], [2.2, 0.35])), ...as(core, cut(color, ...ends)),
      ...as(own, cut(color, ...path(...solid, solid[0]))), ...cut(BLUE, ...path([1.2, 0.45], [1.2, 0.55], [2.2, 0.55], [2.2, 0.45]))]);
    const at = { x: 1.7, y: 0.4 };
    expect(polygons.some(({ materialId, polygon: { outer, holes } }) => materialId === own && pointInPolygon(at, outer) && !holes.some((hole) => pointInPolygon(at, hole)))).toBe(true);
  });

  it.each([0.25, 0.35])('panels that are right stay, though a beam %s m up in the same part is not; on its own the beam is closed anew', (z) => {
    const beam = [...cut(GREY, ...path([1.2, z + 0.1], [1.2, z], [2.2, z], [2.2, z + 0.1])),
      ...cut(undefined, [[1.2, z + 0.1], [1.2, z + 0.2]], [[2.2, z + 0.1], [2.2, z + 0.2]]).map((s) => ({ ...s, materialId: 99 })),
      ...cut(BLUE, ...path([1.2, z + 0.2], [1.2, z + 0.3], [2.2, z + 0.3], [2.2, z + 0.2]))];
    const core = (polygons: DrawingPolygon[]): number => polygons.filter((p) => p.materialId === 99).length;
    const polygons = new PolygonBuilder().buildPolygons([...tabbed(0), ...caps(RED), ...beam]);
    expect(area(polygons, GREEN)).toBeCloseTo(0.65, 6);
    expect(area(polygons, RED)).toBeCloseTo(0.004, 6);
    expect(core(polygons)).toBe(0);
    expect(core(new PolygonBuilder().buildPolygons(beam))).toBe(1);
  });

  it.each([0.19975, 0.1996])('a body close below the back of a niche, up to %s m, does not make the place beside it filled', (top) => {
    const inserts = [0.24, 1.99].flatMap((x) => { const body = box(x, x + 0.02, 0.15, top); return cut(BLUE, ...path(...body, body[0])); });
    const polygons = new PolygonBuilder().buildPolygons([...caps(RED), ...inserts,
      ...cut(GREEN, ...path([0, 0.1], [0, 0], [3, 0], [3, 0.1]), ...path([3, 0.2], [1, 0.2], [1, 0.3], [0.5, 0.3], [0.5, 0.2], [0, 0.2]))]);
    expect(area(polygons, RED)).toBeCloseTo(0.004, 6);
  });

  it.each(['red', 'without a colour'])('one panel with a tab, which no layer closes rightly alone: what stays empty is not filled with its end faces, %s', (ends) => {
    const faces = ends === 'red' ? caps(RED)
      : cut(GREY, [[0, 0.2], [0, 0.1]], [[3, 0.1], [3, 0.2]]).map(({ color: _, ...s }) => ({ ...s, materialId: 99 })), body = box(0, 0.01, 0.12, 0.18);
    const polygons = new PolygonBuilder().buildPolygons([...faces, ...cut(BLUE, ...path(...body, body[0])),
      ...cut(GREEN, ...path([0, 0.1], [0, 0], [3, 0], [3, 0.1]), ...path([3, 0.2], [1, 0.2], [1, 0.3], [0.5, 0.3], [0.5, 0.2], [0, 0.2]))]);
    expect(area(polygons, RED)).toBeCloseTo(ends === 'red' ? 0.004 : 0, 6);
    expect(polygons.some((p) => p.materialId === 99)).toBe(false);
  });

  it.each<[number, string]>([[200, 'closes along the wall'], [1000, 'stays as each layer closes alone']])('a door wall with %i small squares in the same cut %s', (count, what) => {
    // Finish, insulation, core, insulation, finish. Each alone, GREEN is joined through the core.
    const jambs = (color: Color, z0: number, z1: number): CutSegment[] => cut(color, ...[0, 4, 6, 10].map((x): [XZ, XZ] => [[x, z0], [x, z1]]));
    const face = (z: number): CutSegment[] => cut(RED, [[0, z], [4, z]], [[6, z], [10, z]]);
    const squares = Array.from({ length: count }, (_, i) => box(i * 0.1, i * 0.1 + 0.05, 2, 2.05)).flatMap((shape) => path(...shape, shape[0]));
    const polygons = new PolygonBuilder().buildPolygons([
      ...face(0), ...jambs(RED, 0, 0.1), ...jambs(GREEN, 0.1, 0.3), ...jambs(BLUE, 0.3, 0.5), ...jambs(GREEN, 0.5, 0.7), ...jambs(RED, 0.7, 0.8), ...face(0.8),
      ...cut(GREY, ...squares),
    ]);
    const green = [[0.1, 0.3], [0.5, 0.7]].flatMap(([z0, z1]) => [box(0, 4, z0, z1), box(6, 10, z0, z1)]);
    expect(near(polygons, GREEN, green)).toBe(what === 'closes along the wall');
    expect(polygons.filter((p) => p.color === GREY)).toHaveLength(count);
  });

  it('hundreds of touching boards: a cut line is not read once for each of them', () => {
    const count = 512, height = 1 / 32;
    const ring = (shape: XZ[]): Array<[XZ, XZ]> => path(...shape, shape[0]);
    const boards = cut(GREY, ...Array.from({ length: count }, (_, i) => ring(box(0, 1, i * height, (i + 1) * height))).flat());
    const other = cut(RED, ...ring(box(0, 1, -2, -1)));
    let reads = 0;
    const last = other[other.length - 1], end = last.p0_2d;
    const segments = [...boards, ...other].map((s) => ({ ...s, localMaxCoord: 20 }));
    Object.defineProperty(segments[segments.length - 1], 'p0_2d', { get: () => { reads++; return end; } });
    const polygons = new PolygonBuilder().buildPolygons(segments);

    expect(near(polygons, GREY, Array.from({ length: count }, (_, i) => box(0, 1, i * height, (i + 1) * height)))).toBe(true);
    expect(near(polygons, RED, [box(0, 1, -2, -1)])).toBe(true);
    expect(reads).toBeLessThan(60);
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
