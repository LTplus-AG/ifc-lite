/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `pnpm lint` checks the examples' package ranges. A PR that only adds a
 * changeset skips the Node scripts tests, but its Lint job runs. Without this,
 * such a PR goes red only in the merge queue (#14562).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test("pnpm lint runs the test of the examples' package ranges", () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const runs = scripts.lint.split(' && ').filter((command) => command === 'node --test scripts/examples-current.test.mjs');
  assert.equal(runs.length, 1, 'keep it in the root lint script');
});
