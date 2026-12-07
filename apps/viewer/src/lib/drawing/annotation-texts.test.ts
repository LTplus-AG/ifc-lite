/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { AnnotationText2D } from '@/lib/overlay-parse/symbolic-shapes';
import { annotationTextsToDrawing, boxAlignment, withAnnotationTexts } from './annotation-texts';

const text = (over: Partial<AnnotationText2D> = {}): AnnotationText2D => ({
  x: 5, y: 5, dirX: 1, dirY: 0, height: 0.175, content: 'HELLO PLAN', alignment: 'bottom-left', ownerId: 48, ...over,
});

describe('annotationTextsToDrawing', () => {
  it('keeps the content, the height and the anchor, and takes the alignment from BoxAlignment', () => {
    const [t] = annotationTextsToDrawing([text()]);
    assert.deepEqual(t, {
      at: { x: 5, y: 5 }, value: 'HELLO PLAN', height: 0.175, direction: { x: 1, y: 0 },
      hAlign: 'left', vAlign: 'bottom', entityId: 48,
    });
  });

  it('normalises the baseline direction and keeps its sign', () => {
    const [t] = annotationTextsToDrawing([text({ dirX: 0, dirY: -3 })]);
    assert.deepEqual(t.direction, { x: 0, y: -1 });
    assert.deepEqual(annotationTextsToDrawing([text({ dirX: 0, dirY: 0 })])[0].direction, { x: 1, y: 0 });
  });

  it('stacks the lines of a multi-line literal down the page, across the baseline', () => {
    // Drawing Y runs down the sheet: a baseline along +X has page-down +Y.
    const lines = annotationTextsToDrawing([text({ content: 'a' }), text({ content: 'b', lineYOffset: -0.21 })]);
    assert.deepEqual([lines[0].at.x, lines[0].at.y], [5, 5]);
    assert.ok(Math.abs(lines[1].at.x - 5) < 1e-12 && Math.abs(lines[1].at.y - 5.21) < 1e-12);
    // A baseline along +Y (text reading down the sheet) stacks towards -X.
    const [, turned] = annotationTextsToDrawing([text(), text({ dirX: 0, dirY: 1, lineYOffset: -0.21 })]);
    assert.ok(Math.abs(turned.at.x - (5 - 0.21)) < 1e-12 && Math.abs(turned.at.y - 5) < 1e-12);
  });

  it('drops text it cannot draw', () => {
    assert.equal(annotationTextsToDrawing([text({ content: '' }), text({ height: 0 }), text({ x: NaN })]).length, 0);
  });

  it('preserves authored text colour and omits it when absent or transparent', () => {
    const [red] = annotationTextsToDrawing([text({ color: [1, 0, 0, 1] })]);
    assert.equal(red.color, '#ff0000');
    const [transparent] = annotationTextsToDrawing([text({ color: [1, 0, 0, 0] })]);
    assert.equal(transparent.color, undefined);
    const [unstyled] = annotationTextsToDrawing([text()]);
    assert.equal(unstyled.color, undefined);
  });
});

describe('boxAlignment', () => {
  it('reads the IFC box alignments, vertical word first', () => {
    assert.deepEqual(boxAlignment('bottom-left'), { hAlign: 'left', vAlign: 'bottom' });
    assert.deepEqual(boxAlignment('top-right'), { hAlign: 'right', vAlign: 'top' });
    assert.deepEqual(boxAlignment('top-middle'), { hAlign: 'center', vAlign: 'top' });
    assert.deepEqual(boxAlignment('middle-left'), { hAlign: 'left', vAlign: 'middle' });
    assert.deepEqual(boxAlignment('center'), { hAlign: 'center', vAlign: 'middle' });
    assert.deepEqual(boxAlignment('bottom'), { hAlign: 'left', vAlign: 'bottom' });
    assert.deepEqual(boxAlignment('right'), { hAlign: 'right', vAlign: 'baseline' });
    assert.deepEqual(boxAlignment(''), { hAlign: 'left', vAlign: 'baseline' });
  });
});

describe('withAnnotationTexts', () => {
  const base = { lines: [] } as unknown as Drawing2D;
  it('is the same drawing when there is nothing to add', () => {
    assert.equal(withAnnotationTexts(base, []), base);
    assert.equal(withAnnotationTexts(null, [text()]), null);
    assert.equal(withAnnotationTexts(base, [text({ content: '' })]), base);
  });
  it('adds the channel without touching the rest', () => {
    const out = withAnnotationTexts(base, [text()])!;
    assert.equal(out.annotationTexts?.length, 1);
    assert.equal(out.lines, base.lines);
    assert.equal(base.annotationTexts, undefined);
  });

  it('grows the bounds the export viewport is sized from to cover a label beyond the cut', () => {
    const cut = { lines: [{}], cutPolygons: [], projectionPolygons: [], bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } } } as unknown as Drawing2D;
    const out = withAnnotationTexts(cut, [text({ x: 15, y: 5 })]);
    assert.ok(out && out.bounds.max.x >= 15, `max x ${out?.bounds.max.x} excludes the label at x=15`);
    assert.equal(withAnnotationTexts(cut, [text({ x: 5, y: 5, content: 'a', height: 0.1 })])?.bounds.max.x, 10);
  });
});
