/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fixtureModel } from '@/test/store-fixture.js';
import { modelsVisibilityPatch } from './modelSlice.visibility.js';

function federation(ids: string[]) {
  return new Map(ids.map(id => [id, fixtureModel(id)] as const));
}

it('reads a batch of model visibility targets once across the federation (#15259)', () => {
  const ids = Array.from({ length: 128 }, (_, i) => String(i));
  const models = federation(ids);
  const targets = ids.filter((_, i) => i % 2 === 0);
  let reads = 0;
  targets.forEach((id, index) => {
    Object.defineProperty(targets, index, { get() { reads++; return id; } });
  });

  const { models: next } = modelsVisibilityPatch({ models }, targets, false);
  assert.ok(next);
  assert.deepEqual([...next.keys()], ids);
  for (const [index, id] of ids.entries()) {
    const original = models.get(id);
    assert.ok(original);
    assert.equal(original.visible, true);
    if (index % 2 === 0) assert.deepEqual(next.get(id), { ...original, visible: false });
    else assert.equal(next.get(id), original);
  }
  assert.equal(reads, 64);
});

it('preserves duplicate, missing and unchanged targets without writing a redundant map (#15259)', () => {
  const models = federation(['a', 'b', 'c']);
  const ids = ['missing', 'b', 'b'];
  const patch = modelsVisibilityPatch({ models }, ids, false);
  assert.deepEqual(patch, modelsVisibilityPatch({ models }, new Set(ids), false));
  assert.ok(patch.models);
  assert.deepEqual([...patch.models.values()].map(model => model.visible), [true, false, true]);
  assert.deepEqual(modelsVisibilityPatch({ models: patch.models }, ids, false), {});
  assert.deepEqual(modelsVisibilityPatch({ models }, [], false), {});
});

it('snapshots proxied arrays and single-pass iterables once when models are loaded (#15259)', () => {
  const models = federation(['a', 'b', 'c']);

  let proxyIteratorReads = 0;
  const proxied = new Proxy(['a', 'b'], {
    get(target, prop, receiver) {
      if (prop === Symbol.iterator) proxyIteratorReads++;
      return Reflect.get(target, prop, receiver);
    },
  });
  const proxyPatch = modelsVisibilityPatch({ models }, proxied, false);
  assert.equal(proxyIteratorReads, 1);
  assert.ok(proxyPatch.models);
  assert.deepEqual([...proxyPatch.models.values()].map(model => model.visible), [false, false, true]);

  let generatorPasses = 0;
  function* oneShot() {
    generatorPasses++;
    yield 'a';
    yield 'b';
  }
  const genPatch = modelsVisibilityPatch({ models }, oneShot(), false);
  assert.equal(generatorPasses, 1);
  assert.ok(genPatch.models);
  assert.deepEqual([...genPatch.models.values()].map(model => model.visible), [false, false, true]);

  let customPasses = 0;
  const custom = {
    *[Symbol.iterator]() {
      customPasses++;
      yield 'a';
      yield 'b';
    },
  };
  const customPatch = modelsVisibilityPatch({ models }, custom, false);
  assert.equal(customPasses, 1);
  assert.ok(customPatch.models);
  assert.deepEqual([...customPatch.models.values()].map(model => model.visible), [false, false, true]);
});

it('skips iterating targets when no models are loaded (#15259)', () => {
  let passes = 0;
  const targets = {
    *[Symbol.iterator]() {
      passes++;
      yield 'a';
    },
  };
  let proxyReads = 0;
  const proxied = new Proxy(['a'], {
    get(target, prop, receiver) {
      if (prop === Symbol.iterator) proxyReads++;
      return Reflect.get(target, prop, receiver);
    },
  });
  assert.deepEqual(modelsVisibilityPatch({ models: new Map() }, targets, false), {});
  assert.deepEqual(modelsVisibilityPatch({ models: new Map() }, proxied, false), {});
  assert.equal(passes, 0);
  assert.equal(proxyReads, 0);
});
