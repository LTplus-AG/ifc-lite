/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What `fillsFitCut` takes for possible fills of a layered part (#16118). */

import { describe, it, expect } from 'vitest';
import { fillsFitCut } from './polygon-layer-proof.js';
import type { DrawingPolygon, Point2D } from './types.js';

type XY = [number, number];

const box = (x0: number, x1: number, y0: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Each layer: its cut lines, joined end to end, and its fills, outline first and then the holes. */
interface Layer { lines: XY[][]; fills: XY[][][] }

function fits(layers: Layer[], [dx, dy]: XY = [0, 0]): boolean {
  const at = (points: XY[]): Point2D[] => points.map(([x, y]) => ({ x: x + dx, y: y + dy }));
  return fillsFitCut(
    layers.map(({ lines }) => lines.map(at)),
    layers.map(({ fills }) => fills.map(([outer, ...holes]): DrawingPolygon =>
      ({ polygon: { outer: at(outer), holes: holes.map(at) }, entityId: 7, ifcType: 'IfcWall', modelIndex: 0, isCut: true }))),
    1e-4,
  );
}

/** A wall of two layers, 4 m long: the cut of each is open where they meet, at y = 0.1. */
const LOWER: XY[][] = [[[0, 0.1], [0, 0], [4, 0], [4, 0.1]]], UPPER: XY[][] = [[[0, 0.1], [0, 0.2], [4, 0.2], [4, 0.1]]];
const wall = (lower: XY[][][], upper: XY[][][]): Layer[] => [{ lines: LOWER, fills: lower }, { lines: UPPER, fills: upper }];

describe('fillsFitCut', () => {
  it.each<[string, XY]>([['at the origin', [0, 0]], ['2,900 km from it', [2_600_000, 1_200_000]]])('the right fills fit %s, whichever way round their outlines run', (_, far) => {
    expect(fits(wall([[box(0, 4, 0, 0.1)]], [[box(0, 4, 0.1, 0.2)]]), far)).toBe(true);
    expect(fits(wall([[box(0, 4, 0, 0.1).reverse()]], [[box(0, 4, 0.1, 0.2)]]), far)).toBe(true);
  });

  it.each<[string, XY[][][], XY[][][]]>([
    ['the layers exchanged', [[box(0, 4, 0.1, 0.2)]], [[box(0, 4, 0, 0.1)]]],
    ['a layer missing', [[box(0, 4, 0, 0.1)]], []],
    ['a layer over both', [[box(0, 4, 0, 0.2)]], [[box(0, 4, 0.1, 0.2)]]],
    ['a gap of 0.5 mm between them', [[box(0, 4, 0, 0.0995)]], [[box(0, 4, 0.1, 0.2)]]],
    ['a slanted end', [[[[0, 0], [4, 0], [4, 0.1], [0, 0.05]]]], [[box(0, 4, 0.1, 0.2)]]],
    ['a layer in two pieces with no line between them', [[box(0, 4, 0, 0.1)]], [[box(0, 2, 0.1, 0.2)], [box(2, 4, 0.1, 0.2)]]],
    ['a line there and back', [[[[0, 0], [4, 0], [4, 0.1], [2, 0.1], [2, 0.05], [2, 0.1], [0, 0.1]]]], [[box(0, 4, 0.1, 0.2)]]],
  ])('%s: does not fit', (_, lower, upper) => {
    expect(fits(wall(lower, upper))).toBe(false);
  });

  it('a hole has to be drawn', () => {
    const hole = box(1, 1.02, 0.04, 0.06), lower = { lines: [...LOWER, [...hole, hole[0]]] }, upper = { lines: UPPER, fills: [[box(0, 4, 0.1, 0.2)]] };
    expect(fits([{ ...lower, fills: [[box(0, 4, 0, 0.1), hole]] }, upper])).toBe(true);
    expect(fits([{ ...lower, fills: [[box(0, 4, 0, 0.1)]] }, upper])).toBe(false);
  });

  it('two bodies may cross, but a boundary between two layers runs through no line', () => {
    const post = box(1, 1.1, -0.1, 0.3), crossing = { lines: [[...post, post[0]]], fills: [[post]] };
    const beam = box(0, 4, 0, 0.1), body = { lines: [[...beam, beam[0]]], fills: [[beam]] };
    expect(fits([body, crossing])).toBe(true);
    expect(fits([...wall([[box(0, 4, 0, 0.1)]], [[box(0, 4, 0.1, 0.2)]]), crossing])).toBe(false);
  });

  // A niche in the upper layer, as deep as it: the cut gives its back to that layer, though the lower one begins there.
  const niche: XY[][] = [[[0, 0.1], [0, 0.2], [1, 0.2], [1, 0.1], [2, 0.1], [2, 0.2], [4, 0.2], [4, 0.1]]];
  const beside = [[box(0, 1, 0.1, 0.2)], [box(2, 4, 0.1, 0.2)]];

  it('the back of a niche as deep as a layer belongs to the next one', () => {
    expect(fits([{ lines: LOWER, fills: [[box(0, 4, 0, 0.1)]] }, { lines: niche, fills: beside }])).toBe(true);
    expect(fits([{ lines: LOWER, fills: [[box(0, 4, 0, 0.1)]] }, { lines: niche, fills: [[box(0, 4, 0.1, 0.2)]] }])).toBe(false);
  });

  it('a line of one layer with only another one at it does not fit where the two do not meet beside it', () => {
    const own = box(0, 1, 0, 0.1);
    expect(fits([{ lines: [[...own, own[0]]], fills: [] }, { lines: [], fills: [[own]] }])).toBe(false);
  });
});
