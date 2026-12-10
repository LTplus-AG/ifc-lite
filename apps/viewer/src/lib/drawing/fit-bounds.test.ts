/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `drawingFitBounds` (#8802): Fit starts from the cut and grows through
 * nearby content; far-off small objects stay drawn but outside the frame.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import { drawingFitBounds } from './fit-bounds';

const rect = (x0: number, y0: number, x1: number, y1: number) =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const cut = (entityId: number, x0: number, y0: number, x1: number, y1: number) =>
  ({ polygon: { outer: rect(x0, y0, x1, y1), holes: [] }, entityId, ifcType: 'IfcWall', modelIndex: 0, isCut: true });
const line = (entityId: number, x0: number, y0: number, x1: number, y1: number) =>
  ({ line: { start: { x: x0, y: y0 }, end: { x: x1, y: y1 } }, category: 'projection', visibility: 'visible', entityId, ifcType: 'IfcElement', modelIndex: 0 });

function drawingOf(parts: Partial<Drawing2D>, bounds: Drawing2D['bounds']): Drawing2D {
  return { cutPolygons: [], lines: [], projectionPolygons: [], ...parts, bounds } as unknown as Drawing2D;
}
const gridAxis = (entityId: number, x0: number, y0: number, x1: number, y1: number, radius = 0.4) => {
  const length = Math.hypot(x1 - x0, y1 - y0);
  const dx = (x1 - x0) / length;
  const dy = (y1 - y0) / length;
  return {
    entityId, tag: String(entityId), tagHeight: 0.3,
    line: { start: { x: x0, y: y0 }, end: { x: x1, y: y1 } },
    bubbles: [
      { center: { x: x0 - dx * radius, y: y0 - dy * radius }, radius },
      { center: { x: x1 + dx * radius, y: y1 + dy * radius }, radius },
    ],
  };
};
const box = (minX: number, minY: number, maxX: number, maxY: number) => ({ min: { x: minX, y: minY }, max: { x: maxX, y: maxY } });
/** Bubble extents are `center ± radius`, so compare to the micrometre. */
const rounded = ({ min, max }: Drawing2D['bounds']) => {
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  return box(r(min.x), r(min.y), r(max.x), r(max.y));
};

describe('drawingFitBounds', () => {
  it('frames all content when nothing is cut (a projection-only plan above the model top)', () => {
    const d = drawingOf({ lines: [line(1, 0, 0, 10, 0), line(2, 500, 500, 501, 501)] as Drawing2D['lines'] }, box(0, 0, 501, 501));
    assert.deepEqual(drawingFitBounds(d), d.bounds);
  });

  it('grows through touching content in several steps, and stops at a detached object', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 0.4, 0.4)] as Drawing2D['cutPolygons'], // a cut column
      lines: [
        line(2, -20, -20, 20, 20),   // a slab under the column: overlaps it
        line(3, 20, 0, 28, 0),       // a terrace touching the slab's edge
        line(4, 60, 60, 61, 61),     // a marker ~51 m off a 48 m frame: beyond a quarter of it
      ] as Drawing2D['lines'],
    }, box(-20, -20, 61, 61));
    assert.deepEqual(drawingFitBounds(d), box(-20, -20, 28, 20));
  });

  it('judges an entity by all of its lines: one near the cut brings the whole element in', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 10)] as Drawing2D['cutPolygons'],
      lines: [line(2, 11, 0, 11, 1), line(2, 100, 0, 100, 1)] as Drawing2D['lines'],
    }, box(0, 0, 100, 10));
    assert.deepEqual(drawingFitBounds(d), box(0, 0, 100, 10));
  });

  it('always frames the visible references, as Fit documents', () => {
    const d = drawingOf({ cutPolygons: [cut(1, 0, 0, 6, 6)] as Drawing2D['cutPolygons'] }, box(-100, -100, 6, 6));
    assert.deepEqual(drawingFitBounds(d, box(-100, -100, -90, -90)), box(-100, -100, 6, 6));
  });

  it('includes direct-mode level markers in Fit while still excluding distant model geometry', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 5)] as Drawing2D['cutPolygons'],
      lines: [line(2, 100, 100, 101, 101)] as Drawing2D['lines'],
      levelMarkers: [{
        name: 'Level 1',
        elevation: 0,
        y: 0,
        label: 'Level 1 ±0.00',
        // As `drawingWithLevelMarkers` anchors it: to the Fit frame (x 0..10), not the detached object at x=101.
        line: { start: { x: -0.45, y: 0 }, end: { x: 10, y: 0 } },
        symbol: [
          { start: { x: -0.45, y: 0.26 }, end: { x: -0.15, y: 0.26 } },
          { start: { x: -0.15, y: 0.26 }, end: { x: -0.3, y: 0 } },
          { start: { x: -0.3, y: 0 }, end: { x: -0.45, y: 0.26 } },
        ],
        text: { at: { x: -0.6, y: 0 }, heightM: 0.25, value: 'Level 1 ±0.00' },
      }],
    }, box(-2.6, -0.125, 101, 101));
    const fitted = drawingFitBounds(d);
    // Label anchor is at x = -0.6 m and 'Level 1 ±0.00' at 0.25 m height is ~1.51 m wide in Arial (~ -2.11 m).
    assert.ok(fitted.min.x <= -2.11, `expected Fit bounds min.x (${fitted.min.x}) to include full label left edge`);
    assert.ok(fitted.min.y <= -0.125, `expected Fit bounds min.y (${fitted.min.y}) to include label bottom`);
    assert.equal(fitted.max.x, 10, 'distant detached object at x=100 must remain excluded from Fit');
    assert.equal(fitted.max.y, 5);
  });

  it('frames the grid bubbles past the cut, so Fit does not clip them (#13210)', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 8)] as Drawing2D['cutPolygons'],
      // Axis A runs 1 m past the building on both ends; its bubbles reach y = -1.8 and y = 9.8.
      gridSymbols: [gridAxis(10, 0, -1, 0, 9), gridAxis(11, -1, 4, 11, 4)],
    }, box(-1.8, -1.8, 11.8, 9.8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(-1.8, -1.8, 11.8, 9.8));
  });

  it('leaves a far site axis out of Fit like any detached object (#13210)', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 8)] as Drawing2D['cutPolygons'],
      gridSymbols: [gridAxis(10, 0, -1, 0, 9), gridAxis(12, -80, -1, -80, 9)],
    }, box(-80.4, -1.8, 10, 9.8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(-0.4, -1.8, 10, 9.8));
  });

  it('brings in an axis that only reaches the frame through a nearby one (#13210)', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 8)] as Drawing2D['cutPolygons'],
      // x = 12 is within a quarter of the 10 m cut; x = 14.5 is only within a quarter of the frame grown by it.
      gridSymbols: [gridAxis(10, 12, 0, 12, 8), gridAxis(11, 14.5, 0, 14.5, 8)],
    }, box(0, -0.8, 14.9, 8.8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(0, -0.8, 14.9, 8.8));
  });
});
