/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14787: each rule by itself. What follows from them is tested where it is used: a waiting turn, and picked align points. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { modelNamed } from '@/test/reopened-model-control';
import { firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '@/test/reopened-model-fixture';
import { fixtureModel } from '@/test/store-fixture';
import { sameOpening, sameShapes } from './same-opening';

before(installBrowser);
after(restoreBrowser);

const anotherStore = () => ({ ifcDataStore: fixtureModel('new').ifcDataStore });
const file = () => new File(['x'], 'x.ifc');

it('a model that is not there is no opening', () => {
  const model = fixtureModel('m');
  assert.deepEqual([sameOpening(model, undefined), sameOpening(undefined, model), sameOpening(undefined, undefined)], [false, false, false]);
});

it('the same store is the same opening, whatever else is written on the model', () => {
  const model = fixtureModel('m');
  assert.ok(sameOpening(model, { ...model, loadedAt: model.loadedAt + 1, sourceFile: file() }));
});

it('a model that keeps its shapes stored is another opening with another store, one in memory is not', async () => {
  await firstOpening();
  const inMemory = modelNamed(MODEL);
  assert.ok(sameOpening(inMemory, { ...inMemory, ...anotherStore() }));
  await reopen();
  const stored = modelNamed(MODEL);
  assert.ok(!sameOpening(stored, { ...stored, ...anotherStore() }));
});

it('for another store the source decides', () => {
  const processedModel = { sha256: 'a'.repeat(64), bytes: 1 };
  const model = { ...fixtureModel('m'), sourceFile: file(), processedModel };
  assert.ok(sameOpening(model, { ...model, ...anotherStore() }));
  assert.ok(sameOpening({ ...model, ifcDataStore: null }, model), 'its properties arrived');
  for (const patch of [{ loadedAt: model.loadedAt + 1 }, { sourceFile: file() }, { processedModel: { ...processedModel, sha256: 'b'.repeat(64) } },
    { processedModel: { ...processedModel, serverUrl: 'https://example.test' } }]) {
    assert.ok(!sameOpening(model, { ...model, ...anotherStore(), ...patch }), Object.keys(patch).join());
    assert.ok(!sameOpening({ ...model, ifcDataStore: null }, { ...model, ifcDataStore: null, ...patch }), Object.keys(patch).join());
  }
});

it('shapes a room changed are not the same, although the opening is', () => {
  const model = fixtureModel('m'), changed = { ...model, roomShapesRevision: 1 };
  assert.deepEqual([sameShapes(model, model), sameOpening(model, changed), sameShapes(model, changed), sameShapes(model, undefined)], [true, true, false, false]);
});
