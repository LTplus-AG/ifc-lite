/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';
import { route } from './release-route.mjs';

const env = { GITHUB_REPOSITORY: 'LTplus-AG/ifc-lite', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push' };
const none = () => [];
const { jobs, on } = parse(readFileSync('.github/workflows/release.yml', 'utf8'));

test('#13830 after the recovery a push without changesets reaches the ordinary stable lane', () => {
  assert.equal(route(env, none), 'ordinary');
  assert.equal(jobs.route.steps.find(step => step.id === 'classify').run, 'node scripts/release-route.mjs');
  assert.equal(jobs.route.steps.find(step => step.id === 'stable').if, "steps.classify.outputs.route == 'ordinary'");
  assert.equal(jobs['stable-candidate'].if, "needs.route.outputs.stable == 'true'");
  assert.deepEqual(jobs.release.needs, ['route', 'stable-candidate']);
});

test('a push that still carries changesets refreshes and never publishes', () => {
  assert.equal(route(env, () => ['late.md']), 'refresh');
});

test('schedule and manual runs only reach the nightly, whatever is pending', () => {
  const unread = () => assert.fail('nightly routing must not read changesets');
  for (const event of ['schedule', 'workflow_dispatch']) assert.equal(route({ ...env, GITHUB_EVENT_NAME: event }, unread), 'nightly');
  assert.deepEqual(Object.keys(on.workflow_dispatch.inputs), ['dry_run']);
});

test('other events, branches and repositories fail instead of choosing a lane', () => {
  for (const bad of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_EVENT_NAME: undefined },
    { GITHUB_REF: 'refs/heads/topic' }, { GITHUB_REPOSITORY: 'fork/ifc-lite' }]) {
    assert.throws(() => route({ ...env, ...bad }, none));
  }
});
