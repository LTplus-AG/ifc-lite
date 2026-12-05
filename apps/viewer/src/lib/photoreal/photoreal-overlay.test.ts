/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clearColorCss, coverRasterCanvas, createPhotorealOverlay } from './photoreal-overlay';

// Assertions compare strings and booleans only: a failing assert on a DOM node
// makes node:test inspect the whole happy-dom tree.
function viewport(): { host: HTMLDivElement; canvas: HTMLCanvasElement; hud: HTMLDivElement } {
  const host = document.createElement('div');
  const canvas = document.createElement('canvas');
  const hud = document.createElement('div');
  host.append(canvas, hud);
  document.body.append(host);
  return { host, canvas, hud };
}

describe('Render overlay keeps the viewport interactive (#12386)', () => {
  it('covers the raster image without taking the canvas out of hit-testing', () => {
    const { canvas } = viewport();
    const restore = coverRasterCanvas(canvas);
    assert.equal(canvas.style.opacity, '0');
    assert.notEqual(canvas.style.visibility, 'hidden');
    assert.notEqual(canvas.style.display, 'none');
    assert.notEqual(canvas.style.pointerEvents, 'none');
    restore();
    assert.equal(canvas.style.opacity, '');
  });

  it('restores an opacity another feature set, but never overrides a later change', () => {
    const { canvas } = viewport();
    canvas.style.opacity = '0.5';
    const restore = coverRasterCanvas(canvas);
    restore();
    assert.equal(canvas.style.opacity, '0.5');

    const again = coverRasterCanvas(canvas);
    canvas.style.opacity = '0.8'; // e.g. a view mode changed while the render was shown
    again();
    assert.equal(canvas.style.opacity, '0.8');
  });

  it('stacks the overlay right above the canvas, below later HUD siblings, and lets pointers through', () => {
    const { canvas, hud } = viewport();
    const overlay = createPhotorealOverlay(canvas);
    assert.equal(overlay.previousElementSibling === canvas, true);
    assert.equal(overlay.nextElementSibling === hud, true);
    assert.equal(overlay.style.pointerEvents, 'none');
    assert.equal(overlay.getAttribute('aria-hidden'), 'true');
  });

  it('paints the viewer clear colour behind the traced image, clamped to 0-255', () => {
    assert.equal(clearColorCss([0.5, 1.2, -0.1, 0.75]), 'rgba(128,255,0,0.75)');
    assert.equal(clearColorCss(undefined), '');
  });
});
