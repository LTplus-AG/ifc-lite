/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LevelMarker } from '@ifc-lite/drawing-2d';
import { drawLevelMarkers2D } from './drawLevelMarkers2D';

interface Seg { x1: number; y1: number; x2: number; y2: number }
interface Text { value: string; x: number; y: number; align: string; baseline: string; font: string; fill: string }

function recordingContext() {
  const segs: Seg[] = [];
  const texts: Text[] = [];
  const state: Record<string, unknown> = {};
  let pen = { x: 0, y: 0 };
  const ctx = new Proxy({}, {
    get(_t, key: string) {
      if (key === 'moveTo') return (x: number, y: number) => { pen = { x, y }; };
      if (key === 'lineTo') return (x: number, y: number) => { segs.push({ x1: pen.x, y1: pen.y, x2: x, y2: y }); pen = { x, y }; };
      if (key === 'fillText') return (value: string, x: number, y: number) => {
        texts.push({ value, x, y, align: String(state.textAlign), baseline: String(state.textBaseline), font: String(state.font), fill: String(state.fillStyle) });
      };
      if (key in state) return state[key];
      return () => undefined;
    },
    set(_t, key: string, value) { state[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, segs, texts, state };
}

const MARKER: LevelMarker = {
  name: 'Level 1', elevation: 3, y: 8, label: 'Level 1 +3.00',
  line: { start: { x: 2, y: 8 }, end: { x: 12, y: 8 } },
  symbol: [{ start: { x: 1, y: 8.5 }, end: { x: 2, y: 8.5 } }],
  text: { at: { x: 1.5, y: 8 }, heightM: 0.25, value: 'Level 1 +3.00' },
};
const front = (s: number) => (x: number, y: number) => ({ x: x * s, y: -y * s });
const side = (s: number) => (x: number, y: number) => ({ x: -x * s, y: -y * s });
const weight = (mm: number) => mm * 3;

describe('drawLevelMarkers2D', () => {
  it('draws the datum line and symbol at the mapped points, with the label right-aligned at 2.5 px per 0.25 m at 10 px/m', () => {
    const { ctx, segs, texts } = recordingContext();
    drawLevelMarkers2D(ctx, [MARKER], front(10), weight);
    assert.deepEqual(segs, [
      { x1: 20, y1: -80, x2: 120, y2: -80 },
      { x1: 10, y1: -85, x2: 20, y2: -85 },
    ]);
    assert.equal(texts.length, 1);
    assert.deepEqual(
      [texts[0].value, texts[0].x, texts[0].y, texts[0].align, texts[0].baseline, texts[0].font, texts[0].fill],
      ['Level 1 +3.00', 15, -80, 'right', 'middle', '2.5px Arial, sans-serif', '#000000'],
    );
  });

  it('left-aligns the label in a view that mirrors X, as the SVG export does', () => {
    const { ctx, texts } = recordingContext();
    drawLevelMarkers2D(ctx, [MARKER], side(10), weight);
    assert.deepEqual([texts[0].x, texts[0].align], [-15, 'left']);
  });

  it('strokes at the projection weight in the given ink, and draws nothing without markers', () => {
    const { ctx, state } = recordingContext();
    drawLevelMarkers2D(ctx, [MARKER], front(10), weight, '#ffffff');
    assert.equal(state.lineWidth, 0.75);
    assert.equal(state.strokeStyle, '#ffffff');
    const none = recordingContext();
    drawLevelMarkers2D(none.ctx, undefined, front(10), weight);
    drawLevelMarkers2D(none.ctx, [], front(10), weight);
    assert.equal(none.segs.length + none.texts.length, 0);
  });
});
