/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What `LayerProof` takes for possible fills of a layered part (#16118). */

import { describe, it, expect } from 'vitest';
import { LayerProof } from './polygon-layer-proof.js';
import type { DrawingPolygon, Point2D } from './types.js';

type XY = [number, number];

const box = (x0: number, x1: number, y0: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Each layer: its cut lines, joined end to end, and its fills, outline first and then the holes. */
interface Layer { lines: XY[][]; fills: XY[][][] }

function fits(layers: Layer[], { at: [dx, dy] = [0, 0], joined = true }: { at?: XY; joined?: boolean } = {}): boolean {
  const at = (points: XY[]): Point2D[] => points.map(([x, y]) => ({ x: x + dx, y: y + dy }));
  return new LayerProof(layers.map(({ lines }) => lines.map(at)), 1e-4).fits(layers.map(({ fills }) => fills.map(([outer, ...holes]): DrawingPolygon =>
    ({ polygon: { outer: at(outer), holes: holes.map(at) }, entityId: 7, ifcType: 'IfcWall', modelIndex: 0, isCut: true }))), joined);
}

/** A wall of two layers, 4 m long: the cut of each is open where they meet, at y = 0.1. */
const LOWER: XY[][] = [[[0, 0.1], [0, 0], [4, 0], [4, 0.1]]], UPPER: XY[][] = [[[0, 0.1], [0, 0.2], [4, 0.2], [4, 0.1]]];
const wall = (lower: XY[][][], upper: XY[][][]): Layer[] => [{ lines: LOWER, fills: lower }, { lines: UPPER, fills: upper }];

describe('LayerProof', () => {
  it.each<[string, XY]>([['at the origin', [0, 0]], ['2,900 km from it', [2_600_000, 1_200_000]]])('the right fills fit %s, whichever way round their outlines run', (_, at) => {
    expect(fits(wall([[box(0, 4, 0, 0.1)]], [[box(0, 4, 0.1, 0.2)]]), { at })).toBe(true);
    expect(fits(wall([[box(0, 4, 0, 0.1).reverse()]], [[box(0, 4, 0.1, 0.2)]]), { at })).toBe(true);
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

  it('a body of another layer may lie over the boundary of two', () => {
    const post = box(1, 1.1, -0.1, 0.3), right = wall([[box(0, 4, 0, 0.1)]], [[box(0, 4, 0.1, 0.2)]]);
    expect(fits([...right, { lines: [[...post, post[0]]], fills: [[post]] }])).toBe(true);
    expect(fits([...right, { lines: [[...post, post[0]]], fills: [] }])).toBe(false);
  });

  it('a layer that covers a place twice, or less than none, does not fit when it is joined anew', () => {
    const body = box(0, 1, 0, 0.1), over = box(0.5, 1.5, 0.05, 0.15), twice = [{ lines: [[...body, body[0]], [...over, over[0]]], fills: [[body], [over]] }];
    expect(fits(twice, { joined: false })).toBe(true); // the file has it so
    expect(fits(twice)).toBe(false);
    // One outline round both halves of a bow tie: one of them the wrong way round.
    const tie: XY[] = [[0, 0], [1, 0.5], [1, 0], [0, 0.4]], bow = [{ lines: [[...tie, tie[0]]], fills: [[tie]] }];
    expect(fits(bow, { joined: false })).toBe(true);
    expect(fits(bow)).toBe(false);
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

  it('gives up on two thousand lines on top of each other', () => {
    // Each begins where the others do and ends 0.3 mm farther on, so that no piece is long enough to be refused.
    const lines = (count: number): Point2D[][][] => Array.from({ length: count }, (_, i) => [[{ x: 0, y: 0 }, { x: 0.0003 * (i + 1), y: 0 }]]);
    const few = new LayerProof(lines(20), 1e-4), many = new LayerProof(lines(1999), 1e-4);
    expect(few.fits(lines(20).map(() => []), false)).toBe(true);
    expect(few.exhausted).toBe(false);
    expect(many.fits(lines(1999).map(() => []), false)).toBe(false);
    expect(many.exhausted).toBe(true);
  });
});
