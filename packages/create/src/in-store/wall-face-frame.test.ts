/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { resolveHostAnchor } from './resolve-host.js';
import { meshWallSession, prismMesh } from './mesh-wall-fixture.oracle.js';
import { wallFaceFrame } from './wall-face-frame.js';

const angles = [...new Set([
  ...Array.from({ length: 72 }, (_, i) => i * 5),
  ...Array.from({ length: 91 }, (_, i) => i),
  0.3, 44.99, 89.97, 179.6, 359,
])];
const size = { Width: 0.9, Height: 2 };
type Point = [number, number];

it('follows the picked leg through a full turn in metres and millimetres (#15254)', async () => {
  const { store } = await meshWallSession('tri', prismMesh([[0, 0], [6, 0], [6, .2], [0, .2]], 0, 3, 'tri'));
  const anchor = resolveHostAnchor(store, 1222);
  for (const degrees of angles) for (const scale of [1, 1000]) for (const depth of [.08, .36]) {
    const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const shift = scale === 1 ? 0.002 : 5_000_000;
    const xy = (x: number, y: number): Point => [shift + x * c - y * s, x * s + y * c];
    const ring = [[0, 0], [6, 0], [6, depth], [depth, depth], [depth, 4], [0, 4]]
      .map(([x, y]): Point => { const [u, v] = xy(x, y); return [u * scale, v * scale]; });
    const host = { ...anchor, lengthUnitScale: 1 / scale, wallMesh: { rings: [ring], meshes: [] } };
    const frame = wallFaceFrame(host, { ...size, WallFace: { point: xy(3, 0), normal: [s, -c] } });
    if (!frame || frame === 'outside') throw new Error('No frame at ' + degrees);
    expect(Math.abs(frame.axis[0] * c + frame.axis[1] * s)).toBeCloseTo(1, 8);
    expect(frame.thickness / scale).toBeCloseTo(depth, 7);
    const centre = xy(3, depth / 2);
    for (const i of [0, 1]) expect(frame.centre[i] / scale).toBeCloseTo(centre[i], 7);
  }
});

it('cuts across a lean and a change of thickness from sill to head (#15254)', async () => {
  const mesh = prismMesh([[0, 0], [6, 0], [6, .2], [0, .2]], 0, 3, 'tri');
  for (const p of mesh.coords) if (p[2] > 0) p[1] += p[1] ? .3 : .15;
  const { store } = await meshWallSession('tri', mesh);
  const host = resolveHostAnchor(store, 1222);
  const frame = wallFaceFrame(host, { ...size, Sill: .5, WallFace: { point: [3, .1] } });
  if (!frame || frame === 'outside') throw new Error('Missing section');
  expect(frame.thickness).toBeCloseTo(.45 - .025, 7);
  expect(frame.centre[1]).toBeCloseTo((.45 + .025) / 2, 7);
});

it('chooses the near return of a U and follows the tangent on a curved mesh (#15254)', async () => {
  const u: Point[] = [[0, 0], [6, 0], [6, .2], [.2, .2], [.2, 3], [6, 3], [6, 3.2], [0, 3.2]];
  const { store } = await meshWallSession('poly', prismMesh(u, 0, 3, 'poly'));
  const host = resolveHostAnchor(store, 1222);
  expect(wallFaceFrame(host, { ...size, WallFace: { point: [4, 3] } })).toMatchObject({ centre: [4, 3.1] });
  const arc = (r: number) => Array.from({ length: 61 }, (_, i): Point => {
    const a = i * Math.PI / 90;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const curved = await meshWallSession('poly', prismMesh([...arc(5), ...arc(4.8).reverse()], 0, 3, 'poly'));
  const frame = wallFaceFrame(resolveHostAnchor(curved.store, 1222), { ...size, WallFace: { point: arc(5)[30] } });
  if (!frame || frame === 'outside') throw new Error('Missing curved section');
  expect(frame.axis[0]).toBeCloseTo(Math.sqrt(3) / 2, 7);
  expect(frame.axis[1]).toBeCloseTo(-.5, 7);
  expect(frame.thickness).toBeGreaterThan(.22);
  expect(frame.thickness).toBeLessThan(.23);
});

it('a small opening in the mesh between sample heights blocks only its own span (#15254)', async () => {
  const c = Math.cos(.43), s = Math.sin(.43);
  const xy = (x: number, y: number): Point => [x * c - y * s, x * s + y * c];
  const mesh = prismMesh([xy(0, 0), xy(6, 0), xy(6, .2), xy(0, .2)], 0, 3, 'poly');
  for (const y of [0, .2]) for (const [x, z] of [[2, .35], [3, .35], [3, .7], [2, .7]]) {
    mesh.coords.push([...xy(x, y), z]);
  }
  mesh.voidsByFace = new Map([[2, [[12, 11, 10, 9]]], [4, [[13, 14, 15, 16]]]]);
  mesh.faces.push([9, 10, 14, 13], [10, 11, 15, 14], [11, 12, 16, 15], [12, 9, 13, 16]);
  const { store } = await meshWallSession('poly', mesh);
  const host = resolveHostAnchor(store, 1222);
  const frame = (x: number, Sill: number) => wallFaceFrame(host, { ...size, Sill, WallFace: { point: xy(x, 0) } });
  expect(frame(2.5, 0)).toBe('outside');
  expect(frame(2.5, .8)).toMatchObject({ offset: 2.5 });
  expect(frame(4, 0)).toMatchObject({ offset: 4 });
});

it('distinguishes either face of a square mesh at the same corner (#15254)', async () => {
  const { store } = await meshWallSession('tri', prismMesh([[0, 0], [1, 0], [1, 1], [0, 1]], 0, 3, 'tri'));
  const host = resolveHostAnchor(store, 1222);
  const frame = (normal: Point) => wallFaceFrame(host, { ...size, Offset: .5, WallFace: { point: [0, 0], normal } });
  expect(frame([-1, 0])).toMatchObject({ centre: [.5, .5], thickness: 1 });
  expect(frame([0, -1])).toBeNull(); // The usual X-aligned builder.
});
