/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12218 review: a primary that hits a resource limit hands its file to a
 * lower-detail retry before its own `finally` releases its geometry
 * processor, and its main-thread parse can hold that processor longer. When
 * the retry fails too, the replaced scene must not come back until every
 * attempt's processor is freed. Real WASM engine and parser; only the
 * geometry stream (stalled) and the first parse (held) are steered.
 */

import { it, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { hook, skip, blankFile } from '@/test/blank-ifc-loader-harness.js';
import { isModelLoadPending } from './modelLoadCanceller.js';

afterEach(() => { mock.restoreAll(); });

const tick = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

it('a failed resource retry reopens the replaced scene only once the first attempt freed its processor', { skip }, async () => {
  assert.ok(hook);
  await act(async () => hook!.loadFile(new File([buildTriangleGlb(7)], 'open.glb'), { kind: 'primary', modelId: 'open' }));
  assert.equal(useViewerStore.getState().models.get('open')?.loadState ?? 'complete', 'complete');

  // Both attempts stall: a resource limit, so the first hands off to a lower-detail retry.
  mock.method(GeometryProcessor.prototype, 'processAdaptive', () => ({
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.reject(new Error('Geometry stream stalled after 40000ms. Last rendered meshes: 0.')),
      return: async () => ({ done: true, value: undefined }),
    }),
  }));
  const events: string[] = [];
  const dispose = GeometryProcessor.prototype.dispose;
  mock.method(GeometryProcessor.prototype, 'dispose', function (this: GeometryProcessor) { events.push('free'); return dispose.call(this); });
  // The first attempt's main-thread parse holds its processor until released.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const parse = IfcParser.prototype.parseColumnar;
  let parses = 0;
  mock.method(IfcParser.prototype, 'parseColumnar', async function (this: IfcParser, ...args: Parameters<typeof parse>) {
    if (parses++ === 0) await held;
    return parse.apply(this, args);
  });
  const unsubscribe = useViewerStore.subscribe((state, before) => {
    if (state.models.has('open') && !before.models.has('open')) events.push('reopen');
  });
  try {
    await act(async () => hook!.loadFile(blankFile('METRE'), { kind: 'primary', modelId: 'replacement' }));
    await tick(100);
    assert.ok(parses >= 1, 'the first attempt scheduled its main-thread parse');
    assert.equal(useViewerStore.getState().models.has('open'), false, 'no reopen while the first processor is still held');

    release();
    for (let i = 0; i < 100 && !useViewerStore.getState().models.has('open'); i++) await tick(10);
    for (let i = 0; i < 100 && isModelLoadPending(); i++) await tick(10);
    const reopened = useViewerStore.getState().models.get('open');
    assert.ok(reopened, 'the scene comes back and stays');
    assert.equal(reopened.loadState ?? 'complete', 'complete');
    assert.deepEqual(events.slice(0, 3), ['free', 'free', 'reopen'], 'both attempts freed their processors before the reopen');
  } finally {
    unsubscribe();
    release();
  }
});
