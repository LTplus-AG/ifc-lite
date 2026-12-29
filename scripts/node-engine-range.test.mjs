/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The supported Node range (#14458): five viewer test files fail below 22.22.3 and on 24.11.0. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

// semver is a dependency of ids-agent, not of the repository root.
const { satisfies } = createRequire(new URL('../packages/ids-agent/package.json', import.meta.url))('semver');
const nodeRange = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')).engines.node;

test('the repository accepts the first working Node versions and rejects the ones before them', () => {
  const range = nodeRange('package.json');
  for (const version of ['22.22.3', '24.11.1']) assert.equal(satisfies(version, range), true, `${version} in ${range}`);
  for (const version of ['22.22.2', '24.11.0']) assert.equal(satisfies(version, range), false, `${version} in ${range}`);
});

test('the headless-workflows example asks for the same Node range as the repository', () => {
  assert.equal(nodeRange('examples/headless-workflows/package.json'), nodeRange('package.json'));
});
