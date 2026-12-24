/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `drawingFitBounds` (#8802): Fit starts from the cut and grows through
 * nearby content; far-off small objects stay drawn but outside the frame.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { planGridSymbols, sectionGridSymbols, type Drawing2D, type GridAxisWorld } from '@ifc-lite/drawing-2d';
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
/** A grid axis from render (x0, 0, z0) to (x1, 0, z1); a plan draws it at (x, z). */
const gridAxis = (entityId: number, x0: number, z0: number, x1: number, z1: number): GridAxisWorld =>
  ({ entityId, tag: String(entityId), start: { x: x0, y: 0, z: z0 }, end: { x: x1, y: 0, z: z1 } });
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
      gridSymbols: planGridSymbols([gridAxis(10, 0, -1, 0, 9), gridAxis(11, -1, 4, 11, 4)], false),
    }, box(-1.8, -1.8, 11.8, 9.8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(-1.8, -1.8, 11.8, 9.8));
  });

  it('leaves a far site axis out of Fit like any detached object (#13210)', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 8)] as Drawing2D['cutPolygons'],
      gridSymbols: planGridSymbols([gridAxis(10, 0, -1, 0, 9), gridAxis(12, -80, -1, -80, 9)], false),
    }, box(-80.4, -1.8, 10, 9.8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(-0.4, -1.8, 10, 9.8));
  });

  it('frames bubbles within reach of the building, without chaining from one axis to the next (#13210)', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 8)] as Drawing2D['cutPolygons'],
      // x = 12 is within a quarter of the 10 m cut; x = 14.5 would only be within a quarter of the frame grown by it.
      gridSymbols: planGridSymbols([gridAxis(10, 12, 0, 12, 8), gridAxis(11, 14.5, 0, 14.5, 8)], false),
    }, box(0, -0.8, 14.9, 8.8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(0, -0.8, 12.4, 8.8));
  });

  it('does not let the grid widen the reach that keeps a detached marker out (#8802, #13210)', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 6, 6)] as Drawing2D['cutPolygons'], // reach 1.5 m
      // Axes 1 m past the walls: their bubbles alone would take the frame to 9.6 m and reach to 2.4 m.
      gridSymbols: planGridSymbols([gridAxis(10, 0, -1, 0, 7), gridAxis(11, -1, 0, 7, 0)], false),
      lines: [line(2, 8.4, 3, 8.5, 3.1)] as Drawing2D['lines'], // the origin marker, 2.4 m off the 6 m plan
    }, box(-1.8, -1.8, 8.5, 7.8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(-1.8, -1.8, 7.8, 7.8));
  });

  it('does not stretch Fit along a long site axis that crosses the building (#13210)', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 8)] as Drawing2D['cutPolygons'],
      gridSymbols: planGridSymbols([gridAxis(10, -100, 4, 110, 4)], false),
    }, box(-100.8, 0, 110.8, 8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(0, 0, 10, 8));
  });

  it('frames the bend of a curved axis between near bubbles, as far as it is in reach itself (#14579)', () => {
    const minX = (x0: number, bend: number) => {
      const axis = { ...gridAxis(10, x0, 0, x0, 8), via: [{ x: bend, y: 0, z: 4 }] };
      const d = drawingOf({
        cutPolygons: [cut(1, 0, 0, 10, 8)] as Drawing2D['cutPolygons'], // reach 2.5 m
        gridSymbols: planGridSymbols([axis], false),
      }, box(-100, -1, 10, 9));
      return drawingFitBounds(d).min.x;
    };
    assert.equal(minX(0, -2), -2, 'the bend is in the frame');
    assert.ok(minX(0, -5) > -0.5, 'a bend out of reach leaves the bubbles alone');
    assert.equal(minX(-90, -2), 0, 'a site axis that only passes by adds nothing');
  });

  it('frames a section bubble without its line, which spans the whole scene elevation (#13210)', () => {
    const d = drawingOf({
      cutPolygons: [cut(1, 0, 0, 10, 8)] as Drawing2D['cutPolygons'],
      // Terrain 40 m below the building sets the bottom of every grid line.
      gridSymbols: sectionGridSymbols([gridAxis(10, 5, -10, 5, 10)], { axis: 'z', position: 0, flipped: false }, { min: -40, max: 8 }),
    }, box(0, -40, 10, 8.8));
    assert.deepEqual(rounded(drawingFitBounds(d)), box(0, 0, 10, 8.8));
  });
});
