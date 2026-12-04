/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AnnotationFill2D } from '@/lib/overlay-parse/symbolic-shapes';
import { paintAnnotationFills } from './annotation-fill-canvas';

/** A canvas context that records the calls the painter makes. */
function recorder(): { ctx: CanvasRenderingContext2D; calls: string[] } {
  const calls: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_t, name: string) => (...args: unknown[]) => { calls.push(args.length ? `${name}(${args.join(',')})` : name); },
    set: (_t, name: string, value) => { calls.push(`${name}=${String(value)}`); return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}
const ring = [0, 0, 4, 0, 4, 4, 0, 4];
const fill = (over: Partial<AnnotationFill2D>): AnnotationFill2D => ({
  points: new Float32Array(ring), holesOffsets: new Uint32Array(), color: [0.2, 0.4, 0.8, 1], styleKind: 'solid', ownerId: 1, ...over,
});
const id = (x: number, y: number) => ({ x, y });

describe('paintAnnotationFills', () => {
  it('an unstyled fill is stroked, never filled', () => {
    const { ctx, calls } = recorder();
    paintAnnotationFills(ctx, [fill({ styleKind: 'none', color: [0, 0, 0, 1] })], id, 1);
    assert.ok(calls.includes('stroke'));
    assert.ok(!calls.some((c) => c.startsWith('fill(')));
  });

  it('a deliberate solid black is filled, not outlined', () => {
    const { ctx, calls } = recorder();
    paintAnnotationFills(ctx, [fill({ color: [0, 0, 0, 1] })], id, 1);
    assert.ok(calls.includes('fill(evenodd)'));
  });

  it('a coloured fill is filled with the even-odd rule, holes included in the path', () => {
    const { ctx, calls } = recorder();
    paintAnnotationFills(ctx, [fill({ points: new Float32Array([...ring, 1, 1, 2, 1, 2, 2, 1, 2]), holesOffsets: new Uint32Array([4]) })], id, 1);
    assert.ok(calls.includes('fill(evenodd)'));
    assert.equal(calls.filter((c) => c === 'closePath').length, 2);
  });

  it('a hatched fill is clipped to the region and drawn as parallel strokes', () => {
    const { ctx, calls } = recorder();
    paintAnnotationFills(ctx, [fill({ styleKind: 'hatch', hatching: { spacing: 0.5, angle: 0, angleSecondary: null, lineWidth: 0 } })], (x, y) => ({ x: x * 20, y: y * 20 }), 1);
    assert.ok(calls.includes('clip(evenodd)'));
    assert.ok(!calls.some((c) => c.startsWith('fill(')));
    // 4 m at 10 px per line spacing: the lines run across the region, one moveTo each.
    assert.ok(calls.filter((c) => c.startsWith('moveTo')).length > 8);
  });
});
