/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as runner from './huge-geometry-run.mjs';
import * as harness from './huge-geometry-browser.mjs';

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
  const result = await harness.loadModel(session, 'http://127.0.0.1:4173', ['stuck.ifc'], { timeoutMs: 30 });

  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'harness-load-timeout');
  assert.equal(closed, true);
  assert.ok(Date.now() - started < 500, 'the hard deadline must not wait for the page operation');
});

test('#13142: the load deadline includes a pending WebGPU adapter request', async () => {
  let closeCount = 0;
  const page = {
    goto: async () => {},
    waitForFunction: async () => ({}),
    evaluate: () => new Promise((resolve) => setTimeout(() => resolve(null), 150)),
    locator: () => ({ waitFor: async () => {} }),
  };
  const context = { pages: () => [page], close: async () => { closeCount++; } };
  const events = { console: [], pageErrors: [], crashed: false, closed: false };
  const result = await harness.loadModel({ page, context, events }, 'http://127.0.0.1:4173', [], { timeoutMs: 30 });
  assert.equal(result.failure.kind, 'harness-load-timeout');
  assert.equal(closeCount, 1);
});

test('#13142: cleanup sees reparented Chrome children after the profile owner exits', () => {
  const process = (parent, group, start, state = 'S') => ({ parent, group, start, state });
  let roots = [20];
  let table = new Map([
    [20, process(1, 20, '10')],
    [21, process(20, 20, '11')],
    [22, process(1, 22, '12')],
  ]);
  assert.equal(typeof harness.trackChromeProcesses, "function");
  const scan = harness.trackChromeProcesses('/owned-profile', () => table, () => roots);
  assert.deepEqual(scan(), [20, 21]);
  roots = [];
  table = new Map([
    [21, process(1, 20, '11')],
    [22, process(1, 22, '12')],
    [23, process(1, 20, '13')],
  ]);
  assert.deepEqual(scan(), [21, 23]);
  table = new Map([[21, process(1, 21, '14')], [23, process(1, 20, '13', 'Z')]]);
  assert.deepEqual(scan(), []);
});

test('#13142: rejects a deadline larger than Node can schedule', async () => {
  let navigated = false;
  const page = { goto: async () => { navigated = true; } };
  const context = { pages: () => [page] };
  await assert.rejects(
    harness.loadModel({ page, context, events: {} }, 'http://127.0.0.1:4173', [], { timeoutMs: 40000 * 60000 }),
    { name: 'RangeError', message: /at most 2147483647 ms/ },
  );
  assert.equal(navigated, false);
});

test('#13142: checks browser leaks when enabling CDP performance fails', async () => {
  let closeCount = 0;
  const session = {
    context: { newCDPSession: async () => ({ send: async () => { throw new Error('Performance unavailable'); } }) },
    events: { crashed: false, pageErrors: [] },
    close: async () => {
      closeCount++;
      return { contextLeaked: false, leakedPids: [42], profileDir: '/owned-profile' };
    },
  };
  assert.equal(typeof runner.runOneWithSession, "function");
  const result = await runner.runOneWithSession({ manifest: { files: [] } }, session);
  assert.equal(closeCount, 1);
  assert.equal(result.failure.kind, 'harness-chrome-leak');
  assert.deepEqual(result.chromeLeak.pids, [42]);
});
