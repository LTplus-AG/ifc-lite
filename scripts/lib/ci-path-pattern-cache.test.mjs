/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globToRegExp, workflowPathRegExp } from './ci-path-coverage.mjs';

test('each pattern is compiled once per dialect', () => {
  for (const compile of [globToRegExp, workflowPathRegExp]) {
    assert.equal(compile('apps/**'), compile('apps/**'));
  }
});

test('the two dialects do not share a compiled pattern', () => {
  // In a paths-filter `?` is one character; in `on.paths` it makes `b` optional.
  assert.equal(globToRegExp('src/ab?').test('src/a'), false);
  assert.equal(workflowPathRegExp('src/ab?').test('src/a'), true);
  assert.equal(globToRegExp('src/ab?').test('src/abc'), true);
  assert.equal(workflowPathRegExp('src/ab?').test('src/abc'), false);
});
