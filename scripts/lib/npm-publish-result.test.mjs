/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit tests for scripts/lib/npm-publish-result.mjs: reading what
 * `changeset publish` did, and planning the npm verifier's work from it.
 *
 * V3_OUTPUT is the Release log of run 46256234582 (2026-11-29), trimmed to the
 * lines that matter, with its escape sequences kept: 11 published, 3 E404 on
 * PUT, and a "will be published" PLAN list that must not be read as a result.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPublishResult, parseChangesetPublishOutput, planNpmVerification } from './npm-publish-result.mjs';

const E = '\x1b';
const V3_OUTPUT = [
  '🦋 changeset v3.0.3',
  '',
  'Package @ifc-lite/validate was not found in the registry.',
  '',
  'These packages will be published as they were not found in the registry:',
  '@ifc-lite/a2ui@0.3.0',
  '@ifc-lite/ai@0.2.4',
  '@ifc-lite/bcf-api@0.4.1',
  '@ifc-lite/validate@0.1.0',
  '34 packages are already published.',
  `${E}[?25l◒  ━━━━━━━━ Publishing packages...`,
  `${E}[1G${E}[J◐  ━━━━━━━━ Publishing packages (1/35)...`,
  `${E}[1G${E}[J◇  Successfully published:`,
  '@ifc-lite/bcf-api@0.4.1',
  '@ifc-lite/codegen@1.21.0',
  '@ifc-lite/source-msgraph@0.4.2',
  `${E}[?25h`,
  'Some packages failed to publish:',
  '@ifc-lite/a2ui@0.3.0',
  '└ E404: Not Found - PUT https://registry.npmjs.org/@ifc-lite%2fa2ui - Not found',
  "The requested resource '@ifc-lite/a2ui@0.3.0' could not be found or you do not have permission to access it.",
  '',
  'Note that you can also install from a',
  'tarball, folder, http url, or git url.',
  '@ifc-lite/source-bimcollab@0.2.2',
  '└ E404: Not Found - PUT https://registry.npmjs.org/@ifc-lite%2fsource-bimcollab - Not found',
  "The requested resource '@ifc-lite/source-bimcollab@0.2.2' could not be found or you do not have permission to access it.",
  '@ifc-lite/validate@0.1.0',
  '└ E404: Not Found - PUT https://registry.npmjs.org/@ifc-lite%2fvalidate - Not found',
  `${E}[?25l◒  Creating git tags...`,
  `${E}[1G${E}[J◇  Created git tags.`,
  `${E}[?25h🦋 Exited with code 1`,
].join('\n');

const V2_OUTPUT = [
  '🦋  info npm info @ifc-lite/a',
  '🦋  info Publishing "@ifc-lite/a" at "1.0.0"',
  '🦋  success packages published successfully:',
  '🦋  @ifc-lite/a@1.0.0',
  '🦋  create-ifc-lite@2.0.0-next.1',
  '🦋  Creating git tags...',
  '🦋  error packages failed to publish:',
  '🦋  @ifc-lite/b@1.0.0',
].join('\n');

test('reads the real changesets v3 output: published and failed, with E404 reasons', () => {
  const { published, failed } = parseChangesetPublishOutput(V3_OUTPUT);
  assert.deepEqual(published.map((p) => `${p.name}@${p.version}`), [
    '@ifc-lite/bcf-api@0.4.1',
    '@ifc-lite/codegen@1.21.0',
    '@ifc-lite/source-msgraph@0.4.2',
  ]);
  assert.deepEqual(failed.map((p) => `${p.name}@${p.version}`), [
    '@ifc-lite/a2ui@0.3.0',
    '@ifc-lite/source-bimcollab@0.2.2',
    '@ifc-lite/validate@0.1.0',
  ]);
  assert.match(failed[0].reason, /^E404: Not Found - PUT .*a2ui/);
  assert.match(failed[2].reason, /^E404: .*validate/);
});

test('the "will be published" plan list is not read as a result', () => {
  const planOnly = V3_OUTPUT.split('\n').slice(0, 10).join('\n');
  assert.deepEqual(parseChangesetPublishOutput(planOnly), { published: [], failed: [] });
});

test('reads the changesets v2 layout, unscoped and prerelease specs included', () => {
  const { published, failed } = parseChangesetPublishOutput(V2_OUTPUT);
  assert.deepEqual(published, [
    { name: '@ifc-lite/a', version: '1.0.0' },
    { name: 'create-ifc-lite', version: '2.0.0-next.1' },
  ]);
  assert.deepEqual(failed, [{ name: '@ifc-lite/b', version: '1.0.0', reason: null }]);
});

test('buildPublishResult carries the exit code next to the parsed lists', () => {
  const r = buildPublishResult({ exitCode: 1, output: V3_OUTPUT });
  assert.equal(r.schema, 1);
  assert.equal(r.exitCode, 1);
  assert.equal(r.published.length, 3);
  assert.equal(r.failed.length, 3);
  assert.deepEqual(buildPublishResult({ exitCode: 0, output: '' }), { schema: 1, exitCode: 0, published: [], failed: [] });
});

// ── planNpmVerification ─────────────────────────────────────────────────────

const PKGS = [
  { name: '@ifc-lite/a2ui', version: '0.3.0' },
  { name: '@ifc-lite/bcf-api', version: '0.4.1' },
  { name: '@ifc-lite/codegen', version: '1.21.0' },
  { name: '@ifc-lite/cli', version: '0.48.0' },
];

test('plan: failed packages are fatal and named, nothing is polled', () => {
  const plan = planNpmVerification({
    packages: PKGS,
    outcome: 'failure',
    resultJson: JSON.stringify(buildPublishResult({ exitCode: 1, output: V3_OUTPUT })),
  });
  assert.equal(plan.fatal.length, 1);
  assert.match(plan.fatal[0], /failed for 3 package\(s\): @ifc-lite\/a2ui@0\.3\.0, @ifc-lite\/source-bimcollab@0\.2\.2/);
  assert.equal(plan.failedPackages.length, 3);
  assert.equal(plan.publishedNow.length, 3);
  assert.deepEqual(plan.poll, [], 'nothing is polled on a failed release');
  assert.deepEqual(plan.checkOnce, PKGS, 'but every package is asked once, for the report');
});

test('plan: a non-zero npm exit with no parsed failure is still fatal', () => {
  const plan = planNpmVerification({
    packages: PKGS,
    resultJson: JSON.stringify({ schema: 1, exitCode: 137, published: [], failed: [] }),
  });
  assert.match(plan.fatal[0], /exited 137 without naming a failed package/);
});

test('plan: a failed or skipped publish step with no result is fatal', () => {
  for (const outcome of ['failure', 'cancelled']) {
    const plan = planNpmVerification({ packages: PKGS, outcome });
    assert.match(plan.fatal[0] ?? '', new RegExp(`ended "${outcome}"`), outcome);
    assert.deepEqual(plan.poll, []);
  }
  // A skipped step did not "end" anything: it never ran.
  const skipped = planNpmVerification({ packages: PKGS, outcome: 'skipped' });
  assert.match(skipped.fatal[0], /did not run \(outcome "skipped": an earlier step .* failed, or this run was superseded\)/);
  assert.doesNotMatch(skipped.fatal[0], /ended/);
  const noOutcome = planNpmVerification({ packages: PKGS, releaseResult: 'failure' });
  assert.match(noOutcome.fatal[0], /Release job ended "failure"/);
});

test('plan: garbage in the result is fatal, not "nothing published"', () => {
  assert.match(planNpmVerification({ packages: PKGS, resultJson: '{nope' }).fatal[0], /not valid JSON/);
  assert.match(planNpmVerification({ packages: PKGS, resultJson: '{"exitCode":0}' }).fatal[0], /no published\/failed lists/);
});

test('plan: a clean publish polls only what it published; the rest is checked once', () => {
  const plan = planNpmVerification({
    packages: PKGS,
    outcome: 'success',
    resultJson: JSON.stringify({
      schema: 1,
      exitCode: 0,
      published: [{ name: '@ifc-lite/bcf-api', version: '0.4.1' }, { name: '@other/x', version: '1.0.0' }],
      failed: [],
    }),
  });
  assert.deepEqual(plan.fatal, []);
  assert.deepEqual(plan.poll.map((p) => p.name), ['@ifc-lite/bcf-api']);
  assert.deepEqual(plan.checkOnce.map((p) => p.name), ['@ifc-lite/a2ui', '@ifc-lite/codegen', '@ifc-lite/cli']);
  assert.match(plan.notes[0], /@other\/x@1\.0\.0/);
});

test('plan: a clean npm record wins over a step failed by the crates.io half', () => {
  const plan = planNpmVerification({
    packages: PKGS,
    outcome: 'failure',
    releaseResult: 'failure',
    resultJson: JSON.stringify({ schema: 1, exitCode: 0, published: [], failed: [] }),
  });
  assert.deepEqual(plan.fatal, []);
  assert.equal(plan.checkOnce.length, 4);
});

test('plan: no record at all (local run) polls everything', () => {
  const plan = planNpmVerification({ packages: PKGS });
  assert.deepEqual(plan.fatal, []);
  assert.equal(plan.poll.length, 4);
  assert.equal(plan.checkOnce.length, 0);
});
