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
