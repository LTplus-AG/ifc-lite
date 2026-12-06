/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { Point2D, SectionPlaneConfig } from '../types.js';
import { dxfPaperAxes } from './paper-axes.js';

const plan: SectionPlaneConfig = { axis: 'y', position: 0, flipped: false };
const front: SectionPlaneConfig = { axis: 'z', position: 0, flipped: false };
const side: SectionPlaneConfig = { axis: 'x', position: 0, flipped: false };
const identity = (p: Point2D) => p;

describe('dxfPaperAxes', () => {
  it('follows the sheet flips: a plan reads with drawing Y down, sections with drawing Y up, x sections mirrored', () => {
    expect(dxfPaperAxes(plan, identity)).toEqual({ right: { x: 1, y: 0 }, down: { x: 0, y: 1 }, rightScale: 1, downScale: 1 });
    expect(dxfPaperAxes(front, identity)).toMatchObject({ right: { x: 1, y: 0 }, down: { x: 0, y: -1 } });
    expect(dxfPaperAxes(side, identity)).toMatchObject({ right: { x: -1, y: 0 }, down: { x: 0, y: -1 } });
  });

  it('turns back what the transform mirrors or rotates half a turn, and reports each axis scale', () => {
    expect(dxfPaperAxes(plan, p => ({ x: -p.x, y: p.y }))).toMatchObject({ right: { x: -1, y: 0 }, down: { x: 0, y: 1 } });
    expect(dxfPaperAxes(front, p => ({ x: p.x, y: -p.y }))).toMatchObject({ right: { x: 1, y: 0 }, down: { x: 0, y: 1 } });
    expect(dxfPaperAxes(plan, p => ({ x: -p.x, y: -p.y }))).toMatchObject({ right: { x: -1, y: 0 }, down: { x: 0, y: -1 } });
    expect(dxfPaperAxes(front, p => ({ x: 2 * p.x + 7, y: 3 * p.y }))).toMatchObject({ rightScale: 2, downScale: 3 });
  });

  it('reads bottom to top under a quarter turn, with down clockwise of right', () => {
    // Output = drawing rotated +90 degrees: drawing +X points up.
    expect(dxfPaperAxes(front, p => ({ x: -p.y, y: p.x }))).toMatchObject({ right: { x: 1, y: 0 }, down: { x: 0, y: -1 } });
  });
});
