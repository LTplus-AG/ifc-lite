/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #13914 on the real bindings: the main-thread stream copies its file into wasm
 * once, and a held file never shares the heap with a second stream's copy.
 */

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { processStreamingBytes } from '../../packages/geometry/dist/geometry-wasm-streaming.js';
import { CoordinateHandler } from '../../packages/geometry/dist/coordinate-handler.js';

const BYTES = new Uint8Array(readFileSync(new URL(
  '../../tests/fixtures/synthetic-retained/f-h-affine-finals.ifc', import.meta.url)));

/**
 * `api` as the stream sees it, recording each call. `hidden` calls are missing,
 * as on an older build. `others` record whether they held a file whenever this
 * API took a copy of the input.
 */
function observed(api, { hidden = [], others = [] } = {}) {
  const calls = [];
  const othersHeldAtCopy = [];
  const view = new Proxy(api, {
    get(target, key) {
      if (hidden.includes(key)) return undefined;
      const value = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args) => {
        calls.push(key);
        if (args[0] instanceof Uint8Array) othersHeldAtCopy.push(...others.map((other) => other.hasSourceBytes()));
        return value.apply(target, args);
      };
    },
  });
  return { view, calls, othersHeldAtCopy };
}

const stream = (api) => processStreamingBytes({ getApi: () => api }, new CoordinateHandler(), false, BYTES, 1);

/** Mesh and triangle-index totals, so a fallback must reproduce the geometry, not just the count. */
async function drain(generator, first = []) {
  let indices = 0;
  let total = -1;
  for (const event of first) if (event.type === 'batch') indices += event.meshes.reduce((n, m) => n + m.indices.length, 0);
  for await (const event of generator) {
    if (event.type === 'batch') indices += event.meshes.reduce((n, m) => n + m.indices.length, 0);
    if (event.type === 'complete') total = event.totalMeshes;
  }
  return { total, indices };
}

async function untilFirstBatch(generator) {
  const events = [];
  for (let r = await generator.next(); !r.done; r = await generator.next()) {
    events.push(r.value);
    if (r.value.type === 'batch') return events;
  }
  throw new Error('stream ended before its first batch');
}

const count = (calls, name) => calls.filter((call) => call === name).length;

/** Awaits each test in turn: overlapping streams would hand back each other's files. */
export async function runHeldSourceContracts({ IfcAPI, test }) {
  await test('#13914: one install meshes like the per-call copy; a build without the held pre-pass copies', async () => {
    const api = new IfcAPI();
    try {
      const held = observed(api);
      const heldResult = await drain(stream(held.view));
      const copied = observed(api, { hidden: ['buildPrePassOnceFromSource'] });
      const copiedResult = await drain(stream(copied.view));

      assert.ok(heldResult.total > 1 && heldResult.indices > 0, 'the fixture meshes in several batches');
      assert.deepEqual(heldResult, copiedResult);
      assert.equal(count(held.calls, 'setSourceBytes'), 1);
      assert.equal(count(held.calls, 'buildPrePassOnceFromSource'), 1);
      assert.equal(count(held.calls, 'buildPrePassOnce') + count(held.calls, 'processGeometryBatch'), 0);
      assert.ok(count(held.calls, 'processGeometryBatchFromSource') > 1);
      assert.equal(count(copied.calls, 'setSourceBytes'), 0);
      assert.equal(count(copied.calls, 'processGeometryBatchFromSource'), 0);
      assert.equal(api.hasSourceBytes(), false);
    } finally {
      api.free();
    }
  });

  for (const shared of [true, false]) {
    await test(`#13914: a second stream on ${shared ? 'the same' : 'another'} IfcAPI hands back the suspended stream's file first`, async () => {
      const apiA = new IfcAPI();
      const apiB = shared ? apiA : new IfcAPI();
      try {
        const solo = await drain(stream(apiA));
        const older = observed(apiA);
        const generator = stream(older.view);
        const first = await untilFirstBatch(generator);
        assert.equal(apiA.hasSourceBytes(), true, 'the older stream holds its file while suspended');

        const newer = observed(apiB, { others: [apiA] });
        const newerResult = await drain(stream(newer.view));
        const olderResult = await drain(generator, first);

        assert.ok(newer.othersHeldAtCopy.length > 0 && newer.othersHeldAtCopy.every((h) => !h),
          'no other file was held while the newer stream copied its input');
        assert.equal(count(newer.calls, 'setSourceBytes'), 0, 'overlapping streams copy per call');
        assert.ok(count(older.calls, 'processGeometryBatch') > 0, 'the older stream fell back to the per-call copy');
        assert.deepEqual(newerResult, solo);
        assert.deepEqual(olderResult, solo);
      } finally {
        apiA.free();
        if (apiB !== apiA) apiB.free();
      }
    });
  }
}
