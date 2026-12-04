/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AnnotationText2D } from '@/hooks/useSymbolicAnnotations';
import * as underlays from './drawing-underlays';

// Entered through the module that exists on main (a namespace import, so a build
// without `drawAnnotationTexts` fails the assertions below instead of the import).
const drawAnnotationTexts: typeof import('./drawing-underlays').drawAnnotationTexts =
  (underlays as Partial<typeof underlays>).drawAnnotationTexts ?? (() => {});

/** A recording 2D context: the screen position of every fillText, through the translate/rotate stack. */
function recorder() {
  const calls: { content: string; x: number; y: number }[] = [];
  let tx = 0, ty = 0, rot = 0;
  const stack: [number, number, number][] = [];
  const ctx = {
    save: () => stack.push([tx, ty, rot]),
    restore: () => { [tx, ty, rot] = stack.pop()!; },
    translate: (x: number, y: number) => { tx += x; ty += y; },
    rotate: (a: number) => { rot += a; },
    fillText: (content: string, x: number, y: number) => {
      calls.push({ content, x: tx + x * Math.cos(rot) - y * Math.sin(rot), y: ty + x * Math.sin(rot) + y * Math.cos(rot) });
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

const line = (content: string, li: number, over: Partial<AnnotationText2D> = {}): AnnotationText2D => ({
  x: 10, y: 10, dirX: 1, dirY: 0, height: 0.2, content, alignment: 'bottom-left', ownerId: 1,
  lineYOffset: -li * 0.24, ...over,
});

describe('drawAnnotationTexts', () => {
  const plan = (x: number, y: number) => ({ x: x * 100, y: y * 100 }); // plan: model Y runs down the screen
  const px = () => 20;

  it('paints the second line of a literal BELOW the first on screen', () => {
    const { ctx, calls } = recorder();
    drawAnnotationTexts(ctx, [line('first', 0), line('second', 1)], plan, px);
    assert.equal(calls.length, 2, 'both lines are painted');
    assert.equal(calls[0].y, 1000);
    assert.ok(calls[1].y > calls[0].y, `second (${calls[1].y}) must be below first (${calls[0].y})`);
    assert.ok(Math.abs(calls[1].x - calls[0].x) < 1e-9);
  });

  it('keeps stacking along the text own down on a flipped cut (baseline turned)', () => {
    // The flipped cut mirrors X: the baseline points -X, so the text is turned half a
    // turn and its own down is up the screen.
    const { ctx, calls } = recorder();
    drawAnnotationTexts(ctx, [line('first', 0, { dirX: -1 }), line('second', 1, { dirX: -1 })], plan, px);
    assert.equal(calls.length, 2, 'both lines are painted');
    assert.ok(calls[1].y < calls[0].y, 'in the turned frame the next line lies on the screen-up side');
  });
});
