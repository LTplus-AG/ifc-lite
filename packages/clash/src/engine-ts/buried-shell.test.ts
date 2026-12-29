/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { fromPositions } from '../math/aabb.js';
import type { ClashElement, ClashRule, Vec3 } from '../types.js';
import { testPair } from './narrow.js';
import { findBuriedShellBounds } from './shells.js';
import { TriMesh } from './tri-mesh.js';

const BOX_INDICES = new Uint32Array([
  0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 5, 1, 0, 4, 5, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4,
  1, 5, 6, 1, 6, 2,
]);

const L_POSITIONS = new Float32Array([
  0, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0, 1, 2, 0, 0, 2, 0,
  0, 0, 1, 2, 0, 1, 2, 1, 1, 1, 1, 1, 1, 2, 1, 0, 2, 1,
]);
const L_INDICES = new Uint32Array([
  0, 2, 1, 0, 3, 2, 0, 4, 3, 0, 5, 4, 6, 7, 8, 6, 8, 9, 6, 9, 10, 6, 10, 11,
  0, 1, 7, 0, 7, 6, 1, 2, 8, 1, 8, 7, 2, 3, 9, 2, 9, 8, 3, 4, 10, 3, 10, 9, 4, 5, 11, 4, 11,
  10, 5, 0, 6, 5, 6, 11,
]);

const HARD_RULE: ClashRule = { id: 'r', name: 'r', a: '*', mode: 'hard' };

function boxPositions(c: Vec3, h: Vec3): number[] {
  const out: number[] = [];
  for (const [sx, sy, sz] of [
    [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
  ]) {
    out.push(c[0] + sx * h[0], c[1] + sy * h[1], c[2] + sz * h[2]);
  }
  return out;
}

function makeElement(key: string, positions: Float32Array, indices: Uint32Array): ClashElement {
  return { key, ref: 0, model: 'm', tag: key, bounds: fromPositions(positions), positions, indices };
}

function multiBoxElement(key: string, boxes: Array<[Vec3, Vec3]>): ClashElement {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let b = 0; b < boxes.length; b += 1) {
    const [c, h] = boxes[b];
    const base = b * 8;
    pos.push(...boxPositions(c, h));
    for (const i of BOX_INDICES) idx.push(i + base);
  }
  return makeElement(key, new Float32Array(pos), new Uint32Array(idx));
}

function toFlatShaded(el: ClashElement): ClashElement {
  const flatPos = new Float32Array(el.indices.length * 3);
  const flatIdx = new Uint32Array(el.indices.length);
  for (let k = 0; k < el.indices.length; k += 1) {
    const vi = el.indices[k] * 3;
    flatPos[k * 3] = el.positions[vi];
    flatPos[k * 3 + 1] = el.positions[vi + 1];
    flatPos[k * 3 + 2] = el.positions[vi + 2];
    flatIdx[k] = k;
  }
  return makeElement(el.key, flatPos, flatIdx);
}

describe('per-shell buried solid detection (#15596)', () => {
  it('detects a hard clash when one shell is buried in host B and a sibling shell extends outside B AABB', () => {
    const hostB = multiBoxElement('B', [[[2, 2, 2], [2, 2, 2]]]);
    const multiA = multiBoxElement('A', [
      [[1.5, 1.5, 1.5], [0.5, 0.5, 0.5]], // [1,2]^3 buried in [0,4]^3
      [[6.5, 1.5, 1.5], [0.5, 0.5, 0.5]], // [6,7]x[1,2]^2 outside [0,4]^3
    ]);

    const resAB = testPair(multiA, new TriMesh(multiA.positions, multiA.indices), hostB, new TriMesh(hostB.positions, hostB.indices), HARD_RULE, 0.001);
    expect(resAB).not.toBeNull();
    expect(resAB?.status).toBe('hard');
    expect(resAB?.distanceKind).toBe('estimate');
    expect(resAB?.distance).toBeCloseTo(-1.0, 6);
    expect(resAB?.point).toEqual([1.5, 1.5, 1.5]);
    expect(resAB?.bounds).toEqual({ min: [1, 1, 1], max: [2, 2, 2] });

    // Symmetric order: host first, multi-shell element second
    const resBA = testPair(hostB, new TriMesh(hostB.positions, hostB.indices), multiA, new TriMesh(multiA.positions, multiA.indices), HARD_RULE, 0.001);
    expect(resBA).not.toBeNull();
    expect(resBA?.status).toBe('hard');
    expect(resBA?.distance).toBeCloseTo(-1.0, 6);
    expect(resBA?.point).toEqual([1.5, 1.5, 1.5]);
    expect(resBA?.bounds).toEqual({ min: [1, 1, 1], max: [2, 2, 2] });
  });

  it('detects a buried shell even when faces use unshared flat-shaded vertices', () => {
    const hostB = multiBoxElement('B', [[[2, 2, 2], [2, 2, 2]]]);
    const flatA = toFlatShaded(multiBoxElement('A-flat', [
      [[1.5, 1.5, 1.5], [0.5, 0.5, 0.5]],
      [[6.5, 1.5, 1.5], [0.5, 0.5, 0.5]],
    ]));

    const res = testPair(flatA, new TriMesh(flatA.positions, flatA.indices), hostB, new TriMesh(hostB.positions, hostB.indices), HARD_RULE, 0.001);
    expect(res?.status).toBe('hard');
    expect(res?.point).toEqual([1.5, 1.5, 1.5]);
    expect(res?.bounds).toEqual({ min: [1, 1, 1], max: [2, 2, 2] });
  });

  it('does not false-positive when a contained shell sits inside a concave notch alongside an outside sibling', () => {
    const lHost = makeElement('L', L_POSITIONS, L_INDICES);
    const notchAndFar = multiBoxElement('N', [
      [[1.5, 1.5, 0.5], [0.3, 0.3, 0.3]],
      [[4.5, 0.5, 0.5], [0.3, 0.3, 0.3]],
    ]);

    const res = testPair(lHost, new TriMesh(lHost.positions, lHost.indices), notchAndFar, new TriMesh(notchAndFar.positions, notchAndFar.indices), HARD_RULE, 0.001);
    expect(res).toBeNull();
  });

  it('does not false-positive when a solid exactly fills a hollow host cavity in either element order', () => {
    // Hollow host H = outer [0,10]^3 with inner cavity shell [3,6]^3.
    const hollowH = multiBoxElement('H', [
      [[5, 5, 5], [5, 5, 5]],
      [[4.5, 4.5, 4.5], [1.5, 1.5, 1.5]],
    ]);
    const plugOnly = multiBoxElement('P', [[[4.5, 4.5, 4.5], [1.5, 1.5, 1.5]]]);
    const plugAndFar = multiBoxElement('PF', [
      [[4.5, 4.5, 4.5], [1.5, 1.5, 1.5]],
      [[12.5, 4.5, 4.5], [0.5, 0.5, 0.5]],
    ]);

    for (const candidate of [plugOnly, plugAndFar]) {
      const hm = new TriMesh(hollowH.positions, hollowH.indices);
      const cm = new TriMesh(candidate.positions, candidate.indices);
      expect(testPair(hollowH, hm, candidate, cm, HARD_RULE, 0.001)).toBeNull();
      expect(testPair(candidate, cm, hollowH, hm, HARD_RULE, 0.001)).toBeNull();
    }
  });

  it('unions bounds when multiple disconnected shells are buried alongside an outside sibling', () => {
    const hostB = multiBoxElement('B', [[[2, 2, 2], [2, 2, 2]]]);
    const multiA = multiBoxElement('A-two-buried', [
      [[1, 1, 1], [0.25, 0.25, 0.25]],
      [[3, 3, 3], [0.25, 0.25, 0.25]],
      [[6.5, 1.5, 1.5], [0.5, 0.5, 0.5]],
    ]);

    const res = testPair(multiA, new TriMesh(multiA.positions, multiA.indices), hostB, new TriMesh(hostB.positions, hostB.indices), HARD_RULE, 0.001);
    expect(res?.status).toBe('hard');
    expect(res?.bounds).toEqual({ min: [0.75, 0.75, 0.75], max: [3.25, 3.25, 3.25] });
  });

  it('splits a one-shell mesh once and answers later checks without reading it', () => {
    const host = multiBoxElement('B', [[[2, 2, 2], [2, 2, 2]]]);
    const hostMesh = new TriMesh(host.positions, host.indices);
    // Partly in the host box, so the first check has to split the mesh.
    const box = multiBoxElement('S', [[[4, 2, 2], [0.5, 0.5, 0.5]]]);
    const boxMesh = new TriMesh(box.positions, box.indices);
    const triangleReads = vi.spyOn(boxMesh, 'triIndices');
    const vertexReads = vi.spyOn(boxMesh, 'vertex');
    const check = () => findBuriedShellBounds(boxMesh, hostMesh, host.bounds, box.bounds, host.bounds);

    expect(check()).toBeNull();
    expect(triangleReads).toHaveBeenCalledTimes(boxMesh.count);

    triangleReads.mockClear();
    vertexReads.mockClear();
    expect(check()).toBeNull();
    expect(triangleReads).not.toHaveBeenCalled();
    expect(vertexReads).not.toHaveBeenCalled();
  });

  it('gives the same buried bounds on a repeat check, even after the caller changed the first result', () => {
    const host = multiBoxElement('B', [[[2, 2, 2], [2, 2, 2]]]);
    const hostMesh = new TriMesh(host.positions, host.indices);
    const multi = multiBoxElement('A', [
      [[1.5, 1.5, 1.5], [0.5, 0.5, 0.5]],
      [[6.5, 1.5, 1.5], [0.5, 0.5, 0.5]],
    ]);
    const multiMesh = new TriMesh(multi.positions, multi.indices);
    const check = () => findBuriedShellBounds(multiMesh, hostMesh, host.bounds, multi.bounds, host.bounds);

    const first = check();
    expect(first).toEqual({ min: [1, 1, 1], max: [2, 2, 2] });
    if (first !== null) first.min[0] = -99;
    expect(check()).toEqual({ min: [1, 1, 1], max: [2, 2, 2] });
  });
});
