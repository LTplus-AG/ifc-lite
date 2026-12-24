/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DrawOrder, type OrderedBatch, type OrderedTemplate } from './draw-order.js';

interface Batch extends OrderedBatch { name: string; expressIds: number[]; entryRevision: number }
const box = (x: number) => ({ min: [x, 0, 0], max: [x + 1, 1, 1] });
const batch = (name: string, colorKey: string, expressIds: number[], more: Partial<Batch> = {}): Batch => ({ name, colorKey, expressIds, entryRevision: 0, ...more });
const template = (name: string, more: Partial<OrderedTemplate>): OrderedTemplate & { name: string } => ({ name, indexCount: 3, instanceCount: 1, bounds: null, ...more });

/** Every order of `items`. */
function orders<T>(items: readonly T[]): T[][] {
  return items.length < 2 ? [[...items]] : items.flatMap((item, i) => orders(items.filter((_, k) => k !== i)).map((rest) => [item, ...rest]));
}

describe('the draw order of a frame (#14934)', () => {
  it('is the same whatever order the batches were created in', () => {
    const expected = ['blue', 'red low', 'red few', 'red left', 'red right', 'red high', 'model 1'];
    for (const given of orders(expected)) {
      // The running number behind the `#` counts creations: it is another one on every load.
      const at = (name: string) => given.indexOf(name);
      const batches = [
        batch('red high', `red#c${at('red high')}`, [2 ** 29 + 9]), // past what a key packed into one number could hold
        batch('red left', `red#c${at('red left')}`, [8, 7, 9], { bounds: box(0) }),
        batch('red right', `red#c${at('red right')}`, [9, 7, 8], { bounds: box(5) }),
        batch('red few', `red#c${at('red few')}`, [7], { bounds: box(9) }),
        batch('red low', `red#c${at('red low')}`, [70, 1]),
        batch('blue', `blue#c${at('blue')}`, [500]),
        batch('model 1', `a#c${at('model 1')}`, [0], { modelIndices: [1] }), // models stay in the order they were opened in
      ].sort((a, b) => at(a.name) - at(b.name));
      assert.deepEqual(new DrawOrder<Batch, OrderedTemplate>().batches(batches).map((b) => b.name), expected);
    }
  });

  it('is the same whatever order the templates were created in, and leaves the given list alone', () => {
    const all = [template('a', { firstEntityId: 1 }), template('b', { firstEntityId: 2, indexCount: 3 }), template('c', { firstEntityId: 2, indexCount: 6 }),
      template('d', { firstEntityId: 2, indexCount: 6, instanceCount: 4 }), template('e', { firstEntityId: 2 ** 31 }), template('f', { modelIndex: 1, firstEntityId: 0 })];
    for (const given of orders(all)) {
      const before = [...given];
      assert.deepEqual(new DrawOrder<Batch, OrderedTemplate>().templates(given), all);
      assert.deepEqual(given, before);
    }
  });

  it('hands out the same list until a batch comes, goes or takes on another mesh', () => {
    const order = new DrawOrder<Batch, OrderedTemplate>(), [a, b, c] = [batch('a', 'red#c0', [5]), batch('b', 'red#c1', [3]), batch('c', 'red#c2', [4])];
    const list = [a!, b!];
    const names = () => order.batches(list).map((entry) => entry.name).join('');
    const first = order.batches(list);
    assert.equal(names(), 'ba');
    assert.equal(order.batches(list), first, 'nothing changed: not sorted again');
    assert.equal(order.batches([...list]), first, 'an equal list in another array');
    list.push(c!); // the scene adds to its list in place
    assert.equal(names(), 'bca');
    a!.expressIds.push(1); a!.entryRevision++;
    assert.equal(names(), 'abc');
    list.splice(1, 1);
    assert.equal(names(), 'ac');
    list.length = 0;
    assert.equal(order.batches(list).length, 0, 'a closed model is let go of with the next frame');
  });

  it('draws a batch as often as it is listed', () => {
    const a = batch('a', 'red#c0', [5]), b = batch('b', 'red#c1', [3]);
    assert.deepEqual(new DrawOrder<Batch, OrderedTemplate>().batches([a, b, a]).map((entry) => entry.name), ['b', 'a', 'a']);
  });

  it('places a mixed-model batch the same whatever order its models arrived in', () => {
    // Group A mixes model 0 and model 1; group B holds model 0. Reading modelIndices[0] flipped A behind B when model 1 arrived first.
    const aZeroFirst = batch('a', 'a#c0', [10, 20], { modelIndices: [0, 1] });
    const aOneFirst = batch('a', 'a#c1', [20, 10], { modelIndices: [1, 0] });
    const b = batch('b', 'b#c2', [30], { modelIndices: [0] });
    for (const a of [aZeroFirst, aOneFirst]) {
      for (const given of [[a, b], [b, a]]) {
        assert.deepEqual(new DrawOrder<Batch, OrderedTemplate>().batches(given).map((entry) => entry.name), ['a', 'b']);
      }
    }
    // Same group, bounds, entity ids and model set, differing only in how (model, expressId) pairs up:
    // A pairs (0,10)+(1,20), B pairs (0,20)+(1,10). Both batch orders and piece permutations must agree.
    const aPairs = [
      batch('A', 'grey#A', [10, 20], { bounds: box(0), modelIndices: [0, 1] }),
      batch('A', 'grey#A', [20, 10], { bounds: box(0), modelIndices: [1, 0] }),
    ];
    const bPairs = [
      batch('B', 'grey#B', [10, 20], { bounds: box(0), modelIndices: [1, 0] }),
      batch('B', 'grey#B', [20, 10], { bounds: box(0), modelIndices: [0, 1] }),
    ];
    for (const a of aPairs) {
      for (const b of bPairs) {
        assert.deepEqual(new DrawOrder<Batch, OrderedTemplate>().batches([a, b]).map((entry) => entry.name), ['A', 'B']);
        assert.deepEqual(new DrawOrder<Batch, OrderedTemplate>().batches([b, a]).map((entry) => entry.name), ['A', 'B']);
      }
    }
  });
});
