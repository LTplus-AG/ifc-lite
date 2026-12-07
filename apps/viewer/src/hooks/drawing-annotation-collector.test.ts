/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AnnotationFill2D, AnnotationText2D } from '@/lib/overlay-parse/symbolic-shapes';
import { createDrawingAnnotationCollector, EMPTY_DRAWING_ANNOTATIONS } from './drawing-annotation-collector';

const A = Math.PI / 6; // +30 degrees
const fill = (angle: number | null, secondary: number | null = null): AnnotationFill2D => ({
  // The first edge runs along the hatch lines.
  points: Float32Array.from([0, 0, 4 * Math.cos(A), 4 * Math.sin(A), 4 * Math.cos(A), 4 * Math.sin(A) + 2, 0, 2]),
  holesOffsets: new Uint32Array(0), color: [1, 0, 0, 1], styleKind: angle === null ? 'solid' : 'hatch', ownerId: 1,
  hatching: angle === null ? undefined : { spacing: 0.1, angle, angleSecondary: secondary, lineWidth: 0 },
});
const text = (content: string): AnnotationText2D => ({ x: 3, y: 1, dirX: 1, dirY: 0.5, height: 1, content, alignment: 'center', ownerId: 2 });
const cross = (a: [number, number], b: [number, number]) => a[0] * b[1] - a[1] * b[0];

describe('createDrawingAnnotationCollector', () => {
  it('an unflipped cut keeps the ring and the hatch as parsed', () => {
    const c = createDrawingAnnotationCollector(false);
    const f = fill(A);
    c.pushFill(f, false);
    assert.equal(c.result().fills[0], f);
  });

  it('a flipped cut turns the hatch lines with the mirrored ring', () => {
    const c = createDrawingAnnotationCollector(true);
    c.pushFill(fill(A, A + Math.PI / 2), false);
    const [out] = c.result().fills;
    const p = out.points;
    assert.ok(Math.abs(p[2] + 4 * Math.cos(A)) < 1e-5 && Math.abs(p[3] - 4 * Math.sin(A)) < 1e-5, 'ring mirrored in X');
    const edge: [number, number] = [p[2] - p[0], p[3] - p[1]];
    const line = (a: number): [number, number] => [Math.cos(a), Math.sin(a)];
    assert.ok(Math.abs(cross(edge, line(out.hatching!.angle))) < 1e-4, 'the hatch still runs along the ring edge it ran along');
    assert.ok(Math.abs(cross(edge, line(A))) > 1, 'and is not the unmirrored direction');
    // The cross-hatch mirrors the same way: perpendicular to the primary before and after.
    assert.ok(Math.abs(cross(line(out.hatching!.angle), line(out.hatching!.angleSecondary!))) > 0.999);
  });

  it('a flipped cut mirrors texts and lines in X and keeps a missing cross-hatch missing', () => {
    const c = createDrawingAnnotationCollector(true);
    c.pushText(text('T'), false);
    c.pushFill(fill(A), false);
    c.pushLine({ line: { start: { x: 1, y: 2 }, end: { x: 3, y: 4 } }, category: 'annotation' } as never);
    const r = c.result();
    assert.deepEqual([r.texts[0].x, r.texts[0].dirX, r.texts[0].dirY], [-3, -1, 0.5]);
    assert.equal(r.fills[0].hatching!.angleSecondary, null);
    assert.deepEqual([r.lines[0].line.start.x, r.lines[0].line.end.x], [-1, -3]);
  });

  it('keeps grid tags and grid fills out of the export set, in both orientations', () => {
    for (const flipped of [false, true]) {
      const c = createDrawingAnnotationCollector(flipped);
      const annotFill: AnnotationFill2D = { ...fill(A), ownerId: 10, points: Float32Array.from([1, 2, 3, 2, 3, 4, 1, 4]) };
      const gridFill: AnnotationFill2D = { ...fill(A), ownerId: 20, points: Float32Array.from([10, 20, 12, 20, 12, 22, 10, 22]) };
      c.pushText(text('DIM'), false);
      c.pushText(text('A'), true);
      c.pushFill(annotFill, false);
      c.pushFill(gridFill, true);
      const r = c.result();
      assert.deepEqual(r.texts.map((t) => t.content), ['DIM', 'A'], 'the canvas paints both');
      assert.deepEqual(r.exportTexts.map((t) => t.content), ['DIM']);
      assert.equal(r.fills.length, 2);
      assert.equal(r.exportFills.length, 1);
      assert.equal(r.exportFills[0].ownerId, 10);
      const sign = flipped ? -1 : 1;
      assert.deepEqual(Array.from(r.exportFills[0].points), [1 * sign, 2, 3 * sign, 2, 3 * sign, 4, 1 * sign, 4]);
    }
  });

  it('is the shared empty value when nothing was pushed', () => {
    assert.equal(createDrawingAnnotationCollector(true).result(), EMPTY_DRAWING_ANNOTATIONS);
  });
});
