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
/** A body closed by its own lines. */
const body = (ring: XY[]): Layer => ({ lines: [[...ring, ring[0]]], fills: [[ring]] });

function fits(layers: Layer[], { at: [dx, dy] = [0, 0], joined = true, before }: { at?: XY; joined?: boolean; before?: XY[][][][] } = {}): boolean {
  const at = (points: XY[]): Point2D[] => points.map(([x, y]) => ({ x: x + dx, y: y + dy }));
  const drawing = (fills: XY[][][][]): DrawingPolygon[][] => fills.map((layer) => layer.map(([outer, ...holes]) =>
    ({ polygon: { outer: at(outer), holes: holes.map(at) }, entityId: 7, ifcType: 'IfcWall', modelIndex: 0, isCut: true })));
  const proof = new LayerProof(layers.map(({ lines }) => lines.map(at)), 1e-4), all = drawing(layers.map(({ fills }) => fills));
  const may = proof.mayStay(before ? drawing(before) : all);
  return joined ? proof.fits(all) : may;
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

  it('beside the back of a niche nothing is filled that was empty before', () => {
    const layers = [{ lines: LOWER, fills: [[box(0, 4, 0, 0.1)]] }, { lines: niche, fills: beside }];
    expect(fits(layers)).toBe(true);
    expect(fits(layers, { before: [] })).toBe(false);
  });

  it('a line of one layer with only another one at it does not fit where the two do not meet beside it', () => {
    const own = box(0, 1, 0, 0.1);
    expect(fits([{ lines: [[...own, own[0]]], fills: [] }, { lines: [], fills: [[own]] }])).toBe(false);
  });

  it.each<[string, boolean, XY[][][], XY[][][]]>([
    ['whose closing edges meet', true, [[box(0, 4, 0, 0.1)]], [[box(0, 4, 0.1, 0.2)]]],
    ['with a closing edge through air', false, [[box(0, 4, 0, 0.1)]], [[[[0, 0.1], [0, 0.2], [4, 0.2]]]]],
    ['with a layer missing', false, [[box(0, 4, 0, 0.1)]], []],
  ])('fills %s: may stay %s', (_, may, lower, upper) => {
    expect(fits(wall(lower, upper), { joined: false })).toBe(may);
  });

  it('a closing edge may lie on a line of any layer', () => {
    const own: XY[][] = [[[0, 0.1], [0, 0], [4, 0], [4, 0.1]]], face = { lines: [[[0, 0.1], [4, 0.1]]] as XY[][], fills: [] };
    expect(fits([{ lines: own, fills: [[box(0, 4, 0, 0.1)]] }, face], { joined: false })).toBe(true);
    expect(fits([{ lines: own, fills: [[box(0, 4, 0, 0.1)]] }], { joined: false })).toBe(false);
  });

  it('proves nothing beside a piece of 0.25 mm', () => {
    // A third layer fills a joint in the lower one. All three are open at y = 0.1.
    const open = (x0: number, x1: number): XY[] => [[x0, 0.1], [x0, 0], [x1, 0], [x1, 0.1]];
    const wide = (joint: number): boolean => fits([
      { lines: [open(0, 1), open(1 + joint, 4)], fills: [[box(0, 1, 0, 0.1)], [box(1 + joint, 4, 0, 0.1)]] },
      { lines: [open(1, 1 + joint)], fills: [[box(1, 1 + joint, 0, 0.1)]] }, { lines: UPPER, fills: [[box(0, 4, 0.1, 0.2)]] }]);
    expect(wide(0.0005)).toBe(true);
    expect(wide(0.00025)).toBe(false);
  });

  it('thousands of closed shapes are not compared with each other', () => {
    const proof = new LayerProof([LOWER.map((line) => line.map(([x, y]) => ({ x, y })))], 1e-4);
    const loops = (count: number, corners: number) => Array.from({ length: count }, () => ({ points: new Array<Point2D>(corners), area: 1 }));
    expect(proof.affords([loops(500, 4)])).toBe(true);
    // A few thousand small ones in a corner of one with 50,000 corners: each is looked for along all of it.
    expect(proof.affords([[...loops(1, 50_000), ...loops(2000, 4)]])).toBe(false);
  });

  it('fills that each layer closes alone stay where four closing edges meet, two of them of one layer', () => {
    // Two joints on one line: GREEN ends at RED on the left and at BLUE on the right.
    const open = (x0: number, x1: number, end: number): XY[] => x0 === end ? [[x0, 0], [x1, 0], [x1, 0.1], [x0, 0.1]] : [[x1, 0], [x0, 0], [x0, 0.1], [x1, 0.1]];
    const green = [box(0, 1, 0, 0.1), box(-1, 0, 0, 0.1)], red = box(-0.02, 0, 0, 0.1), blue = box(0, 0.02, 0, 0.1);
    const layers = [{ lines: [open(0, 1, 0), open(-1, 0, 0)], fills: green.map((ring) => [ring]) }, { lines: [open(-0.02, 0, 0)], fills: [[red]] }, { lines: [open(0, 0.02, 0)], fills: [[blue]] }];
    expect(fits(layers, { joined: false })).toBe(true);
    expect(fits(layers.slice(0, 1), { joined: false })).toBe(false);
  });

  it('a ring that was right has to be in the new fills, whichever corner it starts at; a wrong one need not', () => {
    const layers = wall([], []).map(({ lines }) => lines.map((line) => line.map(([x, y]) => ({ x, y }))));
    const fills = (...rings: XY[][]): DrawingPolygon[][] => rings.map((ring) => [{ polygon: { outer: ring.map(([x, y]) => ({ x, y })), holes: [] }, entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true }]);
    const lower = box(0, 4, 0, 0.1), upper = box(0, 4, 0.1, 0.2), joint: XY[] = [[3, 0.1], [3, 0.12], [2, 0.12], [2, 0.1]];
    const after = (alone: XY[][], now: XY[][]): boolean => { const proof = new LayerProof(layers, 1e-4); proof.mayStay(fills(...alone)); return proof.fits(fills(...now)); };
    expect(after([lower, upper], [[...lower.slice(1), lower[0]].reverse(), upper])).toBe(true);
    // The same two layers with a step in their joint fit the lines just as well.
    const stepped: XY[][] = [[[0, 0], [4, 0], [4, 0.1], ...joint, [0, 0.1]], [[0, 0.1], ...[...joint].reverse(), [4, 0.1], [4, 0.2], [0, 0.2]]];
    expect(after([], stepped)).toBe(true);
    expect(after([lower, upper], stepped)).toBe(false);
    // Here the lower one is wrong: nothing of another layer lies along its closing edge.
    expect(after([lower, [[0, 0.1], [0, 0.2], [4, 0.2]]], stepped)).toBe(true);
  });

  it('an outline that was right does not count as kept where it is a hole now', () => {
    const open = (ring: XY[]): XY[][] => [[...ring, ring[0]]];
    const points = (ring: XY[]): Point2D[] => ring.map(([x, y]) => ({ x, y }));
    const inner = box(1, 3, 0.02, 0.08), outer = box(0, 4, 0, 0.1);
    const fill = (ring: XY[], ...holes: XY[][]): DrawingPolygon => ({ polygon: { outer: points(ring), holes: holes.map(points) }, entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true });
    const after = (...alone: DrawingPolygon[]): boolean => {
      const proof = new LayerProof([[...open(outer), ...open(inner)].map(points)], 1e-4);
      proof.mayStay([alone]);
      return proof.fits([[fill(outer, [...inner].reverse())]]);
    };
    expect(after(fill([...outer].reverse(), inner))).toBe(true);
    expect(after(fill(inner))).toBe(false);
  });

  it('a wrong edge in a slot 0.5 mm wide does not run through the inside of the ring around it', () => {
    const points = (ring: XY[]): Point2D[] => ring.map(([x, y]) => ({ x, y }));
    const fill = (ring: XY[], ...holes: XY[][]): DrawingPolygon => ({ polygon: { outer: points(ring), holes: holes.map(points) }, entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true });
    // Two layers, whose joint may have a step or not. A third one has next to no area and no lines: its edges are wrong, in both of the others.
    const joint: XY[] = [[3, 0.1], [3, 0.12], [2, 0.12], [2, 0.1]], edge = (y: number): DrawingPolygon => fill([[1, y], [1.8, y], [1.4, y + 1e-5]]);
    const after = (...slot: XY[][]): boolean => {
      const proof = new LayerProof([[...LOWER, ...slot.map((ring) => [...ring, ring[0]])].map(points), UPPER.map(points), []], 1e-4);
      proof.mayStay([[fill(box(0, 4, 0, 0.1), ...slot)], [fill(box(0, 4, 0.1, 0.2))], [edge(0.05), edge(0.15)]]);
      return proof.fits([[fill([[0, 0], [4, 0], [4, 0.1], ...joint, [0, 0.1]], ...slot)], [fill([[0, 0.1], ...[...joint].reverse(), [4, 0.1], [4, 0.2], [0, 0.2]])], []]);
    };
    expect(after()).toBe(true);
    expect(after(box(0.5, 2.3, 0.04975, 0.05025))).toBe(false);
  });

  it('gives up on two thousand lines on top of each other', () => {
    // Each begins where the others do and ends 0.05 mm farther on, so that no piece is long enough to be refused.
    const lines = (count: number): Point2D[][][] => Array.from({ length: count }, (_, i) => [[{ x: 0, y: 0 }, { x: 0.00005 * (i + 1), y: 0 }]]);
    const few = new LayerProof(lines(20), 1e-4), many = new LayerProof(lines(1999), 1e-4);
    expect(few.fits(lines(20).map(() => []))).toBe(true);
    expect(few.exhausted).toBe(false);
    expect(many.fits(lines(1999).map(() => []))).toBe(false);
    expect(many.exhausted).toBe(true);
  });

  /** 64 long narrow teeth: beside the middle of an edge, 0.3 mm off, the star is over already. */
  const star = (root: number): XY[] => Array.from({ length: 128 }, (_, k): XY => {
    const a = k * Math.PI / 64, r = k % 2 ? root : 0.04;
    return [0.5 + r * Math.cos(a), 0.15 + r * Math.sin(a)];
  });
  const square = box(0.45, 0.55, 0.1, 0.2);
  /** 24 bent teeth. Two of these, one turned by half a tooth, share a disc of 1 mm, but there each outline is within 0.1 mm of the other. */
  const teeth = (phase: number, scale: number): XY[] => {
    const half = Math.PI / 24, ring: XY[] = [];
    const put = (a: number, r: number, reach = 0, turn = 0): void => {
      ring.push([(r * Math.cos(a) + reach * Math.cos(a + turn)) * scale / 1000, (r * Math.sin(a) + reach * Math.sin(a + turn)) * scale / 1000]);
    };
    for (let k = 0; k < 24; k++) {
      const a = phase + 2 * k * half;
      put(a, 0.5); put(a, 0.5, 0.14, half / 4); put(a + half, 2); put(a + 2 * half, 0.5, 0.14, -half / 4);
    }
    return ring;
  };
  /** A ring whose many teeth point inwards, round a square of 0.12 mm. They cut its border into pieces too short to look at. */
  const serrated = (count: number): XY[] => {
    const ring: XY[] = [];
    for (let side = 0; side < 4; side++) {
      const put = (x: number, y: number): void => {
        for (let k = 0; k < side; k++) [x, y] = [-y, x];
        ring.push([x / 1000, y / 1000]);
      };
      for (let k = 0; k <= 2 * count; k++) put(-0.06 + 0.06 * k / count, k % 2 ? -0.24 : -0.08);
      put(0.16, -0.16);
    }
    return ring;
  };
  const tiny = body(box(-6e-5, 6e-5, -6e-5, 6e-5));

  /** `before`: the fills when each layer is closed alone. None means that all of them are new. */
  it.each<[string, Layer[], XY[][][][]]>([
    // No edge crosses another one there: each of the four crossings is a corner. And no edge has its middle in the other bar.
    ['two bars that cross only at corners', [body([[-3, 0], [0, 0], [3, 0], [3, 1], [1, 1], [-3, 1]]), body([[0, -3], [1, -3], [1, 0], [1, 4], [0, 4], [0, 1]])], []],
    ['the same outline twice', [body(box(0, 4, 0, 1)), body(box(0, 4, 0, 1))], []],
    ['a body inside another one', [body(box(0, 4, 0, 1)), body(box(1, 2, 0.3, 0.6))], []],
    ['a wedge of which only the tip is inside', [body(box(0, 1, 0, 1)), body([[-9, 0.4], [0.2, 0.5], [-9, 0.6]])], []],
    ['a star with narrow teeth inside another body', [body(square), body(star(0.004))], [[], [[star(0.004)]]]],
    ['a star with wider teeth', [body(square), body(star(0.008))], [[], [[star(0.008)]]]],
    ['two toothed bodies half a tooth apart', [body(teeth(0, 1)), body(teeth(Math.PI / 24, 1))], []],
    ['the same twice as large', [body(teeth(0, 2)), body(teeth(Math.PI / 24, 2))], []],
    ['a square whose border a serrated ring cuts into very short pieces', [tiny, body(serrated(800))], []],
    ['the same with half as many teeth', [tiny, body(serrated(400))], []],
    ['a body whose edges are all shorter than the weld tolerance', [body(square), body(Array.from({ length: 400 }, (_, k): XY => [0.5 + 0.004 * Math.cos(k * Math.PI / 200), 0.15 + 0.004 * Math.sin(k * Math.PI / 200)]))], []],
    ['the same star twice', [body(star(0.004)), body([...star(0.004)].reverse())], []],
    // The hole was closed by wrong edges, so nothing asks for it. Its outline and the body in it are as before.
    ['a body in a hole that is gone', [body(box(0, 4, 0, 1)), body(box(1, 2, 0.3, 0.6))], [[[box(0, 4, 0, 1), box(0.9, 2.1, 0.2, 0.7)]], [[box(1, 2, 0.3, 0.6)]]]],
  ])('no new fill lies over another layer: %s', (_, layers, before) => {
    for (const turn of [0, 0.3]) {
      const turned = (ring: XY[]): XY[] => ring.map(([x, y]) => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)]);
      const all = layers.map(({ lines, fills }) => ({ lines: lines.map(turned), fills: fills.map((rings) => rings.map(turned)) }));
      const was = before.map((fills) => fills.map((rings) => rings.map(turned)));
      expect(fits(all, { before: was })).toBe(false);
      expect(fits([...all].reverse(), { before: [...was].reverse() })).toBe(false);
      expect(fits(all)).toBe(true); // it was like that before
    }
  });
});
