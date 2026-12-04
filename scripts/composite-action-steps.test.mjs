/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// actionlint does not load composite actions, so a malformed
// .github/actions/*/action.yml only fails at run time. Pin the step shape here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const ACTIONS_DIR = '.github/actions';

const actionFiles = readdirSync(ACTIONS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((entry) => ['action.yml', 'action.yaml'].map((name) => join(ACTIONS_DIR, entry.name, name)))
  .filter((path) => existsSync(path));

test('finds the composite actions', () => {
  assert.ok(actionFiles.length > 0);
});

for (const path of actionFiles) {
  test(`${path}: every composite step has exactly one of run or uses`, () => {
    const action = parse(readFileSync(path, 'utf8'));
    if (action?.runs?.using !== 'composite') return;
    assert.ok(Array.isArray(action.runs.steps) && action.runs.steps.length > 0, 'composite action without steps');
    action.runs.steps.forEach((step, index) => {
      const kinds = ['run', 'uses'].filter((key) => key in step);
      assert.equal(kinds.length, 1, `step ${index} (${step.name ?? 'unnamed'}) has ${kinds.join(' + ') || 'neither run nor uses'}`);
      if ('run' in step) assert.ok(step.shell, `step ${index} (${step.name ?? 'unnamed'}) runs without a shell`);
      if ('with' in step) assert.ok('uses' in step, `step ${index} (${step.name ?? 'unnamed'}) has with: but no uses:`);
    });
  });
}
