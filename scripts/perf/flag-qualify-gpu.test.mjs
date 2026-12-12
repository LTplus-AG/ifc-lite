/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DATA_ENTITY_IDS, STEPS } from './flag-qualify-gpu.mjs';
import { ELEMENT_IDS } from './huge-geometry-page.mjs';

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

// Geometry meshes already carry global ids. Keep an independent lookup so a
// different offset or mesh arrival order cannot disguise a changed selection.
async function geometryRun(counts, order, sameName = false, steps = ['hide', 'isolate', 'colour']) {
  const models = new Map(), source = new Map();
  for (const index of order) {
    const meshes = [];
    for (let local = 1; local <= counts[index]; local++) {
      const expressId = source.size + 1;
      source.set(expressId, ['A', 'B'][index] + '#' + local);
      meshes.push({ expressId }, { expressId }); // Two submeshes per entity.
    }
    models.set('uuid-' + models.size, {
      name: sameName || index === 0 ? 'A.ifc' : 'B.ifc',
      geometryResult: { meshes: order[0] === 0 ? meshes.reverse() : meshes },
    });
  }
  const result = {};
  const state = {
    models,
    clearSelection() {},
    showAll() {},
    hideEntities(ids) { result.hidden = ids.map(id => source.get(id)).sort(); },
    isolateEntities(ids) { result.isolated = ids.map(id => source.get(id)).sort(); },
    setSectionPlaneEnabled() {},
    setPendingColorUpdates(updates) {
      result.painted = Object.fromEntries([...updates].map(([id, rgba]) => [source.get(id), rgba]));
    },
    pendingColorUpdates: null,
  };
  const page = {
    evaluate: async (fn, arg) => fn(arg),
    waitForFunction: async (fn) => assert.ok(fn()),
  };
  globalThis.__ifc_lite_viewer_store__ = { getState: () => state };
  try {
    if (counts.length === 1) result.unsorted = ELEMENT_IDS({ fraction: 0.2, limit: 20 });
    for (const id of steps) await STEPS.find(step => step.id === id).run(page);
    return result;
  } finally {
    delete globalThis.__ifc_lite_viewer_store__;
  }
}

for (const counts of [[5, 5], [4, 6]]) {
  test(`geometry-only federation ${counts.join('+')} keeps source membership and RGB across offsets (#13207)`, async () => {
    const first = await geometryRun(counts, [0, 1]);
    assert.deepEqual(first.painted, { 'A#1': [1, 0.1, 0.1, 1], 'B#1': [0.1, 1, 0.1, 1] });
    assert.equal(first.hidden.length, 3);
    assert.equal(first.isolated.length, 1);
    assert.deepEqual(await geometryRun(counts, [1, 0]), first);
  });
}

test('geometry-only sources tied on name keep the same per-source RGB phase (#13207)', async () => {
  const reference = await geometryRun([10, 10], [0, 1], true);
  assert.equal(Object.keys(reference.painted).length, 4);
  assert.deepEqual(await geometryRun([10, 10], [1, 0], true), reference);
});

test('single-model qualification sorts distinct mesh ids while the shared benchmark uses arrival order', async () => {
  const result = await geometryRun([10], [0]);
  assert.deepEqual(result.unsorted, { total: 10, ids: [10, 5] });
  assert.deepEqual(result.painted, { 'A#1': [1, 0.1, 0.1, 1], 'A#6': [0.1, 1, 0.1, 1] });
});

test('rounding per-model geometry shares cannot overflow the sample limit (#13207)', () => {
  const models = new Map(['A', 'B'].map((name, index) => [name, {
    name, geometryResult: { meshes: Array.from({ length: 10 }, (_, i) => ({ expressId: index * 10 + i + 1 })) },
  }]));
  globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ models }) };
  try {
    const sample = DATA_ENTITY_IDS({ fraction: 0.2, limit: 3 });
    assert.equal(sample.total, 20);
    assert.deepEqual(sample.ids, [1, 6, 11]);
    assert.deepEqual(DATA_ENTITY_IDS({ fraction: 0.2, limit: 1 }).ids, [1]);
    models.get('B').name = 'A';
    assert.match(DATA_ENTITY_IDS({ fraction: 0.2, limit: 1 }).error, /indistinguishable/i);
    assert.deepEqual(DATA_ENTITY_IDS({ fraction: 0.2, limit: 3 }).ids, [1, 11]);
    models.get('A').sourceContentHash = 'first';
    models.get('B').sourceContentHash = 'second';
    assert.deepEqual(DATA_ENTITY_IDS({ fraction: 0.2, limit: 1 }).ids, [1]);
  } finally {
    delete globalThis.__ifc_lite_viewer_store__;
  }
});

for (const counts of [[1, 1], [1, 2]]) {
  test(`geometry-only ${counts.join('+')} spends one shared sample per action (#13207)`, async () => {
    const first = await geometryRun(counts, [0, 1]);
    const expected = counts[1] === 1 ? 'A#1' : 'B#1';
    assert.deepEqual(first.hidden, [expected]);
    assert.deepEqual(first.isolated, [expected]);
    assert.deepEqual(first.painted, { [expected]: [1, 0.1, 0.1, 1] });
    assert.deepEqual(await geometryRun(counts, [1, 0]), first);
  });
}

test('an indivisible geometry quota reports an error instead of qualifying an empty action (#13207)', async () => {
  for (const step of ['hide', 'isolate', 'colour']) {
    for (const order of [[0, 1], [1, 0]]) {
      await assert.rejects(geometryRun([1, 1], order, true, [step]), /indistinguishable.*budget/i);
    }
  }
});

test('same-name geometry with distinct counts can spend a one-entity budget (#13207)', async () => {
  const first = await geometryRun([1, 2], [0, 1], true);
  assert.deepEqual(first.hidden, ['B#1']);
  assert.deepEqual(await geometryRun([1, 2], [1, 0], true), first);
});
