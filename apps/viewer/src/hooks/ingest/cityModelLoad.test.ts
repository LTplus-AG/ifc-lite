/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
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
