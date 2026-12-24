/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inEntityOrder, TransparentDrawOrder } from './transparent-draw-order.js';

const batch = (colorKey: string, expressIds: number[], entryRevision = 0) => ({ colorKey, expressIds, entryRevision });
const key = (b: { colorKey: string; expressIds: readonly number[] }) => `${b.colorKey.replace(/#.*/, '')}/${b.expressIds.join()}`;

describe('the see-through draw order (#14934)', () => {
  it('does not follow the running number of a colour group, only its colour and entities', () => {
    // Two loads of one file: the pages were created in another order, so their numbers differ.
    const one = [batch('red~L10#c0', [4, 1]), batch('red~L10#c1', [9]), batch('blue~L10#c2', [2])];
    const two = [batch('blue~L10#c0', [2]), batch('red~L10#c1', [9]), batch('red~L10#c2', [1, 4])];
    const drawn = (list: ReturnType<typeof batch>[]) => new TransparentDrawOrder().sortBatches([...list], 'batches').map((b) => key({ ...b, expressIds: [...b.expressIds].sort() }));
    assert.deepEqual(drawn(two), drawn(one));
    assert.ok(drawn(one).indexOf('red~L10/1,4') < drawn(one).indexOf('red~L10/9'), 'one colour: the lower entity first');
  });

  it('gives the order of a first frame in every later one, as batches come, go and change', () => {
    const all = Array.from({ length: 40 }, (_, i) => batch(`${i % 7}#c${i}`, [(i * 17) % 40]));
    const kept = new TransparentDrawOrder();
    for (let frame = 0; frame < 12; frame++) {
      if (frame === 6) { all[3]!.expressIds.push(-1); all[3]!.entryRevision++; } // a page took on a mesh: it moves up in its colour
      const visible = all.filter((_, i) => (i + frame) % 5 !== 0);
      assert.deepEqual(kept.sortBatches([...visible], 'batches').map(key), new TransparentDrawOrder().sortBatches([...visible], 'batches').map(key), `frame ${frame}`);
    }
  });

  it('gives the places of the templates and leaves their list alone', () => {
    const templates = [{ firstEntityId: 7, indexCount: 3, instanceCount: 1 }, { firstEntityId: 2, indexCount: 9, instanceCount: 1 }, { firstEntityId: 2, indexCount: 3, instanceCount: 1 }];
    const order = new TransparentDrawOrder(), before = [...templates];
    assert.deepEqual(order.templateOrder(templates), [2, 1, 0]);
    assert.deepEqual(order.templateOrder(templates.slice(0, 2)), [1, 0]);
    assert.deepEqual(templates, before);
  });

  it('sorts meshes by entity, keeps the pieces of an entity in their order and does not touch the given list', () => {
    const meshes = [{ expressId: 3, part: 'a' }, { expressId: 1, part: 'b' }, { expressId: 3, part: 'c' }];
    assert.deepEqual(inEntityOrder(meshes).map((m) => m.part), ['b', 'a', 'c']);
    assert.deepEqual(meshes.map((m) => m.part), ['a', 'b', 'c']);
    const sorted = [{ expressId: 1 }, { expressId: 1 }, { expressId: 2 }];
    assert.equal(inEntityOrder(sorted), sorted);
  });
});
