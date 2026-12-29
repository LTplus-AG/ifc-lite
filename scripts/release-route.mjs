/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Chooses which lane of release.yml a run may enter, before any privileged job.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { pendingChangesets } from './lib/pending-changesets.mjs';

/**
 * `ordinary`: a push without pending changesets. release-stable.mjs then decides
 * whether a public version changed. `refresh`: a push that still carries
 * changesets, which never publishes. `nightly`: schedule and manual runs.
 */
export function route(env, pending) {
  assert.equal(env.GITHUB_REPOSITORY, 'LTplus-AG/ifc-lite');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  if (env.GITHUB_EVENT_NAME === 'push') return pending().length ? 'refresh' : 'ordinary';
  assert.ok(['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME), 'unknown release event');
  return 'nightly';
}

if (isMainEntry(import.meta.url)) {
  appendFileSync(process.env.GITHUB_OUTPUT, 'route=' + route(process.env, () => pendingChangesets(process.cwd())) + '\n');
}
