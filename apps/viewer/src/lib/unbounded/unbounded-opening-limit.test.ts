/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { limitOpenings, productBoxes, type PlacedMeshes } from './unbounded-opening-limit.js';

const LIMITS = { unchecked: 1, touching: 3, work: 1_000 };

/** One page with one triangle per product, spanning x0..x1 and the unit square. */
function triangles(spans: ReadonlyArray<readonly [id: number, x0: number, x1: number]>): PlacedMeshes {
  const vertices = new Uint8Array(spans.length * 60), view = new DataView(vertices.buffer);
  spans.forEach(([, x0, x1], slot) => [[x0, 0, 0], [x1, 1, 0], [x1, 0, 1]].forEach((p, k) => {
    p.forEach((v, axis) => view.setFloat32(slot * 60 + k * 20 + axis * 4, v, true));
    view.setUint32(slot * 60 + k * 20 + 16, slot, true);
  }));
  return {
    opaquePages: [{ vertexCount: spans.length * 3, vertices, indices: Uint16Array.from({ length: spans.length * 3 }, (_, i) => i) }],
    transparentPages: [], productIds: Uint32Array.from(spans, s => s[0]), prototypes: [], instancedGroups: [],
  };
}

function voids(part: number, openings: number[], own: number[] = []) {
  return {
    keys: Uint32Array.of(part), counts: Uint32Array.of(openings.length), values: Uint32Array.from(openings),
    own: new Map([[part, own]]),
  };
}

describe('openings a part inherits (#14136)', () => {
  it('does not mesh anything for a part with few openings', () => {
    const input = voids(1, [10, 11], [10]);
    const got = limitOpenings(input, () => assert.fail('no box is needed'), LIMITS);
    assert.deepEqual([got.values, got.uncut], [input.values, []]);
  });

  it('counts what overlaps, only touches or has no box, and then keeps every opening', () => {
    const spans = [[1, 0, 1], [10, 0.5, 0.6], [11, 1, 1.5], [12, 3, 4], [13, 5, 6]] as const;
    const mesh = () => productBoxes(triangles(spans)), openings = [10, 11, 12, 13, 14];
    const cut = limitOpenings(voids(1, openings), mesh, LIMITS);
    assert.deepEqual([[...cut.values], [...cut.counts], cut.uncut], [openings, [5], []], 'three count');
    assert.deepEqual(limitOpenings(voids(1, openings), mesh, { ...LIMITS, touching: 2 }).uncut, [1]);
  });

  it('drops all inherited openings and keeps the own one beyond either limit', () => {
    const spans = [1, 10, 11, 12, 13, 14].map(id => [id, 0, 1] as const);
    const many = limitOpenings(voids(1, [10, 11, 12, 13, 14], [12]), () => productBoxes(triangles(spans)), LIMITS);
    assert.deepEqual([[...many.values], [...many.counts], many.uncut], [[12], [1], [1]]);
    const costly = limitOpenings(voids(1, [10, 11]), () => productBoxes(triangles(spans)), { ...LIMITS, work: 1 });
    assert.deepEqual([[...costly.values], costly.uncut], [[], [1]]);
  });

  it('leaves a part uncut when its size is not known, and ignores a part without geometry', () => {
    const instances = new Uint8Array(56);
    new DataView(instances.buffer).setUint32(52, 1, true);
    const openings = [[10, 0, 1], [11, 0, 1]] as const;
    const unknown = { ...triangles(openings), instancedGroups: [{ repMapId: 3, hashLo: 1, hashHi: 2, instances }] };
    assert.deepEqual(limitOpenings(voids(1, [10, 11]), () => productBoxes(unknown), LIMITS).uncut, [1]);
    const none = limitOpenings(voids(1, [10, 11, 12, 13]), () => productBoxes(triangles(openings)), LIMITS);
    assert.deepEqual([[...none.values], none.uncut], [[10, 11, 12, 13], []]);
  });

  it('places instances with their transform and counts their triangles', () => {
    const vertices = new Uint8Array(48), corners = new DataView(vertices.buffer);
    [[0, 0, 0], [1, 0, 0], [0, 2, 0]].forEach((p, k) => p.forEach((v, axis) => corners.setFloat32(k * 16 + axis * 4, v, true)));
    const instances = new Uint8Array(56), view = new DataView(instances.buffer);
    [1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30].forEach((v, i) => view.setFloat32(i * 4, v, true));
    view.setUint32(52, 7, true);
    const key = { hashLo: 1, hashHi: 2 };
    const second = instances.slice();
    new DataView(second.buffer).setUint32(52, 8, true);
    const boxes = productBoxes({
      opaquePages: [], transparentPages: [], productIds: new Uint32Array(),
      prototypes: [{ ...key, repMapId: 3, vertices, indices: Uint32Array.of(0, 1, 2), localBounds: new Float32Array(6) }],
      instancedGroups: [{ ...key, repMapId: 3, instances }, { ...key, repMapId: 4, instances: second }],
    });
    assert.deepEqual(boxes.get(7), [10, 20, 30, 11, 22, 30, 1]);
    assert.deepEqual(boxes.get(8), boxes.get(7), 'a second map with the same content shares the prototype');
  });
});
