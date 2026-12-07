/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `pdfLineStyleFor` was extracted verbatim from the section PDF writer
 * (`useDrawingExport.ts`) so the to-scale 3D-view PDF (#2042) shares one line
 * hierarchy instead of hand-rolling a second switch that drifts.
 *
 * DEFECT CLASS: an "identical" refactor that quietly changes output. These
 * numbers ARE the shipped section-PDF weights, so they are pinned exactly —
 * if this file has to change, the section PDF's appearance changed with it.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LINE_STYLES } from '@ifc-lite/drawing-2d';
import { pdfLineStyleFor } from './pdf-line-style.js';

const BLACK = [0, 0, 0];

describe('pdfLineStyleFor', () => {
  it('pins the visible weight of every category, in mm on paper', () => {
    assert.deepEqual(pdfLineStyleFor('cut', 'visible'), { lineWidthMm: 0.5, dash: [], rgb: BLACK });
    assert.deepEqual(pdfLineStyleFor('silhouette', 'visible'), { lineWidthMm: 0.35, dash: [], rgb: BLACK });
    assert.deepEqual(pdfLineStyleFor('boundary', 'visible'), { lineWidthMm: 0.25, dash: [], rgb: BLACK });
    assert.deepEqual(pdfLineStyleFor('projection', 'visible'), { lineWidthMm: 0.25, dash: [], rgb: BLACK });
    assert.deepEqual(pdfLineStyleFor('crease', 'visible'), { lineWidthMm: 0.18, dash: [], rgb: BLACK });
    assert.deepEqual(pdfLineStyleFor('annotation', 'visible'), { lineWidthMm: 0.13, dash: [], rgb: BLACK });
  });

  it('dashes the hidden CATEGORY even when the segment itself is visible', () => {
    assert.deepEqual(pdfLineStyleFor('hidden', 'visible'), { lineWidthMm: 0.18, dash: [2, 1], rgb: [0x66, 0x66, 0x66] });
  });

  it('applies the per-IFC-type weight from TYPE_LINE_WEIGHTS (#12697)', () => {
    assert.deepEqual(pdfLineStyleFor('cut', 'visible', 'IfcWall'), { lineWidthMm: 0.7, dash: [], rgb: BLACK });
    assert.deepEqual(pdfLineStyleFor('projection', 'visible', 'IfcWall'), { lineWidthMm: 0.35, dash: [], rgb: BLACK });
    assert.equal(pdfLineStyleFor('cut', 'hidden', 'IfcWall').lineWidthMm, 0.7 * 0.7);
    // a type with no override keeps the category weight
    assert.deepEqual(pdfLineStyleFor('cut', 'visible', 'IfcProxy'), { lineWidthMm: 0.5, dash: [], rgb: BLACK });
  });

  it('thins an occluded segment to 70%, dashes it and draws it #888888, on top of its category weight', () => {
    const occludedSilhouette = pdfLineStyleFor('silhouette', 'hidden');
    assert.deepEqual(occludedSilhouette.dash, [2, 1]);
    assert.deepEqual(occludedSilhouette.rgb, [0x88, 0x88, 0x88]);
    assert.equal(occludedSilhouette.lineWidthMm, 0.35 * 0.7);

    // The hierarchy survives occlusion: a hidden silhouette still outweighs a
    // hidden crease.
    assert.ok(occludedSilhouette.lineWidthMm > pdfLineStyleFor('crease', 'hidden').lineWidthMm);
  });

  it('strokes a non-#rrggbb pen colour black (LINE_STYLES is mutable)', () => {
    const original = LINE_STYLES.crease.color;
    try {
      // '#000' would parse to NaN; 'rebeccapurple' would slice to [235, 236, 202].
      for (const color of ['#000', 'rebeccapurple', '#1z2z3z']) {
        LINE_STYLES.crease.color = color;
        assert.deepEqual(pdfLineStyleFor('crease', 'visible').rgb, BLACK, color);
      }
      LINE_STYLES.crease.color = '#A1b2C3';
      assert.deepEqual(pdfLineStyleFor('crease', 'visible').rgb, [0xa1, 0xb2, 0xc3]);
    } finally {
      LINE_STYLES.crease.color = original;
    }
  });

  it("leaves 'partial' visibility on the solid, full-weight path", () => {
    assert.deepEqual(pdfLineStyleFor('cut', 'partial'), { lineWidthMm: 0.5, dash: [], rgb: BLACK });
  });

  it('hands out a fresh dash array each call (jsPDF keeps the array it is given)', () => {
    const first = pdfLineStyleFor('hidden', 'visible');
    first.dash.push(99);

    assert.deepEqual(pdfLineStyleFor('hidden', 'visible').dash, [2, 1]);
  });
});
