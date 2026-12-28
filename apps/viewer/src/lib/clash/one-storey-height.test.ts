/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { FederatedModel } from '@/store';
import { sameShapes } from './one-storey-height';

const empty = { ifcDataStore: null, geometryResult: null, idOffset: 0, maxExpressId: 5 } as unknown as FederatedModel;
const models = (id: string, change: object = {}) => new Map([[id, { ...empty, ...change } as FederatedModel]]);

it('#14803 a model that is only hidden, collapsed or renamed keeps its shapes', () => {
  for (const change of [{ visible: false }, { collapsed: true }, { name: 'New name' }]) assert.equal(sameShapes(models('A'), models('A', change)), true);
});

it('#14803 other data, shapes or ids are a change', () => {
  for (const change of [{ ifcDataStore: {} }, { geometryResult: {} }, { idOffset: 9 }, { maxExpressId: 9 }]) {
    assert.equal(sameShapes(models('A'), models('A', change)), false, Object.keys(change)[0]);
  }
});

it('#14803 a model without data that gives way to another one is a change', () => {
  assert.equal(sameShapes(models('A'), models('B')), false);
  assert.equal(sameShapes(models('A', { ifcDataStore: undefined }), models('B')), false);
});
