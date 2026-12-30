/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { HatchGenerator } from './hatch-generator.js';
import { dropInsideCutFaces } from './cut-face-occlusion.js';
import type { DrawingLine, DrawingPolygon, Point2D } from './types.js';

function face(x: number, width: number, height: number, id: number): DrawingPolygon {
  const outer = [{ x, y: 0 }, { x: x + width, y: 0 }, { x: x + width, y: height }, { x, y: height }];
  return { entityId: id, ifcType: 'IfcWall', modelIndex: 0, isCut: true, polygon: { outer, holes: [] } };
}

it('keeps each visible gap along a row of fins including the two outer ends (#15259)', () => {
  const faces = Array.from({ length: 128 }, (_, i) => face(i * 2, 1, 3, i + 1));
  const line: DrawingLine = {
    entityId: 400, ifcType: 'IfcBeam', modelIndex: 0, category: 'projection', visibility: 'visible',
    depth: 1, depthEnd: 2, line: { start: { x: -1, y: 1 }, end: { x: 256, y: 1 } },
  };
  const visible = dropInsideCutFaces([line], faces);
  expect(visible.length).toBe(129);
  visible.forEach(({ line, depth }, i) => {
    expect(line.start.x).toBeCloseTo(i * 2 - 1, 10);
    expect(line.end.x).toBeCloseTo(i * 2, 10);
    expect(depth).toBeCloseTo(1 + i * 2 / 257, 10);
  });
});

it('subtracts every penetration without reading every hole edge on every row (#15259)', () => {
  const slab = face(0, 16, 16, 1);
  let reads = 0;
  function point(x: number, y: number): Point2D {
    return { get x() { reads++; return x; }, y };
  }
  for (let i = 0; i < 64; i++) {
    const x = 2 * (i % 8) + 0.5, y = 2 * Math.floor(i / 8) + 0.5;
    slab.polygon.holes.push([point(x, y), point(x, y + 1), point(x + 1, y + 1), point(x + 1, y)]);
  }
  const result = new HatchGenerator().generateHatch(slab, 100, { type: 'diagonal', spacing: 2.5, angle: 0 });
  const flush = result.lines.filter(({ line }) => line.start.x === 0.5);
  expect(flush).toHaveLength(1);
  expect(flush[0].line.start.y).toBeCloseTo(0, 10);
  expect(flush[0].line.end.y).toBeCloseTo(16, 10);
  expect(result.lines.filter(({ line }) => line.start.x === 1.5)).toHaveLength(9);
  const row = result.lines.filter(({ line }) => line.start.x === 1);
  expect(row.length).toBe(9);
  row.forEach(({ line }, i) => {
    expect(line.start.y).toBeCloseTo(i === 0 ? 0 : 2 * i - 0.5, 10);
    expect(line.end.y).toBeCloseTo(i === 8 ? 16 : 2 * i + 0.5, 10);
  });
  // Four hatch columns cross each opening. Allow all eight split pieces
  // per column, twelve coordinate reads per rectangle, plus bounds.
  expect(reads).toBeLessThan(64 * (4 * 8 * 12 + 8));
});

it('only considers faces near the current line when probing a seam (#15259)', () => {
  const strip = (y: number, id: number) => Array.from({ length: 32 }, (_, i) => {
    const tile = face(i, 1, 1, id);
    for (const p of tile.polygon.outer) p.y += y;
    return tile;
  });
  const projection = (y: number, depth: number): DrawingLine => ({
    entityId: 1, ifcType: 'IfcWall', modelIndex: 0, category: 'projection', visibility: 'hidden',
    depth, line: { start: { x: 0, y }, end: { x: 32, y } },
  });
  const lower = strip(0, 1);
  const inside = projection(0.5, 0);
  expect(dropInsideCutFaces([projection(1, 1), projection(1, 0), inside], [...lower, ...strip(1, 2)]))
    .toEqual([inside]);

  // The upper row matched the first line. A seam probe from the second
  // reaches that row, but it lies just outside the second line's box.
  const outline = projection(1, 1);
  const tolerance = 0.001;
  expect(dropInsideCutFaces([projection(1.5, 1), outline], [...lower, ...strip(1 + 1.2 * tolerance, 2)], tolerance))
    .toEqual([outline]);
});

it.each([45, 135, 225, 315])('clips the diagonal through opposite hole corners at %i degrees (#15259)', angle => {
  const slab = face(0, 16, 16, 1);
  let reads = 0;
  const point = (x: number, y: number) => ({ get x() { reads++; return x; }, y });
  const rising = angle === 135 || angle === 315;
  for (const x of [3, 11]) {
    const y = rising ? x : 14 - x;
    slab.polygon.holes.push([point(x, y), point(x, y + 2), point(x + 2, y + 2), point(x + 2, y)]);
  }
  const { lines } = new HatchGenerator().generateHatch(slab, 100, {
    type: 'diagonal', spacing: 2.5 * Math.SQRT2, angle,
  });
  const onDiagonal = (x: number) => rising ? x : 16 - x;
  const pieces = lines.filter(({ line: { start } }) => Math.abs(start.y - onDiagonal(start.x)) < 1e-9);
  expect(pieces).toHaveLength(3);
  const xs = [0, 3, 5, 11, 13, 16];
  if (angle < 180) xs.reverse();
  pieces.flatMap(({ line }) => [line.start, line.end]).forEach((p, i) => {
    expect(p.x).toBeCloseTo(xs[i], 9);
    expect(p.y).toBeCloseTo(onDiagonal(xs[i]), 9);
  });
  // Each hole intersects at most nine of the 64 rows, with up to
  // two pieces per row by the time the second hole is considered.
  expect(reads).toBeLessThan(2 * (9 * 2 * 12 + 8));
});
