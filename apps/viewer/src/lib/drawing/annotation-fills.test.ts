/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SECTION_CONFIG, exportToSVG, type Drawing2D } from '@ifc-lite/drawing-2d';
import type { AnnotationFill2D, AnnotationText2D } from '@/lib/overlay-parse/symbolic-shapes';
import { annotationFillStyle, annotationFillsToDrawing, withAnnotationFills } from './annotation-fills';
import { withAnnotationTexts } from './annotation-texts';

const ring = (x: number, y: number, s: number) => [x, y, x + s, y, x + s, y + s, x, y + s];
const fill = (over: Partial<AnnotationFill2D> = {}): AnnotationFill2D => ({
  points: new Float32Array(ring(0, 0, 4)), holesOffsets: new Uint32Array(), color: [0.2, 0.4, 0.8, 1], styleKind: 'solid', ownerId: 48, ...over,
});

describe('annotationFillStyle', () => {
  it('a coloured fill is a solid in that colour', () => {
    assert.deepEqual(annotationFillStyle(fill()), { kind: 'solid', color: '#3366cc' });
  });

  it('an unstyled fill is the outline only, whatever default colour it carries', () => {
    assert.deepEqual(annotationFillStyle(fill({ styleKind: 'none', color: [0, 0, 0, 1] })), { kind: 'none' });
    assert.deepEqual(annotationFillStyle(fill({ styleKind: 'none' })), { kind: 'none' });
  });

  it('a deliberate solid black is a black solid, the very case the old guess lost', () => {
    assert.deepEqual(annotationFillStyle(fill({ styleKind: 'solid', color: [0, 0, 0, 1] })), { kind: 'solid', color: '#000000' });
  });

  it('a fully transparent solid draws nothing; a translucent one keeps its opacity', () => {
    assert.deepEqual(annotationFillStyle(fill({ color: [0.2, 0.4, 0.8, 0] })), { kind: 'none' });
    assert.deepEqual(annotationFillStyle(fill({ color: [0, 0, 0, 0.5] })), { kind: 'solid', color: '#000000', opacity: 0.5 });
  });

  it('a hatch carries its angle (radians on the wire, degrees in the style) and spacing; black lines are fine', () => {
    assert.deepEqual(
      annotationFillStyle(fill({ styleKind: 'hatch', color: [0, 0, 0, 1], hatching: { spacing: 0.5, angle: Math.PI / 4, angleSecondary: null, lineWidth: 0 } })),
      { kind: 'hatch', color: '#000000', angle: 45, spacing: 0.5, lineWidth: undefined },
    );
  });

  it('a hatch without a usable spacing is the outline only, not an invented solid', () => {
    assert.equal(annotationFillStyle(fill({ styleKind: 'hatch', hatching: { spacing: 0, angle: 0, angleSecondary: null, lineWidth: 0 } })).kind, 'none');
  });
});

describe('annotationFillsToDrawing', () => {
  it('splits the flat ring buffer into the outer boundary and its holes', () => {
    const points = new Float32Array([...ring(0, 0, 10), ...ring(2, 2, 2), ...ring(6, 6, 2)]);
    const [f] = annotationFillsToDrawing([fill({ points, holesOffsets: new Uint32Array([4, 8]) })]);
    assert.equal(f.polygon.outer.length, 4);
    assert.deepEqual(f.polygon.holes.map((h) => h[0]), [{ x: 2, y: 2 }, { x: 6, y: 6 }]);
    assert.equal(f.entityId, 48);
  });

  it('drops a region whose outer ring is degenerate or not finite, and keeps the others', () => {
    const out = annotationFillsToDrawing([
      fill({ points: new Float32Array([0, 0, 1, 1]) }),
      fill({ points: new Float32Array([0, 0, NaN, 0, 1, 1]) }),
      fill({ ownerId: 7 }),
    ]);
    assert.deepEqual(out.map((f) => f.entityId), [7]);
  });
});

describe('withAnnotationFills', () => {
  const drawing = { lines: [] } as unknown as Drawing2D;
  it('grows the bounds the export viewport is sized from to cover a region beyond the cut', () => {
    const cut = { lines: [{}], cutPolygons: [], projectionPolygons: [], bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } } } as unknown as Drawing2D;
    const out = withAnnotationFills(cut, [fill({ points: new Float32Array([14, 2, 20, 2, 20, 6, 14, 6]) })]);
    assert.deepEqual(out?.bounds, { min: { x: 0, y: 0 }, max: { x: 20, y: 10 } });
    // Inside the cut: the same bounds.
    const inside = withAnnotationFills(cut, [fill({ points: new Float32Array([1, 1, 2, 1, 2, 2, 1, 2]) })]);
    assert.deepEqual(inside?.bounds, cut.bounds);
  });
  it('returns the same drawing when there is nothing to add', () => {
    assert.equal(withAnnotationFills(drawing, []), drawing);
    assert.equal(withAnnotationFills(null, [fill()]), null);
  });
  it('expands the pre-marker fit even inside the marker-padded bounds (#12771)', () => {
    const geometryBounds = { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } };
    const bounds = { ...geometryBounds, max: { x: 30, y: 10 } };
    const markedCut: Drawing2D = {
      ...drawing, geometryBounds, bounds,
      lines: [{
        line: { start: geometryBounds.min, end: geometryBounds.max },
        category: 'cut', visibility: 'visible', entityId: 1, ifcType: 'IfcWall', modelIndex: 0, depth: 0,
      }],
    };
    const out = withAnnotationFills(markedCut, [fill({ points: new Float32Array(ring(14, 2, 4)) })]);
    assert.deepEqual(out?.geometryBounds, { ...geometryBounds, max: { x: 18, y: 10 } });
    assert.deepEqual(out?.bounds, bounds);
  });
  it('carries the fills on a copy', () => {
    const out = withAnnotationFills(drawing, [fill()]);
    assert.equal(out?.annotationFills?.length, 1);
    assert.equal(drawing.annotationFills, undefined);
  });
  it('preserves bounds already contributed by texts on a geometry-free drawing in either order and keeps both inside the SVG viewport', () => {
    const empty: Drawing2D = {
      config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 100 },
      lines: [], cutPolygons: [], projectionPolygons: [],
      bounds: { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } },
      stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
    };
    const label: AnnotationText2D = { x: 100, y: 50, dirX: 1, dirY: 0, height: 1, content: 'ROOM', alignment: 'center', ownerId: 9 };
    const patch = fill({ points: new Float32Array(ring(0, 0, 1)) });

    const textsThenFills = withAnnotationFills(withAnnotationTexts(empty, [label]), [patch])!;
    assert.ok(textsThenFills.bounds.min.x <= 0 && textsThenFills.bounds.min.y <= 0, `expected fill origin in bounds: ${JSON.stringify(textsThenFills.bounds)}`);
    assert.ok(textsThenFills.bounds.max.x >= 100 && textsThenFills.bounds.max.y >= 50, `expected label extent preserved: ${JSON.stringify(textsThenFills.bounds)}`);

    // Exported SVG viewBox must contain both the fill path and the x=100 label.
    const svg = exportToSVG(textsThenFills);
    const vb = svg.match(/viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/);
    assert.ok(vb, 'expected SVG viewBox');
    const [vx, vy, vw, vh] = vb.slice(1).map(Number);
    const textPos = svg.match(/<text[^>]*\bx="([-\d.]+)"[^>]*\by="([-\d.]+)"/);
    assert.ok(textPos, 'expected exported ROOM text');
    const [tx, ty] = textPos.slice(1).map(Number);
    assert.ok(tx >= vx && tx <= vx + vw && ty >= vy && ty <= vy + vh, `label (${tx},${ty}) outside viewBox ${vb[0]}`);
    const fillPt = svg.match(/<g id="annotation-fill">[\s\S]*?<path d="M ([-\d.]+) ([-\d.]+)/);
    assert.ok(fillPt, 'expected exported annotation fill');
    const [fx, fy] = fillPt.slice(1).map(Number);
    assert.ok(fx >= vx && fx <= vx + vw && fy >= vy && fy <= vy + vh, `fill (${fx},${fy}) outside viewBox ${vb[0]}`);

    const fillsThenTexts = withAnnotationTexts(withAnnotationFills(empty, [patch]), [label])!;
    assert.ok(fillsThenTexts.bounds.min.x <= 0 && fillsThenTexts.bounds.min.y <= 0, `expected fill origin preserved: ${JSON.stringify(fillsThenTexts.bounds)}`);
    assert.ok(fillsThenTexts.bounds.max.x >= 100 && fillsThenTexts.bounds.max.y >= 50, `expected label extent in bounds: ${JSON.stringify(fillsThenTexts.bounds)}`);

    // Symbol-only plans (e.g. a door symbol with no cut/projection geometry) keep their symbol bounds.
    const symbolOnly: Drawing2D = {
      ...empty,
      planSymbols: [{
        entityId: 7, ifcType: 'IfcDoor', kind: 'door', modelIndex: 0,
        lines: [{ start: { x: 40, y: 40 }, end: { x: 41, y: 40 } }],
        symbol: { type: 'door-swing', position: { x: 40, y: 40 }, rotation: 0, scale: 1, parameters: {} },
      }],
      bounds: { min: { x: 40, y: 40 }, max: { x: 41, y: 41 } },
    };
    const withSymbol = withAnnotationFills(symbolOnly, [patch])!;
    assert.deepEqual(withSymbol.bounds, { min: { x: 0, y: 0 }, max: { x: 41, y: 41 } });
  });
});
