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
