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
import { WorkerParser } from '@ifc-lite/parser/browser';
import { useViewerStore } from '@/store';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { hook, skip, blankFile } from '@/test/blank-ifc-loader-harness.js';
import { isModelLoadPending } from './modelLoadCanceller.js';

afterEach(() => { mock.restoreAll(); });

/** Resolve once `done()` holds, flushing the loader's timers between checks; false if it never does within `ms`. */
async function until(done: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) return false;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  return true;
}

it('a failed resource retry reopens the replaced scene only once the first attempt freed its processor', { skip }, async () => {
  assert.ok(hook);
  await act(async () => hook!.loadFile(new File([buildTriangleGlb(7)], 'open.glb'), { kind: 'primary', modelId: 'open' }));
  assert.equal(useViewerStore.getState().models.get('open')?.loadState ?? 'complete', 'complete');

  // The main-thread parser, the one that borrows the processor's WASM handle, on every runner.
  mock.method(WorkerParser, 'isSupported', () => false);
  // The first attempt's parse starts and is then held, so its processor's free is deferred.
  let parseStarted!: () => void;
  const started = new Promise<void>((resolve, reject) => {
    parseStarted = resolve;
    setTimeout(() => reject(new Error('the first attempt never started its main-thread parse')), 10_000);
  });
  started.catch(() => {}); // surfaced through the stream's rejection below
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const parse = IfcParser.prototype.parseColumnar;
  let parses = 0;
  mock.method(IfcParser.prototype, 'parseColumnar', async function (this: IfcParser, ...args: Parameters<typeof parse>) {
    if (parses++ === 0) { parseStarted(); await held; }
    return parse.apply(this, args);
  });
  // Both attempts stall (a resource limit, so the first hands off to a lower-detail retry). The first
  // stalls only once its parse has started: before that, the failure would abort the parse unstarted.
  let streams = 0;
  const stalled = () => Promise.reject(new Error('Geometry stream stalled after 40000ms. Last rendered meshes: 0.'));
  mock.method(GeometryProcessor.prototype, 'processAdaptive', () => {
    const first = streams++ === 0;
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => (first ? started.then(stalled) : stalled()),
        return: async () => ({ done: true, value: undefined }),
      }),
    };
  });
  const events: string[] = [];
  const dispose = GeometryProcessor.prototype.dispose;
  mock.method(GeometryProcessor.prototype, 'dispose', function (this: GeometryProcessor) { events.push('free'); return dispose.call(this); });
  const unsubscribe = useViewerStore.subscribe((state, before) => {
    if (state.models.has('open') && !before.models.has('open')) events.push('reopen');
  });
  try {
    await act(async () => hook!.loadFile(blankFile('METRE'), { kind: 'primary', modelId: 'replacement' }));
    assert.ok(parses >= 1, 'the first attempt is parsing on the main thread'); // the retry may or may not start its own
    assert.equal(streams, 2, 'the first attempt stalled and its lower-detail retry ran and stalled too');
    // The fixed restore waits on the held free and never gets here; an unfixed one reopens well within this.
    assert.equal(await until(() => events.includes('reopen'), 1000), false, 'no reopen while the first processor is still held');

    release();
    assert.ok(await until(() => useViewerStore.getState().models.has('open') && !isModelLoadPending(), 10_000), 'the scene comes back');
    const reopened = useViewerStore.getState().models.get('open');
    assert.ok(reopened, 'and stays');
    assert.equal(reopened.loadState ?? 'complete', 'complete');
    assert.deepEqual(events.slice(0, 3), ['free', 'free', 'reopen'], 'both attempts freed their processors before the reopen');
  } finally {
    unsubscribe();
    release();
  }
});
