/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { makeAlignment, notMoved } from './alignment.js';
import type { Point } from '../types/model.js';

const near = (a: Point, b: Point) => { for (const axis of ['x', 'y', 'height'] as const) expect(a[axis]).toBeCloseTo(b[axis], 9); };
const at = makeAlignment({ move: { x: 100, y: 200, height: 5 }, rotation: Math.PI / 2, scale: { x: 2, y: 3, height: 1 } });

it('scales, turns and moves, worked out by hand', () => {
  near(at.toShared({ x: 1, y: 0, height: 0 }), { x: 100, y: 202, height: 5 });
  near(at.toShared({ x: 0, y: 1, height: 7 }), { x: 97, y: 200, height: 12 });
  near(at.directionToShared({ x: 1, y: 0, height: 0 }), { x: 0, y: 2, height: 0 });
  expect(at.volumeScale).toBe(6);
});

it('goes back to where it came from', () => {
  const p = { x: 12.5, y: -3, height: 8 };
  near(at.toOwn(at.toShared(p)), p);
  near(at.directionToOwn(at.directionToShared(p)), p);
  near(notMoved.toShared(p), p);
});

it('a normal stays at a right angle to its plane, also with different scales', () => {
  const along = { x: 1, y: -1, height: 0 };
  const normal = { x: Math.SQRT1_2, y: Math.SQRT1_2, height: 0 };
  const a = at.directionToShared(along);
  const n = at.normalToShared(normal);
  expect(a.x * n.x + a.y * n.y + a.height * n.height).toBeCloseTo(0, 12);
  near(at.normalToOwn(n), normal);
});
