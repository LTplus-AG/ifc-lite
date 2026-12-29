/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { DrawingPolygon } from '@ifc-lite/drawing-2d';
import { withMaterialLayerFills } from './material-layer-fills';

type Fragment = Pick<DrawingPolygon, 'entityId' | 'modelIndex' | 'materialId' | 'color' | 'sourceColor'>;
const fragment = (materialId: number, alpha = 1): Fragment => ({
  entityId: 42, modelIndex: 0, materialId, color: [0.5, 0.5, 0.5, alpha], sourceColor: [1, 0, 0, 1],
});
const nameOf = (part: Fragment) => part.materialId === 7 ? 'Brick' : 'Insulation';

it('#15259 keeps the first fragment per material, model boundaries and each fragment’s alpha', () => {
  const first = fragment(7);
  const otherModel = { ...fragment(8), modelIndex: 1 };
  const otherWall = { ...fragment(7), entityId: 43 };
  const second = fragment(8);
  const later = fragment(7, 0.25);
  const input = Object.freeze([first, otherModel, second, otherWall, later]);
  const calls: Fragment[] = [];
  const output = withMaterialLayerFills(input, part => {
    calls.push(part);
    return nameOf(part);
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0], first);
  assert.equal(calls[1], second);
  assert.equal(output[1], otherModel);
  assert.equal(output[3], otherWall);
  const brick = [200 / 255, 118 / 255, 90 / 255];
  assert.deepEqual(output[0].color, [...brick, 1]);
  assert.deepEqual(output[2].color, [242 / 255, 216 / 255, 107 / 255, 1]);
  assert.deepEqual(output[4].color, [...brick, 0.25]);
  assert.equal(output[4].sourceColor, later.sourceColor);
  assert.deepEqual(later.color, [0.5, 0.5, 0.5, 0.25]);
});

it('#15259 leaves uncoloured or unassigned fragments alone and still rejects a sparse cut', () => {
  const parts: Fragment[] = [fragment(7), { entityId: 42, modelIndex: 0, materialId: 8 },
    { entityId: 42, modelIndex: 0, color: [0.5, 0.5, 0.5, 1] }, fragment(7)];
  const unexpected = () => assert.fail('no fill conflict');
  assert.equal(withMaterialLayerFills(parts, unexpected), parts);
  const sparse = [fragment(7), fragment(8)];
  sparse.length = 3;
  assert.throws(() => withMaterialLayerFills(sparse, unexpected), TypeError);
});

// All spreads and layer walks here exhaust their iterators. Watch only arrays
// starting with this cut's first fragment, excluding the caller's input.
function countLayerVisits(input: Fragment[], run: () => readonly Fragment[]) {
  const iterate = Array.prototype[Symbol.iterator];
  let visits = 0;
  try {
    Array.prototype[Symbol.iterator] = function (this: unknown[]) {
      if (this !== input && this[0] === input[0]) visits += this.length;
      return iterate.call(this);
    };
    const output = run();
    return { visits, output };
  } finally {
    Array.prototype[Symbol.iterator] = iterate;
  }
}

it('#15259 groups a fragmented wall without repeatedly copying its earlier layers', () => {
  const n = 512;
  const input = Array.from({ length: n }, (_, i) => fragment(7 + i % 2));
  const control = countLayerVisits(input, () => {
    let group: Fragment[] = [];
    for (const part of input) group = [...group, part];
    return group;
  });
  assert.deepEqual(control.output, input);
  assert.equal(control.visits, n * (n - 1) / 2);
  const { output, visits } = countLayerVisits(input, () => withMaterialLayerFills(input, nameOf));
  assert.equal(output.length, n);
  assert.notDeepEqual(output[0].color, output[1].color);
  for (let i = 0; i < n; i++) {
    assert.equal(output[i].materialId, input[i].materialId);
    assert.deepEqual(output[i].color, output[i % 2].color);
  }
  assert.ok(visits <= 4 * n, `visited ${visits} grouped fragments for ${n} polygons`);
});
