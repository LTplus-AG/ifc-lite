/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { deferred } from '@/test/race';
import * as city from './cityModelLoad';

for (const stage of ['buffer', 'encoding']) {
  test(`site cancellation during ${stage} settles only the current model loader (#13877)`, async () => {
    for (const superseded of [false, true]) {
      const run = new AbortController();
      let settled = 0;
      let adopted = false;
      const pause = deferred();
      const entered = deferred();
      class Prepared extends File {
        override async arrayBuffer() {
          if (stage === 'buffer') {
            entered.resolve();
            await pause.promise;
          }
          return super.arrayBuffer();
        }
      }
      const loading = city.loadRegionalFile({
        signal: new AbortController().signal,
        arrival: { run, anchorModelId: 'ifc', isCurrent: () => !run.signal.aborted },
        isStale: () => superseded && run.signal.aborted,
        settleLoadUi: () => { settled++; },
      }, async () => new Prepared(['context'], 'area.glb'), async (_, stale) => {
        assert.equal(stage, 'encoding');
        entered.resolve();
        await pause.promise;
        if (!stale()) adopted = true;
      });
      await entered.promise;
      run.abort();
      pause.resolve();
      await loading;
      assert.equal(adopted, false);
      assert.equal(settled, superseded ? 0 : 1);
    }
  });
}

test('replaced arrival before prepare skips provider fetch and settles only the current loader', async () => {
  for (const superseded of [false, true]) {
    const run = new AbortController();
    let prepared = 0;
    let settled = 0;
    await city.loadRegionalFile({
      signal: new AbortController().signal,
      arrival: { run, anchorModelId: 'ifc', isCurrent: () => false },
      isStale: () => superseded,
      settleLoadUi: () => { settled++; },
    }, async () => {
      prepared++;
      return new File(['context'], 'area.glb');
    }, async () => {
      assert.fail('must not admit stale arrival');
    });
    assert.equal(prepared, 0, 'stale arrival must not invoke prepare');
    assert.equal(settled, superseded ? 0 : 1);
  }
});

test('runContextModelBranch skips identity binding and settles UI when arrival becomes stale before decode (#14035)', async () => {
  const run = new AbortController();
  let identityCalls = 0;
  let settled = 0;
  let progressCalls = 0;
  const file = new File([JSON.stringify({ type: 'IfcLiteContextSource', version: 1, provider: '3dbag-area', bounds: [0, 0, 1, 1] })], 'area.context.json', { type: 'application/json' });
  await city.runContextModelBranch({
    file,
    contentKind: 'context-source',
    signal: new AbortController().signal,
    arrival: { run, anchorModelId: 'ifc', isCurrent: () => false },
    modelId: 'ctx-stale',
    fileName: file.name,
    fileSizeMB: 0.001,
    targetKind: 'federated',
    totalStartTime: 0,
    wasHidden: false,
    trace: NOOP_LOAD_TRACE,
    isStale: () => false,
    setProgress: () => { progressCalls++; },
    settleLoadUi: () => { settled++; },
    onPrimary: () => undefined,
    finalize: async () => undefined,
    loadSibling: () => undefined,
    onError: () => assert.fail('cancelled arrival must not report load error'),
    onIdentity: () => { identityCalls++; },
  });
  assert.equal(identityCalls, 0, 'stale arrival must not bind placement identity');
  assert.equal(progressCalls, 0, 'stale arrival must not start context decode');
  assert.equal(settled, 1, 'current model loader spinner settles cleanly');
});

test('supersession or arrival cancellation during descriptor file.text() skips parse, progress, and provider work', async () => {
  for (const mode of ['superseded-loader', 'cancelled-arrival'] as const) {
    const run = new AbortController();
    let loaderStale = false;
    let arrivalCurrent = true;
    let settled = 0;
    let progressCalls = 0;
    const entered = deferred();
    const release = deferred<string>();

    class DeferredDescriptor extends File {
      override async text(): Promise<string> {
        entered.resolve();
        return release.promise;
      }
    }

    const file = new DeferredDescriptor(['{}'], 'area.context.json', { type: 'application/json' });
    const loading = city.loadCityModel({
      file,
      contentKind: 'context-source',
      signal: new AbortController().signal,
      arrival: { run, anchorModelId: 'ifc', isCurrent: () => arrivalCurrent },
      modelId: `ctx-${mode}`,
      fileName: file.name,
      fileSizeMB: 0.001,
      targetKind: 'federated',
      totalStartTime: 0,
      wasHidden: false,
      trace: NOOP_LOAD_TRACE,
      isStale: () => loaderStale,
      setProgress: () => { progressCalls++; },
      settleLoadUi: () => { settled++; },
      onPrimary: () => undefined,
      finalize: async () => undefined,
      loadSibling: () => undefined,
      onError: () => assert.fail('stale descriptor load must not report an error'),
    });

    await entered.promise;
    if (mode === 'superseded-loader') {
      loaderStale = true;
    } else {
      arrivalCurrent = false;
      run.abort();
    }
    // Resolve with invalid JSON so an early JSON.parse before the post-text() staleness check throws immediately.
    release.resolve('{not-valid-json');
    await loading;

    assert.equal(progressCalls, 0, `${mode} must not overwrite shared progress`);
    assert.equal(settled, mode === 'superseded-loader' ? 0 : 1, `${mode} settlement ownership`);
  }
});
