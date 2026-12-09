/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModel } from './huge-geometry-browser.mjs';

test('hard load deadline closes a stuck page and returns a harness fault', async () => {
  let closed = false;
  let evaluateCalls = 0;
  const page = {
    goto: async () => {},
    waitForFunction: async () => ({}),
    evaluate: async () => {
      evaluateCalls++;
      if (evaluateCalls === 1) return { vendor: 'nvidia', architecture: 'blackwell', description: '', fallback: false };
      return Date.now();
    },
    locator: () => ({
      waitFor: async () => {},
      setInputFiles: () => new Promise(() => {}),
    }),
  };
  const context = { pages: () => [page], close: async () => { closed = true; } };
  const session = { page, context, events: { console: [], pageErrors: [], crashed: false, closed: false } };
  const started = Date.now();
  const result = await loadModel(session, 'http://127.0.0.1:4173', ['stuck.ifc'], { timeoutMs: 30 });

  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'harness-load-timeout');
  assert.equal(closed, true);
  assert.ok(Date.now() - started < 500, 'the hard deadline must not wait for the page operation');
});
