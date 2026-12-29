/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { linkFaces, occupancyTest, roomCandidatesFromFaces } from './room-candidates.js';
import type { Pt } from './room-layout-core.js';

function rectangle(y: number): Pt[] {
  return [[0, y], [4, y], [4, y + 3], [0, y + 3]];
}

function layout(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const inner = rectangle(5 * i);
    return { face: i, interior: [2, 5 * i + 1] as Pt, inner, centre: inner, outer: inner };
  });
}

it('links spaced rooms in face order without validating every ring per face (#15259)', () => {
  const faces = layout(256);
  let reads = 0;
  const spaces = faces.map(({ face, inner }) => ({
    expressId: face + 1,
    get footprint() { reads++; return inner; },
  })).reverse();
  const links = linkFaces(faces, spaces);
  expect([...links]).toEqual(faces.map(({ face }) => [face, { expressId: face + 1, boundary: 'inner' }]));
  expect(reads).toBeLessThan(faces.length * 32);
});

it('rechecks moved occupancy between batches and preserves custom callback order (#15259)', () => {
  const faces = layout(64);
  const rings = faces.slice(0, 32).map(f => rectangle(f.inner[0][1]));
  const occupied = occupancyTest(rings, []);
  const taken = () => roomCandidatesFromFaces(faces, occupied).filter(r => r.taken).map(r => r.face);
  expect(taken()).toEqual(faces.slice(0, 32).map(f => f.face));
  for (const point of rings[0]) point[1] += 5 * 63;
  expect(occupied([2, 1])).toBe(false);
  expect(taken()).toEqual([...faces.slice(1, 32).map(f => f.face), 63]);
  const seen: number[] = [];
  roomCandidatesFromFaces(faces, point => { seen.push(point[1]); return false; });
  expect(seen).toEqual(faces.map(f => 5 * f.face + 1.5));
});

it('retains source order for tied rooms and face order for repeated IDs (#15259)', () => {
  const faces = layout(64);
  const spaces = faces.map(({ inner, face }) => ({ footprint: inner, expressId: face + 100 }));
  const crossed: Pt[] = [[0, 0], [4, 3], [0, 3], [4, 0]];
  spaces.unshift({ footprint: crossed, expressId: 2 }, { footprint: [], expressId: 3 },
    { footprint: rectangle(0), expressId: 5 }, { footprint: rectangle(5), expressId: 5 });
  const linked = linkFaces(faces, spaces);
  expect(linked.get(0)).toEqual({ expressId: 5, boundary: 'inner' });
  expect(linked.get(1)).toEqual({ expressId: 101, boundary: 'inner' });
  expect(linked.size).toBe(64);
});

it('limits occupancy reads while keeping triangle hits and live ring edits (#15259)', () => {
  const faces = layout(256);
  let reads = 0;
  const rings = faces.slice(0, 192).map(({ face }) => {
    const ring = rectangle(5 * face);
    const y = ring[0][1];
    Object.defineProperty(ring[0], 1, { get() { reads++; return y; } });
    return ring;
  });
  const occupied = occupancyTest(rings, [[[0, 1000], [4, 1000], [2, 1003]]]);
  rings[20].length = 0;
  reads = 0;
  const result = roomCandidatesFromFaces(faces, occupied);
  expect(result.map(room => room.taken)).toEqual(faces.map(({ face }) => (face < 192 && face !== 20) || face === 200));
  expect(reads).toBeLessThan(32 * faces.length);
});

it('matches direct ray tests at extremes, shared edges and oversized bands (#15259)', () => {
  const ys = [-1, 0, 3, 5, 8, 318, 320, NaN];
  const faces = layout(64).map((f, i) => ({ ...f, inner: rectangle(ys[i % ys.length] - 1.5) }));
  const groups: Pt[][][] = [
    layout(64).map(f => f.inner),
    Array.from({ length: 64 }, () => rectangle(0)),
    Array.from({ length: 64 }, () => [[0, 1], [1, 1], [2, 1]] as Pt[]),
    [...layout(64).map(f => f.inner), [[0, NaN], [1, 3], [2, 4]]],
  ];
  for (const rings of groups) {
    const occupied = occupancyTest(rings, []);
    const direct = roomCandidatesFromFaces(faces, p => occupied(p));
    expect(roomCandidatesFromFaces(faces, occupied)).toEqual(direct);
  }
});
