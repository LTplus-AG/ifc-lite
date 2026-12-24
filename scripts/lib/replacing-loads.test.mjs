#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14927: which calls count as taking the open models away (`scanReplacingCalls`), and that the reviewed list holds. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as guard from './single-load-path.mjs';

const scan = (text) => {
  assert.equal(typeof guard.scanReplacingCalls, 'function', 'the guard looks for replacing calls');
  return guard.scanReplacingCalls('a.tsx', text).map(({ line, call }) => `${line}: ${call}`);
};

test('finds every direct call, on an object and optional ones too', () => {
  assert.deepEqual(scan(`loadFile(file);
void loader.loadFile(file, { kind: 'primary', modelId });
loadFile(file, target);
host?.loadFederatedIfcx(files);
state.resetViewerState();
clearAllModels();`), ['1: loadFile(', '2: .loadFile(', '3: loadFile(', '4: .loadFederatedIfcx(', '5: .resetViewerState(', '6: clearAllModels(']);
});

test('finds a load whose kind can be set again after "federated" (#15020)', () => {
  assert.deepEqual(scan(`loadFile(file, { kind: 'federated', ...options });
loadFile(file, { kind: 'federated', [key]: value });
loadFile(file, { kind: 'federated', kind });
loadFile(file, { ...options, kind: 'federated', modelId });`), ['1: loadFile(', '2: loadFile(', '3: loadFile(']);
});

test('leaves out a load that joins the open models, and what is no call', () => {
  assert.deepEqual(scan(`loadFile(file, { kind: 'federated', modelId });
// loadFile(file)
const text = 'clearAllModels()';
useOpenModels({ loadFile });
interface Loader { loadFile(file: File): Promise<void> }`), []);
});

test('one more call in a listed file, and a call in a new one, are named', () => {
  const hits = new Map([['a.ts', [{ line: 1, call: 'loadFile(' }, { line: 2, call: 'loadFile(' }]], ['b.ts', [{ line: 3, call: 'clearAllModels(' }]]]);
  const { unreviewed, stale } = guard.judgeSingleLoadPath(hits, guard.parseReviewedList('1 a.ts  # asks itself\n1 c.ts  # asks itself'));
  assert.deepEqual(unreviewed, ['a.ts: 2 call(s), 1 reviewed (1: loadFile(, 2: loadFile()', 'b.ts: 1 call(s), 0 reviewed (3: clearAllModels()']);
  assert.deepEqual(stale, ['c.ts: 0 call(s), row says 1']);
});

test('the viewer keeps to both reviewed lists', () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../check-single-load-path.mjs', import.meta.url))], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /call that takes the open models away/);
});
