/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import { applyShiftConstraint, findSnapPoint } from './annotation2DSnap';

function makeDrawing(): Drawing2D {
  return {
    config: { plane: { axis: 'z', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale: 100 },
    cutPolygons: [{
      entityId: 1,
      ifcType: 'IfcWall',
      modelIndex: 0,
      isCut: true,
      polygon: {
        outer: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }],
        holes: [[{ x: 2, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 4 }]],
      },
    }],
    projectionPolygons: [],
    lines: [{
      entityId: 2,
      ifcType: 'IfcWall',
      category: 'cut',
      visibility: 'visible',
      modelIndex: 0,
      depth: 0,
      line: { start: { x: 20, y: 10 }, end: { x: 30, y: 10 } },
    }],
    bounds: { min: { x: 0, y: 0 }, max: { x: 30, y: 10 } },
    stats: { cutLineCount: 1, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 1, totalTriangles: 0, processingTimeMs: 0 },
  };
}

describe('annotation2DSnap', () => {
  it('snaps shift-constrained movement along the dominant axis', () => {
    assert.deepEqual(applyShiftConstraint({ x: 1, y: 2 }, { x: 8, y: 4 }), { x: 8, y: 2 });
    assert.deepEqual(applyShiftConstraint({ x: 1, y: 2 }, { x: 2, y: 9 }), { x: 1, y: 9 });
  });

  it('returns null when drawing is missing or pxPerMetre is non-positive/non-finite', () => {
    const drawing = makeDrawing();
    assert.equal(findSnapPoint(null, { x: 0, y: 0 }, 10), null);
    assert.equal(findSnapPoint(drawing, { x: 0, y: 0 }, 0), null);
    assert.equal(findSnapPoint(drawing, { x: 0, y: 0 }, -5), null);
    assert.equal(findSnapPoint(drawing, { x: 0, y: 0 }, Number.NaN), null);
  });

  it('prioritizes vertices, falls back to nearest edge within threshold, and returns null outside', () => {
    const drawing = makeDrawing();
    // pxPerMetre = 10 -> threshold = 1.0, vertex radius = 0.7
    assert.deepEqual(findSnapPoint(drawing, { x: 2.2, y: 2.1 }, 10), { x: 2, y: 2 });
    const edgeSnap = findSnapPoint(drawing, { x: 25, y: 10.8 }, 10);
    assert.ok(edgeSnap);
    assert.ok(Math.abs(edgeSnap.x - 25) < 1e-9 && Math.abs(edgeSnap.y - 10) < 1e-9);
    assert.equal(findSnapPoint(drawing, { x: 50, y: 50 }, 10), null);
  });
});
