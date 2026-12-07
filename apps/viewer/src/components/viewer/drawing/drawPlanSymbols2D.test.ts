/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { PlanSymbol } from '@ifc-lite/drawing-2d';
import { drawPlanSymbols2D } from './drawPlanSymbols2D';

const symbol = { kind: 'door', entityId: 1, ifcType: 'IfcDoor', modelIndex: 0,
  lines: [{ start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }, { start: { x: 1, y: NaN }, end: { x: 1, y: 1 } }] } as unknown as PlanSymbol;

it('strokes every finite symbol line through the map, once', () => {
  const calls: string[] = [];
  const ctx = new Proxy({}, { get: (_t, name: string) => (...args: unknown[]) => { calls.push(`${name}:${args.join(',')}`); }, set: () => true }) as unknown as CanvasRenderingContext2D;
  drawPlanSymbols2D(ctx, [symbol], (x, y) => ({ x: x * 10, y: y * 10 }), 1, '#000');
  assert.deepEqual(calls.filter((c) => /^(moveTo|lineTo|stroke)/.test(c)), ['moveTo:0,0', 'lineTo:10,0', 'stroke:']);
  calls.length = 0;
  drawPlanSymbols2D(ctx, undefined, (x, y) => ({ x, y }), 1, '#000');
  assert.deepEqual(calls, []);
});

it('batches strokes by per-symbol colour callback when graphic overrides apply (#12672)', () => {
  const win = { kind: 'window', entityId: 2, ifcType: 'IfcWindow', modelIndex: 0,
    lines: [{ start: { x: 2, y: 0 }, end: { x: 3, y: 0 } }] } as unknown as PlanSymbol;
  const strokes: string[] = [];
  let strokeStyle = '';
  const ctx = new Proxy({}, {
    get: (_t, name: string) => name === 'stroke' ? () => { strokes.push(strokeStyle); } : () => undefined,
    set: (_t, name: string, value: unknown) => { if (name === 'strokeStyle') strokeStyle = String(value); return true; },
  }) as unknown as CanvasRenderingContext2D;
  drawPlanSymbols2D(ctx, [symbol, win], (x, y) => ({ x, y }), 1, (s) => (s.ifcType === 'IfcDoor' ? '#ff0000' : '#000000'));
  assert.deepEqual(strokes, ['#ff0000', '#000000']);
});

it('batches strokes by both colour and lineWidth when a style callback returns an object (#12672)', () => {
  const win = { kind: 'window', entityId: 2, ifcType: 'IfcWindow', modelIndex: 0,
    lines: [{ start: { x: 2, y: 0 }, end: { x: 3, y: 0 } }] } as unknown as PlanSymbol;
  const strokes: Array<{ color: string; lineWidth: number }> = [];
  let strokeStyle = '';
  let lineWidth = 0;
  const ctx = new Proxy({}, {
    get: (_t, name: string) => name === 'stroke' ? () => { strokes.push({ color: strokeStyle, lineWidth }); } : () => undefined,
    set: (_t, name: string, value: unknown) => {
      if (name === 'strokeStyle') strokeStyle = String(value);
      if (name === 'lineWidth') lineWidth = Number(value);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  drawPlanSymbols2D(ctx, [symbol, win], (x, y) => ({ x, y }), 0.25, (s) =>
    s.ifcType === 'IfcDoor' ? { color: '#cc0000', lineWidth: 2 } : { color: '#cc0000', lineWidth: 0.25 },
  );
  assert.deepEqual(strokes, [
    { color: '#cc0000', lineWidth: 2 },
    { color: '#cc0000', lineWidth: 0.25 },
  ]);
});
