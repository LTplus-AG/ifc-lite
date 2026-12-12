/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STEPS } from './flag-qualify-gpu.mjs';

// #13207: each arm opens a new browser. Compare the actual override assigned
// to each source entity, independent of UUID, insertion order and global id.
async function colours(order, uuids, sameName = false) {
  const models = new Map();
  const source = new Map();
  for (const index of order) {
    const expressId = Uint32Array.from({ length: 100 }, (_, i) => 100 - i);
    models.set(uuids[index], {
      idOffset: models.size * 1_000_000,
      name: sameName ? 'building.ifc' : ['building-architecture.ifc', 'building-architecture-rev-b.ifc'][index],
      ifcDataStore: { entities: { count: expressId.length, expressId } },
    });
  }
  let painted;
  const state = {
    models,
    toGlobalId(modelId, id) {
      const globalId = source.size + 1;
      source.set(globalId, [uuids.indexOf(modelId), id]);
      return globalId;
    },
    setSectionPlaneEnabled() {},
    setPendingColorUpdates(updates) {
      painted = Object.fromEntries([...updates].map(([id, rgb]) => [source.get(id).join('#'), rgb]));
    },
    pendingColorUpdates: null,
  };
  const page = {
    evaluate: async (fn, arg) => fn(arg),
    waitForFunction: async (fn) => assert.ok(fn()),
  };
  globalThis.__ifc_lite_viewer_store__ = { getState: () => state };
  try {
    await STEPS.find(({ id }) => id === 'colour').run(page);
    return painted;
  } finally {
    delete globalThis.__ifc_lite_viewer_store__;
  }
}

test('federation colour overrides survive a different UUID and load order (#13207)', async () => {
  const reference = await colours([0, 1], ['a', 'b']);
  assert.equal(Object.keys(reference).length, 40);
  assert.equal(new Set(Object.values(reference).map(String)).size, 3);
  assert.deepEqual(await colours([0, 1], ['z', 'c']), reference);
  assert.deepEqual(await colours([1, 0], ['x', 'y']), reference);
});

test('same-name models without fingerprints keep their colours when offsets swap (#13207)', async () => {
  const reference = await colours([0, 1], ['a', 'b'], true);
  assert.equal(Object.keys(reference).length, 40);
  assert.deepEqual(await colours([1, 0], ['a', 'b'], true), reference);
});
