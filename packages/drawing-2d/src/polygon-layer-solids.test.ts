/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Made-up layered walls with openings and with whole bodies laid over them, mostly of a material the wall has (#16118).
 * The bodies are known, so the right materials are known at every place. Wherever closing each layer alone is right,
 * the builder has to be right too.
 */

import { describe, it, expect } from 'vitest';
import { LayerProof } from './polygon-layer-proof.js';
import { pointInPolygon } from './polygon-loop-assembly.js';
import { PolygonBuilder } from './polygon-builder.js';
import type { CutSegment, DrawingPolygon, Point2D } from './types.js';

type XY = [number, number];
/** A number for each material, and the cut lines and bodies that have it. The fourth one has no colour. */
interface Part { lines: Array<[number, XY[]]>; bodies: Array<[number, XY[]]> }

const segmentsOf = ({ lines }: Part): CutSegment[] => lines.flatMap(([materialId, line]) => line.slice(1).map(([x, y], k): CutSegment => {
  const a = { x: line[k][0], y: line[k][1] }, b = { x, y };
  const color: CutSegment['color'] = materialId === 4 ? undefined : [materialId / 4, 0, 0, 1];
  return { p0: { ...a, z: 0 }, p1: { ...b, z: 0 }, p0_2d: a, p1_2d: b, entityId: 7, ifcType: 'IfcWall', modelIndex: 0, materialId, color };
}));

/** The materials at a place, in order. */
const drawn = (polygons: DrawingPolygon[], at: Point2D): string => [...new Set(polygons
  .filter(({ polygon: { outer, holes } }) => pointInPolygon(at, outer) && !holes.some((hole) => pointInPolygon(at, hole)))
  .map(({ materialId }) => materialId))].sort().join();
const real = ({ bodies }: Part, at: Point2D): string => [...new Set(bodies
  .filter(([, ring]) => pointInPolygon(at, ring.map(([x, y]) => ({ x, y })))).map(([material]) => material))].sort().join();

/** What closing each layer alone draws: as if the proof never found anything wrong. */
function closedAlone(segments: CutSegment[]): DrawingPolygon[] {
  const { mayStay } = LayerProof.prototype;
  LayerProof.prototype.mayStay = () => true;
  try { return new PolygonBuilder().buildPolygons(segments); } finally { LayerProof.prototype.mayStay = mayStay; }
}

/** How many of these places were right and are not any more, and how many became right. */
function compare(part: Part, places: Point2D[]): { spoiled: number; repaired: number } {
  const segments = segmentsOf(part), before = closedAlone(segments), after = new PolygonBuilder().buildPolygons(segments);
  let spoiled = 0, repaired = 0;
  for (const at of places) {
    const right = real(part, at), was = drawn(before, at) === right, is = drawn(after, at) === right;
    if (was && !is) spoiled++;
    if (!was && is) repaired++;
  }
  return { spoiled, repaired };
}

const box = (x0: number, x1: number, y0: number, y1: number): XY[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const round = (ring: XY[]): XY[] => [...ring, ring[0]];

/**
 * A wall along x. `layers`: thickness and material. `spans`: from where to where it goes, openings in between.
 * `tip`: how far the ends of inner layers stick out to a point. `over`: whole bodies besides.
 */
function wall(layers: XY[], spans: XY[], tip: number, over: Array<[number, XY[]]>): Part {
  const part: Part = { lines: [], bodies: [] };
  let y0 = 0;
  layers.forEach(([thick, material], k) => {
    const y1 = y0 + thick, middle = (y0 + y1) / 2, first = k === 0, last = k === layers.length - 1, t = first || last ? 0 : tip;
    for (const [a, b] of spans) {
      const left: XY[] = t ? [[a, y1], [a - t, middle], [a, y0]] : [[a, y1], [a, y0]], right: XY[] = t ? [[b, y0], [b + t, middle], [b, y1]] : [[b, y0], [b, y1]];
      part.bodies.push([material, [...left, ...right]]);
      // The cut of a layer is open where the next one begins.
      const lines = first ? [[...left, ...right]] : last ? [[...right, ...left]] : [left, right];
      for (const line of lines) part.lines.push([material, line]);
    }
    y0 = y1;
  });
  for (const [material, ring] of over) { part.bodies.push([material, ring]); part.lines.push([material, round(ring)]); }
  return part;
}

/** A wall whose core ends at a real cap of another material at both ends, and a piece of core material over it. */
function capped(thick: [number, number, number], cap: number, piece: XY[]): Part {
  const part = wall([[thick[0], 1], [thick[1], 2], [thick[2], 1]], [[0, 1]], 0, [[2, piece]]), y0 = thick[0], y1 = y0 + thick[1];
  part.lines = part.lines.filter(([material, line]) => material !== 2 || line.length > 2); // the core has no end lines of its own
  for (const [x, out] of [[0, -cap], [1, 1 + cap]]) {
    const ring: XY[] = [[x, y1], [out, y1], [out, y0], [x, y0]];
    part.lines.push([3, ring]);
    part.bodies.push([3, ring]);
  }
  return part;
}
/** 64 teeth so narrow that there is nothing of them left 0.3 mm beside the middle of an edge. */
const star: XY[] = Array.from({ length: 128 }, (_, k) => {
  const a = k * Math.PI / 64, r = k % 2 ? 0.004 : 0.04;
  return [0.5 + r * Math.cos(a), 0.15 + r * Math.sin(a)];
});
/** From `out` beyond the left end to a tip in the core. */
const wedge = (out: number): XY[] => [[-out, 0.11], [0.2, 0.125], [-out, 0.14]];

/** Numbers from 0 to 1, always the same ones for a seed. */
function numbers(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

function madeUp(next: () => number): { part: Part; places: Point2D[] } {
  const below = (n: number): number => Math.floor(next() * n), pick = <T>(from: T[]): T => from[below(from.length)];
  const layers: XY[] = [], edges = [0];
  for (let k = 2 + below(4); k > 0; k--) {
    const last = layers[layers.length - 1]?.[1];
    layers.push([pick([0.02, 0.05, 0.1, 0.2]), pick([1, 2, 3, 4].filter((material) => material !== last))]);
    edges.push(edges[edges.length - 1] + layers[layers.length - 1][0]);
  }
  const spans: XY[] = [];
  let end = 0;
  for (let k = 1 + below(3); k > 0; k--) { const from = end, to = from + pick([0.5, 1, 1.7]); spans.push([from, to]); end = to + pick([0.5, 1]); }
  const high = edges[edges.length - 1], over: Array<[number, XY[]]> = [];
  for (let k = 1 + below(4); k > 0; k--) {
    const layer = below(layers.length), [a, b] = pick(spans), y0 = edges[layer], y1 = edges[layer + 1], gap = pick([0, 0.003, 0.01]);
    // Within a layer, a short one there, past an end, on the end itself, through all layers.
    const ring = pick([box(a + 0.01, b - 0.01, y0 + gap, y1 - gap), box(a + 0.1, a + 0.3, y0 + gap, y1 - gap), box(a + 0.2, b + 0.1, y0 + gap, Math.min(high, y1 + 0.03)),
      box(a - 0.1, a + 0.15, y0, y1), box(a + 0.05, b - 0.05, y0 + 0.004, high - 0.004)]);
    over.push([next() < 0.75 ? layers[layer][1] : 1 + below(4), ring]);
  }
  const part = wall(layers, spans, next() < 0.3 ? 0.03 : 0, over), { lines } = part;
  // In any order, either way round: a cut comes like that.
  for (let k = lines.length - 1; k > 0; k--) { const other = below(k + 1); [lines[k], lines[other]] = [lines[other], lines[k]]; }
  for (const [, line] of lines) if (next() < 0.5) line.reverse();
  return { part, places: Array.from({ length: 40 }, () => ({ x: -0.13 + next() * (end + 0.13), y: next() * high })) };
}

describe('a layered wall with whole bodies over it', () => {
  it('stays right wherever closing each layer alone is right, in 300 made-up walls', () => {
    const next = numbers(1);
    const spoiled: number[] = [];
    let repaired = 0;
    for (let k = 0; k < 300; k++) {
      const { part, places } = madeUp(next), result = compare(part, places);
      if (result.spoiled > 0) spoiled.push(k);
      if (result.repaired > 0) repaired++;
    }
    expect(spoiled).toEqual([]);
    expect(repaired).toBeGreaterThan(5);
  });

  it('stays right where a wedge or a bevelled piece goes through an end cap, in 300 made-up walls', () => {
    const next = numbers(1), pick = <T>(from: T[]): T => from[Math.floor(next() * from.length)];
    const spoiled: number[] = [];
    for (let k = 0; k < 300; k++) {
      const thick: [number, number, number] = [pick([0.05, 0.1]), pick([0.05, 0.1, 0.2]), pick([0.05, 0.1])], out = pick([0.01, 0.1, 0.4]), deep = pick([0.1, 0.2, 0.3]);
      const low = thick[0] + thick[1] * pick([0, 0.1, 0.3]), high = thick[0] + thick[1] * pick([0.4, 0.6, 1]);
      const piece: XY[] = next() < 0.5 ? [[-out, low], [deep, (low + high) / 2], [-out, high]] : [[-out, low], [deep * pick([0.5, 1.5]), low], [deep, high], [-out, high]];
      const places = Array.from({ length: 40 }, () => ({ x: -out + next() * (deep + out), y: thick[0] + next() * thick[1] }));
      if (compare(capped(thick, pick([0.01, 0.02, 0.05]), piece), places).spoiled > 0) spoiled.push(k);
    }
    expect(spoiled).toEqual([]);
  });

  it.each<[string, Part, Point2D]>([
    ['the joined caps are not drawn over a wedge that goes through one', capped([0.1, 0.1, 0.1], 0.02, wedge(0.4)), { x: 0.1, y: 0.125 }],
    ['nor over a star with narrow teeth', capped([0.1, 0.1, 0.1], 0.02, star), { x: 0.5, y: 0.15 }],
    ['nor over a short wedge', capped([0.1, 0.1, 0.1], 0.02, wedge(0.1)), { x: 0.1, y: 0.125 }],
    ['a body in the core does not become a hole of it', wall([[0.05, 1], [0.1, 4], [0.1, 3]], [[0, 1.7]], 0, [[4, box(0.003, 1.697, 0.053, 0.147)]]), { x: 0.8, y: 0.1 }],
    ['nor does one as thick as the core', wall([[0.1, 1], [0.1, 4], [0.2, 3]], [[0, 1.7]], 0, [[4, box(0.1, 0.3, 0.1, 0.2)]]), { x: 0.2, y: 0.15 }],
    ['the outer layers are not drawn over a body in the core', wall([[0.2, 1], [0.05, 2], [0.1, 1]], [[0, 1]], 0.03, [[2, box(0.01, 0.99, 0.21, 0.24)]]), { x: 0.5, y: 0.225 }],
    ['nor over a short one', wall([[0.05, 1], [0.2, 2], [0.05, 3], [0.2, 4]], [[0, 1]], 0.01, [[2, box(0.1, 0.3, 0.05, 0.25)]]), { x: 0.2, y: 0.24 }],
    ['a body of their own material stays where their closing edges run through it', wall([[0.1, 1], [0.2, 2], [0.1, 1]], [[0, 1]], 0.03, [[1, box(0.05, 0.95, 0.104, 0.396)]]), { x: 0.4, y: 0.35 }],
  ])('%s', (_, part, at) => {
    expect(drawn(closedAlone(segmentsOf(part)), at)).toBe(real(part, at)); // right before
    expect(compare(part, [at]).spoiled).toBe(0);
  });

  it('accepted: a right body that the wrong fill of another material lies over in part may be lost', () => {
    // Closed alone, layer 3 runs in a slant over the body in the core. So two materials lie on one place there already.
    const part = wall([[0.02, 1], [0.02, 3], [0.1, 4], [0.2, 3], [0.2, 2]], [[0, 1.7]], 0, [[4, box(0.01, 1.69, 0.05, 0.13)]]);
    part.lines = [[3, [[1.7, 0.14], [1.7, 0.34]]], [3, [[0, 0.04], [0, 0.02]]], [3, [[1.7, 0.02], [1.7, 0.04]]], [3, [[0, 0.34], [0, 0.14]]],
      ...part.lines.filter(([material]) => material !== 3)];
    const segments = segmentsOf(part), places = [0.1, 0.5, 1.5].map((x) => ({ x, y: 0.125 }));
    expect(places.map((at) => real(part, at))).toEqual(['4', '4', '4']);
    expect(places.map((at) => drawn(closedAlone(segments), at))).toEqual(['4', '3,4', '3,4']);
    // The core is closed around the body, which becomes a hole.
    expect(places.map((at) => drawn(new PolygonBuilder().buildPolygons(segments), at))).toEqual(['', '', '']);
  });
});
