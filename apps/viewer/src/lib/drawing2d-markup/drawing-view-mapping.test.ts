/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { drawingViewMapping } from './drawing-view-mapping';

describe('drawingViewMapping pxPerMetre (#13212 review)', () => {
  it('is a nonnegative size even when the sheet resolves a negative scaleFactor', () => {
    // Margins taller than the page make `calculateDrawingTransform` fit to a negative viewport height.
    const mapping = drawingViewMapping({ x: 40, y: 30, scale: 2 }, 'front', { translateX: 100, translateY: 80, scaleFactor: -10 });
    assert.equal(mapping.pxPerMetre, 20);
    const p = { x: 3.5, y: -1.25 };
    const back = mapping.toDrawing(mapping.toScreen(p));
    assert.ok(Math.abs(back.x - p.x) < 1e-9 && Math.abs(back.y - p.y) < 1e-9, 'toDrawing still inverts toScreen');
  });
});
