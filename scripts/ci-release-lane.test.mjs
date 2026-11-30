/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The release PR lean lane: the decision, the diff rule, the aggregate's
 * re-derivation, the CLI against a real git repo, and the test.yml wiring.
 * The Mergify route check has its own file (lib/release-queue-route.test.mjs).
 *
 * Run: node --test scripts/ci-release-lane.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import {
  LEAN_CHECKS,
  LEAN_KEPT_JOBS,
  OWNER_ALLOWS_LEAN,
  decideReleaseLane,
  leanCheckEnv,
  runLeanChecks,
  verifyReleaseLane,
} from './ci-release-lane.mjs';
import { QUEUE_FULL_CHECKS, RELEASE_HEAD_REF } from './lib/release-queue-route.mjs';
import { parseNodeTap } from './lib/shard-retry.mjs';
import { boundedSpawnSync } from './lib/bounded-process.mjs';
import { WORKSPACE_PACKAGE_GLOBS, diffProblems } from './lib/release-version-diff.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');
const CLI = join(HERE, 'ci-release-lane.mjs');
const MERGIFY = readFileSync(join(REPO_ROOT, '.mergify.yml'), 'utf8');
const WORKFLOW = parse(readFileSync(join(REPO_ROOT, '.github/workflows/test.yml'), 'utf8'));
const RELEASE_WORKFLOW_TEXT = readFileSync(join(REPO_ROOT, '.github/workflows/release.yml'), 'utf8');
const RELEASE_WORKFLOW = parse(RELEASE_WORKFLOW_TEXT);
const jobs = WORKFLOW.jobs;

const TMP = mkdtempSync(join(tmpdir(), 'ci-release-lane-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));

const BASE = {
  event: 'pull_request',
  mode: 'on',
  headRef: RELEASE_HEAD_REF,
  headRepo: 'o/r',
  repo: 'o/r',
  baseRef: 'main',
  labels: JSON.stringify(['mergify-trial']),
  draft: 'false',
  mergify: () => MERGIFY,
  diff: () => [],
  // The lean path itself; the shipped OWNER_ALLOWS_LEAN is pinned in its own test.
  ownerAllowsLean: true,
};
const decide = (over = {}) => decideReleaseLane({ ...BASE, ...over });

function needsJson(result = 'success', overrides = {}) {
  const out = {};
  for (const j of jobs.test.needs) out[j] = { result: overrides[j] ?? result, outputs: {} };
  return JSON.stringify(out);
}

// ---------------------------------------------------------------- the decision

test('unset and `off` are today\'s behaviour, and so is any unknown value', () => {
  for (const mode of [undefined, '', 'off', 'OFF']) assert.equal(decide({ mode }).lane, 'full', String(mode));
  for (const mode of ['true', 'lean', ' on', 'on ', 'fast']) {
    const d = decide({ mode });
    assert.equal(d.lane, 'full', JSON.stringify(mode));
    assert.equal(d.pending, undefined);
    assert.match(d.warning ?? '', /not one of off, shadow, on/); // @source-text-assertion-ok subject is the decision's returned message
  }
});

test('RELEASED (#9783): the owner released OWNER_ALLOWS_LEAN; false holds `on` back to reporting', () => {
  // A lean run turns the required aggregate green, and nothing in the repo
  // stops a direct merge of a PR with green required checks. The owner relies
  // on the `main` ruleset (2026-11-12); this pins the choice so changing it is
  // a reviewed diff.
  assert.equal(OWNER_ALLOWS_LEAN, true);
  const { ownerAllowsLean: _ignored, ...shipped } = BASE;
  assert.equal(decideReleaseLane(shipped).lane, 'lean');
  const held = { ...BASE, ownerAllowsLean: false };
  const d = decideReleaseLane(held);
  assert.equal(d.lane, 'full');
  assert.ok(d.pending, 'still reported, like shadow');
  assert.match(d.warning ?? '', /held/); // @source-text-assertion-ok subject is the decision's returned message
  const v = verifyReleaseLane({ ...held, lane: 'lean', needs: needsJson() });
  assert.equal(v.ok, false, 'a lean output while held is unjustified');
});

test('`on` gives the release PR the lean lane; `shadow` runs full and records it', () => {
  assert.equal(decide().lane, 'lean');
  assert.equal(decide({ mode: 'On' }).lane, 'lean', 'case-insensitive like Actions `==`');
  const s = decide({ mode: 'shadow' });
  assert.equal(s.lane, 'full');
  assert.ok(s.pending);
});

test('REFUSE: only a same-repo pull_request from changeset-release/main into main', () => {
  const cases = [
    { headRef: 'changeset-release/main-2' },
    { headRef: 'feature/changeset-release/main' },
    { headRef: undefined },
    { headRepo: 'fork/r' },
    { headRepo: undefined },
    { repo: undefined, headRepo: undefined },
    { baseRef: 'release/1.x' },
    { event: 'merge_group' },
    { event: 'push' },
    { event: 'pull_request_target' },
    { event: undefined },
  ];
  for (const c of cases) {
    for (const mode of ['on', 'shadow']) {
      const d = decide({ ...c, mode });
      assert.equal(d.lane, 'full', JSON.stringify(c));
      assert.equal(d.pending, undefined, JSON.stringify(c));
    }
  }
});

test('REFUSE: no full-gate Mergify route for the release PR means this run is the gate', () => {
  const noRoute = MERGIFY.replace(/- head=changeset-release\/main\n/g, '- head=other\n');
  assert.equal(decide({ mergify: () => noRoute }).lane, 'full');
  for (const check of QUEUE_FULL_CHECKS) {
    const weak = MERGIFY.replace(new RegExp(`\\n\\s+- ${check.replace(/[+()]/g, '\\$&')}`, 'g'), '');
    const d = decide({ mergify: () => weak });
    assert.equal(d.lane, 'full', check);
    assert.ok(d.warning, 'a refused route is announced');
  }
  assert.equal(decide({ mergify: () => { throw new Error('ENOENT'); } }).lane, 'full');
  assert.equal(decide({ mergify: () => '' }).lane, 'full');
});

test('REFUSE: the PR must meet the release queue\'s entry conditions now (label, not a draft)', () => {
  // #8761 carried no labels: Mergify would never queue it, so nothing would
  // run its full lanes before a merge.
  for (const labels of ['[]', '["unqueued"]', 'null', 'garbage', '[1]']) {
    const d = decide({ labels });
    assert.equal(d.lane, 'full', labels);
    assert.equal(d.pending, undefined, labels);
  }
  for (const draft of ['true', '', undefined]) assert.equal(decide({ draft }).lane, 'full', String(draft));
});

test('SHADOW measures whatever the PR\'s queue state: an unlabelled or draft release PR is still reported (#9783 review)', () => {
  // The open release PR carries no labels, so a shadow that needed
  // `mergify-trial` reported nothing at all. It reports, and says why the PR
  // is not queueable; the lean decision itself still refuses.
  // The hold is passed explicitly, so this pins shadow and held `on`, not the constant's value.
  const held = { ...BASE, ownerAllowsLean: false };
  for (const over of [{ labels: '[]' }, { draft: 'true' }, { labels: '[]', draft: 'true' }]) {
    for (const mode of ['shadow', 'on']) {
      const d = decideReleaseLane({ ...held, ...over, mode });
      assert.equal(d.lane, 'full', `${mode} ${JSON.stringify(over)}`);
      assert.ok(d.pending, `${mode} ${JSON.stringify(over)}`);
      assert.match(d.reason, /will not take this PR yet/); // @source-text-assertion-ok subject is the decision's returned reason
    }
  }
  const v = verifyReleaseLane({ ...held, mode: 'shadow', labels: '[]', lane: 'full', needs: needsJson('success', { 'viewer-tests': 'failure' }) });
  assert.equal(v.ok, true);
  // Not queueable: the report is conditional, never a claim about today.
  assert.match(v.lines.join('\n'), /The lean lane \(with CI_RELEASE_LANE=on, with OWNER_ALLOWS_LEAN released, once this PR is queueable\) would defer a failure to the merge queue: viewer-tests/); // @source-text-assertion-ok subject is the returned summary
  assert.match(v.lines.join('\n'), /lacks `mergify-trial`/); // @source-text-assertion-ok subject is the returned summary
  const queueable = verifyReleaseLane({ ...held, mode: 'shadow', lane: 'full', needs: needsJson() });
  assert.match(queueable.lines.join('\n'), /Lanes that ran here and the lean lane \(with CI_RELEASE_LANE=on, with OWNER_ALLOWS_LEAN released\) would skip:/); // @source-text-assertion-ok subject is the returned summary
  // Every pending condition is named by the decision, for each way a PR can be unqueueable.
  const pendingOf = (over) => decideReleaseLane({ ...held, ...over }).pending;
  assert.deepEqual(pendingOf({ mode: 'shadow', ownerAllowsLean: true }), ['with CI_RELEASE_LANE=on']);
  assert.deepEqual(pendingOf({ mode: 'shadow', labels: '[]' }), ['with CI_RELEASE_LANE=on', 'with OWNER_ALLOWS_LEAN released', 'once this PR is queueable']);
  assert.deepEqual(pendingOf({ mode: 'on', labels: '[]' }), ['with OWNER_ALLOWS_LEAN released', 'once this PR is queueable']);
  assert.deepEqual(pendingOf({ mode: 'on', draft: 'true' }), ['with OWNER_ALLOWS_LEAN released', 'once this PR is queueable']);
  // Released `on`, unqueueable: refused outright, and the message names what is pending.
  for (const [over, why] of [[{ labels: '[]' }, /lacks `mergify-trial`/], [{ draft: 'true' }, /is a draft/]]) {
    const refused = decideReleaseLane({ ...held, mode: 'on', ownerAllowsLean: true, ...over });
    assert.equal(refused.lane, 'full', JSON.stringify(over));
    assert.equal(refused.pending, undefined);
    assert.equal(refused.warning, 'release lane refused; still pending: once this PR is queueable');
    assert.match(refused.reason, why); // @source-text-assertion-ok subject is the decision's returned reason
  }
  // Lean is exactly "nothing pending": the released, queueable `on` case.
  const lean = decideReleaseLane({ ...held, mode: 'on', ownerAllowsLean: true });
  assert.equal(lean.lane, 'lean');
  assert.equal(lean.pending, undefined);
  // Held `on` names the hold, and the queue state when it applies; never a claim about today.
  const heldOn = (labels, needs) => verifyReleaseLane({ ...held, mode: 'on', labels, lane: 'full', needs }).lines.join('\n');
  assert.match(heldOn('["mergify-trial"]', needsJson()), /None of them failed\. The lean lane \(with OWNER_ALLOWS_LEAN released\) would reach the same verdict/); // @source-text-assertion-ok subject is the returned summary
  assert.match(heldOn('[]', needsJson('success', { 'viewer-tests': 'failure' })), /The lean lane \(with OWNER_ALLOWS_LEAN released, once this PR is queueable\) would defer a failure/); // @source-text-assertion-ok subject is the returned summary
  // A config that cannot route the PR, or a diff that is more than versions, is still not reported as lean.
  assert.equal(decideReleaseLane({ ...held, mode: 'shadow', labels: '[]', mergify: () => '' }).pending, undefined);
  assert.equal(decideReleaseLane({ ...held, mode: 'shadow', labels: '[]', diff: () => ['x: not a release file'] }).pending, undefined);
});

test('REFUSE: a diff that moves more than versions, or cannot be read, runs full', () => {
  assert.equal(decide({ diff: () => ['src/x.ts: not a release file'] }).lane, 'full');
  assert.equal(decide({ diff: () => { throw new Error('bad revision HEAD~1'); } }).lane, 'full');
  assert.equal(decide({ mode: 'shadow', diff: () => ['x'] }).pending, undefined);
});

test('the inputs are read only when the cheap checks pass (no git on an ordinary PR)', () => {
  const boom = () => { throw new Error('must not be read'); };
  for (const over of [{ mode: 'off' }, { headRef: 'feature' }, { event: 'push' }]) {
    assert.equal(decide({ ...over, mergify: boom, diff: boom }).lane, 'full');
  }
});

// ---------------------------------------------------------------- Mergify

test('SHADOW (#9783 review): the report runs the lean lane\'s own checks and lists only lanes that ran', () => {
  const shadow = { ...BASE, mode: 'shadow', lane: 'full' };
  const allSkipped = verifyReleaseLane({ ...shadow, needs: needsJson('skipped', { changes: 'success' }) }).lines.join('\n');
  assert.match(allSkipped, /would skip:\n\n- \(none: every such lane skipped on this run\)/); // @source-text-assertion-ok subject is the returned summary
  const needs = needsJson('success', { 'rust-full': 'skipped' });
  const pass = verifyReleaseLane({ ...shadow, needs, runChecks: () => LEAN_CHECKS.map((check) => ({ check, ok: true, tail: '' })) }).lines.join('\n');
  for (const check of LEAN_CHECKS) assert.ok(pass.includes(`\`${check}\`: pass`), check); // @source-text-assertion-ok subject is the returned summary
  assert.ok(!pass.includes('`rust-full`'), 'a lane that skipped anyway is not listed'); // @source-text-assertion-ok subject is the returned summary
  assert.ok(pass.includes('`viewer-tests`: success')); // @source-text-assertion-ok subject is the returned summary
  assert.match(pass, /None of them failed/); // @source-text-assertion-ok subject is the returned summary
  const fail = verifyReleaseLane({ ...shadow, needs, runChecks: () => [{ check: LEAN_CHECKS[0], ok: false, tail: 'offset mismatch' }] });
  assert.equal(fail.ok, true, 'shadow reports, never fails');
  assert.match(fail.lines.join('\n'), /FAIL: offset mismatch[\s\S]*would fail its own checks: node scripts\/check-rust-major-offset\.mjs/); // @source-text-assertion-ok subject is the returned summary
  assert.doesNotMatch(fail.lines.join('\n'), /None of them failed/);
  // The real runner on commands of its own: exit status and one line of output (a failed test's
  // title and message, whatever Node's default reporter); a missing script fails, never throws.
  const dir = mkdtempSync(join(TMP, 'checks-'));
  writeFileSync(join(dir, 'ok.mjs'), "console.log('first'); console.log('all good');\n");
  writeFileSync(join(dir, 'bad.mjs'), "console.log('offset mismatch'); process.emitWarning('noise', 'ExperimentalWarning'); process.emitWarning('old', 'DeprecationWarning', 'DEP0040'); process.exitCode = 1;\n");
  writeFileSync(join(dir, 'own.mjs'), "console.log('Warning: README missing for packages/x'); process.exitCode = 1;\n");
  const red = "node --test --test-reporter=tap --test-reporter-destination=stdout --test-name-pattern='pin|x y' red.test.mjs";
  writeFileSync(join(dir, 'red.test.mjs'), "import test from 'node:test'; import assert from 'node:assert'; test('pins', () => assert.equal(1, 2, 'pinned to the old major'));\n");
  assert.deepEqual(runLeanChecks(dir, ['node ok.mjs', 'node bad.mjs', 'node own.mjs', 'node gone.mjs', red]).map((c) => [c.check, c.ok, /Cannot find module/.test(c.tail) || c.tail]), [['node ok.mjs', true, 'all good'], ['node bad.mjs', false, 'offset mismatch'], ['node own.mjs', false, 'Warning: README missing for packages/x'], ['node gone.mjs', false, true], [red, false, 'not ok - pins: pinned to the old major']]); // @source-text-assertion-ok subject is the runner's returned results
});

test('the release queue really tests a batch: its required `Rust tests (feature builds)` runs on a PR only for a batch', () => {
  // A lean run of the release PR itself can never satisfy the queue, because
  // that lane does not run on an ordinary pull_request. That is what makes
  // the queue's batch, not this run, the gate (#8727 tested #8665).
  assert.match(jobs['rust-full'].if, /github\.event_name != 'pull_request' \|\| needs\.changes\.outputs\.batch == 'true'/); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  assert.ok(QUEUE_FULL_CHECKS.includes('check-success=Rust tests (feature builds)'));
});

// ---------------------------------------------------------------- the diff rule

function fakeGit(files, cargoReplay = () => []) {
  return {
    cargoReplay,
    show: (rev, path) => {
      const f = files[path];
      const v = rev === 'HEAD' ? f.after : f.before;
      if (v === undefined) throw new Error(`no ${rev}:${path}`);
      return v;
    },
  };
}
const pkg = (version, extra = {}) => JSON.stringify({ name: '@ifc-lite/x', version, dependencies: { '@ifc-lite/core': 'workspace:*', lodash: '^4.0.0' }, ...extra });

test('DIFF: a real release shape without a Rust bump passes', () => {
  const files = {
    'packages/x/package.json': { before: pkg('1.0.0'), after: pkg('1.1.0') },
    'packages/new/package.json': { before: pkg('0.0.0'), after: pkg('0.1.0') },
    'package.json': { before: pkg('12.2.0'), after: pkg('12.3.0') },
  };
  const entries = [
    { status: 'D', path: '.changeset/brave-owls-sing.md' },
    { status: 'M', path: 'packages/x/CHANGELOG.md' },
    { status: 'A', path: 'packages/new/CHANGELOG.md' },
    { status: 'M', path: 'packages/x/package.json' },
    { status: 'M', path: 'packages/new/package.json' },
    // The private root is versioned without a CHANGELOG.
    { status: 'M', path: 'package.json' },
  ];
  assert.deepEqual(diffProblems(entries, fakeGit(files)), []);
});

test('DIFF: a CHANGELOG and its package.json move together, or the diff is not a release (#9783 review)', () => {
  const files = { 'tests/fixtures/foo/package.json': { before: pkg('1.0.0'), after: pkg('1.0.1') } };
  // A version bump with no CHANGELOG is not changesets' doing: a fixture, say.
  assert.deepEqual(diffProblems([{ status: 'M', path: 'tests/fixtures/foo/package.json' }], fakeGit(files)), [
    'tests/fixtures/foo/package.json: not a workspace package (pnpm-workspace.yaml), so changesets did not bump it',
  ]);
  // A CHANGELOG edit with no bump: the root one, or a package that did not move.
  assert.deepEqual(diffProblems([{ status: 'M', path: 'packages/x/CHANGELOG.md' }], fakeGit({})), ['packages/x/CHANGELOG.md: its package.json did not change, so changesets did not write it']);
  // A package.json reformat beside a CHANGELOG edit moves no version.
  const same = { 'packages/x/package.json': { before: pkg('1.0.0'), after: JSON.stringify(JSON.parse(pkg('1.0.0')), null, 2) } };
  assert.deepEqual(diffProblems([{ status: 'M', path: 'packages/x/CHANGELOG.md' }, { status: 'M', path: 'packages/x/package.json' }], fakeGit(same)), ['packages/x/package.json: `version` did not move']);
  // `version` must stay a semver string and move forward (#9783 review).
  const bump = (before, after) => diffProblems(
    [{ status: 'M', path: 'packages/x/CHANGELOG.md' }, { status: 'M', path: 'packages/x/package.json' }],
    fakeGit({ 'packages/x/package.json': { before: JSON.stringify(before), after: JSON.stringify(after) } }),
  );
  assert.deepEqual(bump({ name: 'x', version: '1.0.0' }, { name: 'x' }), ['packages/x/package.json: `version` is not semver on both sides ("1.0.0" -> undefined)']);
  assert.deepEqual(bump({ name: 'x', version: '1.0.0' }, { name: 'x', version: 'latest' }), ['packages/x/package.json: `version` is not semver on both sides ("1.0.0" -> "latest")']);
  // Semver precedence, prerelease included: a prerelease ranks below its release (#9783 review).
  for (const [from, to] of [['1.10.0', '1.9.9'], ['1.0.0', '1.0.0-next.0'], ['1.0.0-next.1', '1.0.0-next.0'], ['1.0.0-next.10', '1.0.0-next.9'], ['1.0.0-next.0', '1.0.0-0'], ['1.0.0-next.0', '1.0.0-next'], ['1.0.0-rc.1', '1.0.0-beta.2']]) {
    assert.deepEqual(bump({ name: 'x', version: from }, { name: 'x', version: to }), [`packages/x/package.json: \`version\` did not move forward (${from} -> ${to})`], `${from} -> ${to}`);
  }
  // Past 2^53 still orders (BigInt), and equal numeric identifiers go on to the next one.
  assert.deepEqual(bump({ name: 'x', version: '1.0.0-next.9007199254740992' }, { name: 'x', version: '1.0.0-next.9007199254740993' }), []);
  assert.deepEqual(bump({ name: 'x', version: '1.0.0-1.0' }, { name: 'x', version: '1.0.0-1.1' }), []);
  // Leading zeros and empty identifiers are not semver (npm refuses them).
  for (const bad of ['1.0.00-next.0', '01.0.0', '1.0.0-01.1', '1.0.0-next..1', '1.0.0-']) {
    assert.deepEqual(bump({ name: 'x', version: '1.0.0-next.0' }, { name: 'x', version: bad }), [`packages/x/package.json: \`version\` is not semver on both sides ("1.0.0-next.0" -> "${bad}")`], bad);
  }
  for (const [from, to] of [['1.0.0', '1.0.1'], ['1.9.9', '1.10.0'], ['0.9.0', '1.0.0-next.0'], ['1.0.0-next.0', '1.0.0-next.1'], ['1.0.0-next.9', '1.0.0-next.10'], ['1.0.0-next', '1.0.0-next.0'], ['1.0.0-beta.2', '1.0.0-rc.1'], ['1.0.0-next.1', '1.0.0']]) {
    assert.deepEqual(bump({ name: 'x', version: from }, { name: 'x', version: to }), [], `${from} -> ${to}`);
  }
  // The private root has no CHANGELOG, even when sync-versions.js bumps it.
  const root = { 'package.json': { before: pkg('12.2.0'), after: pkg('12.3.0') } };
  assert.deepEqual(diffProblems([{ status: 'A', path: 'CHANGELOG.md' }, { status: 'M', path: 'package.json' }], fakeGit(root)), ['CHANGELOG.md: changesets writes no CHANGELOG for the private root']);
});

test('DIFF: a Cargo file passes only as the release writer\'s replayed output, byte for byte', () => {
  const W = 'scripts/sync-versions.js';
  const replay = (files) => ({ show: () => { throw new Error('unused'); }, cargoReplay: () => files });
  const lock = { path: 'Cargo.lock', replayed: 'version = "2.0.0"\n', head: 'version = "2.0.0"\n' };
  const toml = { path: 'Cargo.toml', replayed: 'v = "2.0.0"\n', head: 'v = "2.0.0"\n' };
  const untouched = { path: 'rust/core/fuzz/Cargo.lock', replayed: 'x\n', head: 'x\n' };
  const M = (path) => ({ status: 'M', path });
  assert.deepEqual(diffProblems([M('Cargo.lock'), M('Cargo.toml')], replay([lock, toml, untouched])), []);
  // Bytes, not text: a Buffer from the replay against a string from git compares by content.
  assert.deepEqual(diffProblems([M('Cargo.lock')], replay([{ ...lock, replayed: Buffer.from(lock.head) }])), []);
  // One byte the writer did not write, of any kind (a comment, CRLF, a registry crate), refuses.
  for (const head of ['version = "2.0.0" # x\n', 'version = "2.0.0"\r\n', 'version = "2.0.1"\n']) {
    assert.deepEqual(diffProblems([M('Cargo.lock')], replay([{ ...lock, head }])), [`Cargo.lock: differs from what ${W} writes on the base tree`], JSON.stringify(head));
  }
  // A file the writer never touches cannot change at all.
  assert.deepEqual(diffProblems([M('rust/core/fuzz/Cargo.lock')], replay([{ ...untouched, head: 'y\n' }])), [`rust/core/fuzz/Cargo.lock: differs from what ${W} writes on the base tree`]);
  // A file the writer rewrites must be in the diff: a release that skipped one lock is not the writer's output.
  assert.deepEqual(diffProblems([M('Cargo.toml')], replay([{ ...lock, head: 'version = "1.0.0"\n' }, toml])), [`Cargo.lock: ${W} rewrites it on the base tree, but this diff leaves it unchanged`]);
  // A Cargo file the base tree does not have: the writer did not write it.
  assert.deepEqual(diffProblems([M('rust/new/Cargo.toml')], replay([lock])), [`rust/new/Cargo.toml: not a Cargo file of the base tree, so ${W} did not write it`]);
  // The writer only rewrites in place.
  for (const status of ['A', 'D']) {
    assert.deepEqual(diffProblems([{ status, path: 'Cargo.lock' }], replay([lock])), [`Cargo.lock: status ${status}; ${W} only rewrites Cargo files in place`], status);
  }
});

test('DIFF FAIL CLOSED: no replay, a throwing replay or an empty one refuses every Cargo edit', () => {
  const W = 'scripts/sync-versions.js';
  const entries = [{ status: 'M', path: 'Cargo.toml' }, { status: 'M', path: 'Cargo.lock' }];
  const cases = [
    [{ show: () => '' }, 'no replay available'],
    [{ show: () => '', cargoReplay: () => { throw new Error('scripts/sync-versions.js exited 1: boom\nmore'); } }, 'scripts/sync-versions.js exited 1: boom'],
    [{ show: () => '', cargoReplay: () => null }, 'the replay did not return a list of Cargo files'],
  ];
  for (const [git, why] of cases) {
    assert.deepEqual(diffProblems(entries, git), entries.map((e) => `${e.path}: replaying ${W} failed (${why}), so the Cargo edit cannot be judged`), why);
    // With no Cargo file in the diff the failure still refuses (#10048 review).
    assert.deepEqual(diffProblems([{ status: 'D', path: '.changeset/brave-cats-sing.md' }], git), [`Cargo files: replaying ${W} failed (${why}), so whether this release owes a Cargo rewrite cannot be judged`], why);
  }
  // A base tree with no Cargo file: Cargo edits are files the writer did not write.
  assert.deepEqual(diffProblems(entries, { show: () => '', cargoReplay: () => [] }), entries.map((e) => `${e.path}: not a Cargo file of the base tree, so ${W} did not write it`));
});

test('DIFF: a diff with no Cargo file still runs the replay; one that owes a Cargo rewrite runs full (#10048 review)', () => {
  const W = 'scripts/sync-versions.js';
  let ran = 0;
  const entries = [{ status: 'D', path: '.changeset/brave-cats-sing.md' }];
  const stale = { path: 'Cargo.toml', replayed: 'version = "2.0.0"\n', head: 'version = "1.0.0"\n' };
  assert.deepEqual(diffProblems(entries, { show: () => '', cargoReplay: () => { ran++; return [stale]; } }), [`Cargo.toml: ${W} rewrites it on the base tree, but this diff leaves it unchanged`]);
  assert.equal(ran, 1, 'the replay ran');
  assert.deepEqual(diffProblems(entries, { show: () => '', cargoReplay: () => [{ ...stale, replayed: stale.head }] }), [], 'nothing owed: lean');
});

test('DIFF: a deleted .changeset file that changesets ignores is not a consumed changeset', () => {
  // The same ignore list @changesets/read uses (scripts/lib/pending-changesets.mjs).
  for (const path of ['.changeset/README.md', '.changeset/readme.md', '.changeset/AGENTS.md', '.changeset/CLAUDE.md', '.changeset/.hidden.md']) {
    assert.deepEqual(diffProblems([{ status: 'D', path }], fakeGit({})), [`${path}: not a release file`], path);
  }
  assert.deepEqual(diffProblems([{ status: 'D', path: '.changeset/brave-cats-sing.md' }], fakeGit({})), []);
});

test('DIFF: a package.json/CHANGELOG.md pair outside a workspace package is not a release bump (#9783 review)', () => {
  for (const dir of ['tests/fixtures/foo', 'docs/sample', 'packages/x/fixtures/y', 'apps']) {
    const files = { [`${dir}/package.json`]: { before: pkg('1.0.0'), after: pkg('1.0.1') } };
    const problems = diffProblems([{ status: 'M', path: `${dir}/package.json` }, { status: 'M', path: `${dir}/CHANGELOG.md` }], fakeGit(files));
    assert.deepEqual(problems, [
      `${dir}/package.json: not a workspace package (pnpm-workspace.yaml), so changesets did not bump it`,
      `${dir}/CHANGELOG.md: not in a workspace package (pnpm-workspace.yaml), so changesets did not write it`,
    ], dir);
  }
  for (const dir of ['packages/x', 'apps/viewer', 'examples/basic']) {
    const files = { [`${dir}/package.json`]: { before: pkg('1.0.0'), after: pkg('1.0.1') } };
    assert.deepEqual(diffProblems([{ status: 'M', path: `${dir}/package.json` }, { status: 'M', path: `${dir}/CHANGELOG.md` }], fakeGit(files)), [], dir);
  }
});

test('DIFF: the workspace package globs are pnpm-workspace.yaml\'s', () => {
  const workspace = parse(readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8'));
  assert.deepEqual([...WORKSPACE_PACKAGE_GLOBS].sort(), [...workspace.packages].sort());
  for (const g of WORKSPACE_PACKAGE_GLOBS) assert.match(g, /^[a-z]+\/\*$/, `${g}: the rule handles only one-level globs`); // @source-text-assertion-ok subject is the exported glob list
});

test('DIFF: everything that is not a version bump is named', () => {
  // Each package.json moves `version` and has a changed CHANGELOG.md beside
  // it, so it is rejected for what else it changed, not for a missing pair or
  // an unmoved version (#9783 review: test-that-cannot-fail).
  const files = {
    'packages/a/package.json': { before: pkg('1.0.0'), after: pkg('1.1.0', { exports: { '.': './dist/index.js' } }) },
    'packages/b/package.json': { before: pkg('1.0.0'), after: JSON.stringify({ ...JSON.parse(pkg('1.1.0')), dependencies: { '@ifc-lite/core': 'workspace:*', lodash: '^4.1.0' } }) },
    'packages/c/package.json': { before: pkg('1.0.0'), after: JSON.stringify({ ...JSON.parse(pkg('1.1.0')), dependencies: { '@ifc-lite/core': 'file:../x', lodash: '^4.0.0' } }) },
    'packages/d/package.json': { before: '{', after: '{}' },
  };
  const entries = [
    { status: 'A', path: '.changeset/new.md' },
    { status: 'M', path: '.changeset/config.json' },
    { status: 'M', path: 'scripts/rust-major-offset.mjs' },
    { status: 'D', path: 'packages/x/CHANGELOG.md' },
    { status: 'A', path: 'packages/y/package.json' },
    ...['a', 'b', 'c', 'd'].flatMap((p) => [{ status: 'M', path: `packages/${p}/package.json` }, { status: 'M', path: `packages/${p}/CHANGELOG.md` }]),
    { status: 'A', path: 'docs/CHANGELOG.md' },
  ];
  const problems = diffProblems(entries, fakeGit(files));
  const unreadable = problems.find((l) => l.startsWith('packages/d/package.json: unreadable (')); // @source-text-assertion-ok subject is the returned problem list
  assert.ok(unreadable, problems.join('\n'));
  assert.deepEqual(problems.filter((l) => l !== unreadable), [
    '.changeset/new.md: a changeset may only be consumed (deleted)',
    '.changeset/config.json: not a release file',
    'scripts/rust-major-offset.mjs: not a release file',
    'packages/x/CHANGELOG.md: status D',
    'packages/y/package.json: status A',
    'packages/a/package.json: `exports` changed',
    'packages/b/package.json: `dependencies` changed',
    'packages/c/package.json: `dependencies` changed',
    'docs/CHANGELOG.md: not in a workspace package (pnpm-workspace.yaml), so changesets did not write it',
  ]);
  assert.deepEqual(diffProblems([], fakeGit({})), ['the diff is empty or unreadable']);
});

const verify = (over = {}) => verifyReleaseLane({ ...BASE, lane: 'lean', needs: needsJson('skipped', Object.fromEntries(LEAN_KEPT_JOBS.map((j) => [j, 'success']))), ...over });

test('VERIFY: a justified lean run passes and names what it skipped', () => {
  const v = verify();
  assert.equal(v.ok, true, v.lines.join('\n'));
  assert.ok(v.lines.some((l) => l.includes('`viewer-tests`'))); // @source-text-assertion-ok subject is the returned summary
});

test('VERIFY: a lean run the inputs do not justify fails', () => {
  for (const c of [{ mode: 'off' }, { mode: 'shadow' }, { headRepo: 'fork/r' }, { event: 'merge_group' }, { headRef: 'feature' }, { diff: () => ['x: not a release file'] }, { mergify: () => '' }]) {
    const v = verify(c);
    assert.equal(v.ok, false, JSON.stringify(c));
    assert.match(v.lines.join('\n'), /UNJUSTIFIED_RELEASE_LANE/); // @source-text-assertion-ok subject is the returned verdict
  }
});

test('VERIFY: a lean run whose kept jobs did not all succeed fails, since skipped passes the map', () => {
  for (const [job, r] of [['release-pr', 'skipped'], ['release-pr', 'failure'], ['release-pr', 'cancelled'], ['rust-semver', 'skipped'], ['silent-revert', 'skipped']]) {
    const v = verify({ needs: needsJson('skipped', { ...Object.fromEntries(LEAN_KEPT_JOBS.map((j) => [j, 'success'])), [job]: r }) });
    assert.equal(v.ok, false, `${job}=${r}`);
    assert.match(v.lines.join('\n'), /RELEASE_CHECKS_DID_NOT_PASS/); // @source-text-assertion-ok subject is the returned verdict
  }
});

test('VERIFY: shadow reports, and flags a failure the lean lane would defer', () => {
  const clean = verify({ mode: 'shadow', lane: 'full', needs: needsJson() });
  assert.equal(clean.ok, true);
  assert.match(clean.lines.join('\n'), /None of them failed\. The lean lane \(with CI_RELEASE_LANE=on\) would reach the same verdict/); // @source-text-assertion-ok subject is the returned summary
  const missed = verify({ mode: 'shadow', lane: 'full', needs: needsJson('success', { 'viewer-tests': 'failure', 'rust-semver': 'failure' }) });
  assert.equal(missed.ok, true, 'shadow reports; the map judges the failure');
  assert.match(missed.lines.join('\n'), /The lean lane \(with CI_RELEASE_LANE=on\) would defer a failure to the merge queue: viewer-tests\.$/); // @source-text-assertion-ok kept lanes are not listed as deferred
  // The aggregate rejects every result but success and skipped (#9783 review).
  for (const r of ['cancelled', '']) {
    const v = verify({ mode: 'shadow', lane: 'full', needs: needsJson('success', { 'viewer-tests': r }) });
    assert.match(v.lines.join('\n'), /would defer a failure to the merge queue: viewer-tests\.$/, r); // @source-text-assertion-ok subject is the returned summary
  }
  const skipped = verify({ mode: 'shadow', lane: 'full', needs: needsJson('success', { 'viewer-tests': 'skipped' }) });
  assert.match(skipped.lines.join('\n'), /None of them failed\./); // @source-text-assertion-ok subject is the returned summary
});

test('VERIFY: a full run passes; a missing decision is reported; bad NEEDS and stale job lists fail', () => {
  assert.equal(verify({ lane: 'full', needs: needsJson() }).ok, true);
  assert.match(verify({ lane: '', needs: needsJson() }).lines.join('\n'), /decision step failed or is missing/); // @source-text-assertion-ok subject is the returned summary
  assert.equal(verify({ needs: 'nope' }).ok, false);
  const stale = JSON.parse(needsJson());
  delete stale['release-pr'];
  assert.equal(verify({ needs: JSON.stringify(stale) }).ok, false);
});

// ---------------------------------------------------------------- the CLI on a real repo

function repo(change) {
  const dir = mkdtempSync(join(TMP, 'repo-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  g('init', '-q');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  writeFileSync(join(dir, '.mergify.yml'), MERGIFY);
  mkdirSync(join(dir, 'packages/x'), { recursive: true });
  mkdirSync(join(dir, '.changeset'));
  writeFileSync(join(dir, 'packages/x/package.json'), `${pkg('1.0.0')}\n`);
  writeFileSync(join(dir, 'packages/x/CHANGELOG.md'), '# x\n');
  writeFileSync(join(dir, '.changeset/brave-owls.md'), '---\n"@ifc-lite/x": minor\n---\n\nx\n');
  writeFileSync(join(dir, 'src.ts'), 'export {};\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  change(dir);
  g('add', '-A');
  g('commit', '-qm', 'head');
  return dir;
}

const versionBump = (dir) => {
  writeFileSync(join(dir, 'packages/x/package.json'), `${pkg('1.1.0')}\n`);
  writeFileSync(join(dir, 'packages/x/CHANGELOG.md'), '# x\n\n## 1.1.0\n');
  unlinkSync(join(dir, '.changeset/brave-owls.md'));
};

function cli(args, env, cwd) {
  const out = join(TMP, `out-${Math.random().toString(36).slice(2)}`);
  writeFileSync(out, '');
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, GITHUB_EVENT_NAME: 'pull_request', CI_RELEASE_LANE: 'on', HEAD_REF: RELEASE_HEAD_REF, HEAD_REPO: 'o/r', REPO: 'o/r', BASE_REF: 'main', PR_LABELS: '["mergify-trial"]', PR_DRAFT: 'false', ...env },
  });
  const outputs = Object.fromEntries(readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => l.split('=')));
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, outputs };
}

test('CLI --decide on a real version-bump commit: lean; shadow reports; one more source file says why not lean', () => {
  const lean = cli(['--decide'], {}, repo(versionBump));
  assert.equal(lean.code, 0, lean.stderr);
  assert.deepEqual(lean.outputs, { lane: 'lean' });
  assert.deepEqual(cli(['--decide'], { CI_RELEASE_LANE: 'shadow' }, repo(versionBump)).outputs, { lane: 'full' });
  const mixed = cli(['--decide'], {}, repo((d) => { versionBump(d); writeFileSync(join(d, 'src.ts'), 'export const x = 1;\n'); }));
  assert.deepEqual(mixed.outputs, { lane: 'full' });
  assert.match(mixed.stdout, /src\.ts: not a release file/); // @source-text-assertion-ok subject is the CLI's printed reason
  const unlabelled = cli(['--decide'], { PR_LABELS: '[]' }, repo(versionBump));
  assert.match(unlabelled.stdout, /lacks `mergify-trial`/); // @source-text-assertion-ok subject is the CLI's printed reason
});

test('CLI FAIL CLOSED: no GITHUB_OUTPUT writes nothing and exits 1; --verify exits 1 on an unjustified lean', () => {
  const dir = repo(versionBump);
  assert.equal(cli(['--decide'], { GITHUB_OUTPUT: '' }, dir).code, 1);
  assert.equal(cli([], {}, dir).code, 1);
  const needs = needsJson('skipped', Object.fromEntries(LEAN_KEPT_JOBS.map((j) => [j, 'success'])));
  assert.equal(cli(['--verify'], { LANE: 'lean', NEEDS: needs }, dir).code, 0, 'justified');
  // Under shadow no lean output can be justified.
  assert.equal(cli(['--verify'], { CI_RELEASE_LANE: 'shadow', LANE: 'lean', NEEDS: needs }, dir).code, 1);
  assert.equal(cli(['--verify'], { LANE: 'full', NEEDS: needsJson() }, dir).code, 0);
});

/** A release-shaped repo with Rust crates: 22 workspace packages (the
 * writer's package floor is 20), a Cargo workspace with two members, both
 * locks, and the offset file. `change` runs on the head after `changeset
 * version` would have run (p0 bumped, its CHANGELOG written, the changeset
 * consumed), so it decides how the Cargo files get written. */
const SYNC = join(HERE, 'sync-versions.js');
function cargoRepo(change) {
  return repo((dir) => {
    // The base commit of `repo` has none of this; add it as part of the base by amending.
    const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'root', private: true, version: '6.0.1' }, null, 2)}\n`);
    writeFileSync(join(dir, 'rust-major-offset.json'), '{"majorOffset": 0}\n');
    for (let i = 0; i < 22; i++) {
      mkdirSync(join(dir, `packages/p${i}`), { recursive: true });
      writeFileSync(join(dir, `packages/p${i}/package.json`), `${JSON.stringify({ name: `p${i}`, version: i === 0 ? '6.0.1' : '0.1.0' })}\n`);
      writeFileSync(join(dir, `packages/p${i}/CHANGELOG.md`), `# p${i}\n`);
    }
    writeFileSync(join(dir, 'Cargo.toml'), '[workspace]\nmembers = ["rust/core", "rust/geometry"]\n\n[workspace.package]\nversion = "6.0.1"\n\n[workspace.dependencies]\nifc-lite-core = { version = "6.0.1", path = "rust/core" }\nifc-lite-geometry = { version = "6.0.1", path = "rust/geometry" }\n');
    for (const m of ['core', 'geometry']) {
      mkdirSync(join(dir, `rust/${m}`), { recursive: true });
      writeFileSync(join(dir, `rust/${m}/Cargo.toml`), `[package]\nname = "ifc-lite-${m}"\nversion.workspace = true\n`);
    }
    const members = ['core', 'geometry'].map((m) => `[[package]]\nname = "ifc-lite-${m}"\nversion = "6.0.1"\n`).join('\n');
    const serde = '\n[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n';
    writeFileSync(join(dir, 'Cargo.lock'), `version = 4\n\n${members}${serde}`);
    mkdirSync(join(dir, 'rust/python'), { recursive: true });
    writeFileSync(join(dir, 'rust/python/Cargo.lock'), `version = 4\n\n[[package]]\nname = "ifc-lite-python"\nversion = "4.5.0"\n\n${members}`);
    g('add', '-A');
    g('commit', '-q', '--amend', '--no-edit');
    // Now the head: what `changeset version` writes, then `change`.
    versionBump(dir);
    writeFileSync(join(dir, 'packages/p0/package.json'), `${JSON.stringify({ name: 'p0', version: '6.1.0' })}\n`);
    writeFileSync(join(dir, 'packages/p0/CHANGELOG.md'), '# p0\n\n## 6.1.0\n');
    change(dir);
  });
}
const runWriter = (dir) => execFileSync(process.execPath, [SYNC, '--root', dir], { encoding: 'utf8' });

test('CLI --decide on a real Rust release: the writer\'s own Cargo output goes lean; any other Cargo byte runs full', () => {
  const release = cargoRepo(runWriter);
  // The fixture really moves the crates, so this exercises the replay, not an empty Cargo diff.
  const moved = execFileSync('git', ['diff', '--name-only', 'HEAD~1', 'HEAD'], { cwd: release, encoding: 'utf8' }).split('\n');
  for (const f of ['Cargo.toml', 'Cargo.lock', 'rust/python/Cargo.lock']) assert.equal(moved.includes(f), true, `the fixture release rewrites ${f}`); // @source-text-assertion-ok mutation anchor guard, not a subject assertion: the fixture must really move the Cargo files
  const lean = cli(['--decide'], {}, release);
  assert.equal(lean.code, 0, lean.stderr);
  assert.deepEqual(lean.outputs, { lane: 'lean' }, lean.stdout);
  const needs = needsJson('skipped', Object.fromEntries(LEAN_KEPT_JOBS.map((j) => [j, 'success'])));
  assert.equal(cli(['--verify'], { LANE: 'lean', NEEDS: needs }, release).code, 0, 'the aggregate re-derives the same verdict');

  const comment = cli(['--decide'], {}, cargoRepo((d) => { runWriter(d); writeFileSync(join(d, 'Cargo.toml'), `${readFileSync(join(d, 'Cargo.toml'), 'utf8')}# extra\n`); }));
  assert.deepEqual(comment.outputs, { lane: 'full' });
  assert.match(comment.stdout, /Cargo\.toml: differs from what scripts\/sync-versions\.js writes on the base tree/); // @source-text-assertion-ok subject is the CLI's printed reason
  const skippedLock = cli(['--decide'], {}, cargoRepo((d) => {
    const before = readFileSync(join(d, 'rust/python/Cargo.lock'));
    runWriter(d);
    writeFileSync(join(d, 'rust/python/Cargo.lock'), before);
  }));
  assert.deepEqual(skippedLock.outputs, { lane: 'full' });
  assert.match(skippedLock.stdout, /rust\/python\/Cargo\.lock: scripts\/sync-versions\.js rewrites it on the base tree, but this diff leaves it unchanged/); // @source-text-assertion-ok subject is the CLI's printed reason
  const registry = cli(['--decide'], {}, cargoRepo((d) => {
    runWriter(d);
    writeFileSync(join(d, 'Cargo.lock'), readFileSync(join(d, 'Cargo.lock'), 'utf8').replace('version = "1.0.0"', 'version = "1.0.1"'));
  }));
  assert.deepEqual(registry.outputs, { lane: 'full' });
  assert.match(registry.stdout, /Cargo\.lock: differs from what/); // @source-text-assertion-ok subject is the CLI's printed reason
  // npm bumped, Cargo files left as they were: the writer owes them a rewrite (#10048 review).
  const stale = cli(['--decide'], {}, cargoRepo(() => {}));
  assert.deepEqual(stale.outputs, { lane: 'full' });
  assert.match(stale.stdout, /Cargo\.toml: scripts\/sync-versions\.js rewrites it on the base tree, but this diff leaves it unchanged/); // @source-text-assertion-ok subject is the CLI's printed reason
});

// ---------------------------------------------------------------- the wiring

test('WIRING: `changes` decides with continue-on-error and withholds only on the exact `lean`', () => {
  const steps = jobs.changes.steps;
  const at = steps.findIndex((s) => s.id === 'release');
  const step = steps[at];
  assert.equal(step['continue-on-error'], true);
  assert.equal(step.run, 'node scripts/ci-release-lane.mjs --decide');
  for (const id of ['filter', 'tree']) {
    const s = steps.findIndex((x) => x.id === id);
    assert.ok(at < s, `the decision precedes ${id}`);
    assert.match(steps[s].if, /steps\.release\.outputs\.lane != 'lean'/, id); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  }
  assert.match(jobs.changes.outputs.release_lane, /steps\.release\.outputs\.lane \|\| 'full'/); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  // The no-op probe runs after the decision and is told to refuse a lean
  // verdict whenever the lane does not hold now (#9783 review).
  const probe = steps.findIndex((x) => x.id === 'noop');
  assert.ok(at < probe, 'the decision precedes the no-op probe');
  // The literal workflow expression this test pins, not a template string.
  // eslint-disable-next-line no-template-curly-in-string
  assert.equal(steps[probe].env.REFUSE_REPLAY_AFTER, "${{ github.head_ref == 'changeset-release/main' && steps.release.outputs.lane != 'lean' && 'Release PR checks' || '' }}");
  for (const k of ['PR_LABELS', 'PR_DRAFT']) assert.ok(step.env[k], `the decision reads ${k}`);
  for (const [key, job] of Object.entries(jobs)) {
    assert.ok(!/release_lane\s*==\s*'full'/.test(String(job.if ?? '')), `${key} must never gate on release_lane == 'full'`); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  }
});

test('WIRING: every job a lean run keeps is outside the path filter; every other lane is behind it', () => {
  // `changes` withholds its filter outputs, so a lane runs in a lean run only
  // if its `if` does not need one. Pin that the kept set is exactly that set.
  const filterKeys = Object.keys(jobs.changes.outputs).filter((k) => !['noop', 'replay', 'replay_run', 'replay_queue', 'lane', 'batch', 'release_lane', 'wasm_prebuilt'].includes(k)); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  const pathGated = (job) => filterKeys.some((k) => new RegExp(`needs\\.changes\\.outputs\\.${k} == 'true'`).test(String(job.if ?? ''))); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  for (const j of jobs.test.needs) {
    const job = jobs[j];
    const viaDeps = (job.needs ?? []).some?.((n) => n !== 'changes' && jobs[n] && pathGated(jobs[n]));
    // A batch-only job (`batch == 'true' &&`) cannot run lean: lean needs head
    // ref `changeset-release/main`, a queue batch is `mergify/merge-queue/*`.
    const batchOnly = /^needs\.changes\.outputs\.batch == 'true' &&/.test(String(job.if ?? '')); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
    const leanSkips = pathGated(job) || viaDeps || batchOnly || /github\.event_name != 'pull_request'/.test(String(job.if ?? '')) || j === 'release-pr'; // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
    if (LEAN_KEPT_JOBS.includes(j)) assert.ok(j === 'release-pr' || !pathGated(job), `${j} is kept but path-gated`);
    else assert.ok(leanSkips, `${j} would still run in a lean run; add it to LEAN_KEPT_JOBS or gate it`);
  }
});

test('WIRING: release-pr runs the release checks and is judged by the aggregate', () => {
  const job = jobs['release-pr'];
  // Lean runs only, so its success on a head marks a lean verdict (the probe's REFUSE_REPLAY_AFTER).
  assert.equal(job.if, "needs.changes.outputs.release_lane == 'lean' && needs.changes.outputs.noop != 'true'");
  assert.equal(job.name, 'Release PR checks');
  const runs = job.steps.map((s) => s.run).filter(Boolean);
  // No step may be skippable or ignorable: a check that cannot fail would
  // still let release-pr succeed, and its success is what a lean run needs.
  for (const step of job.steps) {
    assert.equal(step['continue-on-error'], undefined, step.name ?? step.uses);
    assert.equal(step.if, undefined, step.name ?? step.uses);
  }
  assert.equal(job['continue-on-error'], undefined);
  // Exactly LEAN_CHECKS, so shadow's --verify runs what a lean run would.
  assert.deepEqual(runs, LEAN_CHECKS);
  // Nothing sets NODE_OPTIONS where the checks run, so leanCheckEnv dropping it changes nothing there.
  for (const env of [WORKFLOW.env, job.env, jobs.test.env, ...job.steps.map((s) => s.env), jobs.test.steps.find((s) => s.run === 'node scripts/ci-release-lane.mjs --verify').env]) assert.equal(env?.NODE_OPTIONS, undefined);
  // A `node --test` check names its TAP reporter, so the shadow report can read a failure's message.
  for (const check of LEAN_CHECKS.filter((c) => /\bnode --test\b/.test(c))) assert.ok(check.includes('--test-reporter=tap --test-reporter-destination=stdout'), check); // @source-text-assertion-ok subject is the exported command list
  // The examples check selects tests by title: it must run exactly the sanity
  // test and every example's range test, nothing else (the #5960 test needs
  // node_modules, which release-pr does not install) (#9783 review).
  const examples = LEAN_CHECKS.find((c) => c.includes('examples-current.test.mjs')); // @source-text-assertion-ok picks a command from the exported list, not source text
  // The runner's own env; pass or fail does not matter here (a stale pin is
  // the repo's state, which examples-current reports), only what was selected.
  const tap = boundedSpawnSync('bash', ['-c', examples], { cwd: REPO_ROOT, encoding: 'utf8', env: leanCheckEnv(process.env), timeout: 30_000 });
  assert.equal(tap.error, undefined, String(tap.error));
  // Only tests that ran count: a filtered one may print as `ok N - <title> # SKIP`
  // (not seen on Node 22.14 or 26.7, which omit it; older Node unproven), which
  // parseNodeTap drops (ci-shard-retry.test.mjs pins that); a cancelled one did not finish.
  const { passed, failures } = parseNodeTap(tap.stdout);
  const ran = [...passed, ...failures.filter((f) => !/^(cancelledByParent|testTimeoutFailure)$/.test(f.failureType ?? '')).map((f) => f.path)]; // @source-text-assertion-ok subject is the test run's own TAP output, parsed
  // A non-zero exit must be explained by a failed test, never by a crash.
  assert.ok(tap.status === 0 || failures.length > 0, tap.stdout + tap.stderr);
  const exampleDirs = readdirSync(join(REPO_ROOT, 'examples')).filter((d) => existsSync(join(REPO_ROOT, 'examples', d, 'package.json')));
  const expected = ['found the examples and the workspace packages', ...exampleDirs.map((dir) => `${dir}: @ifc-lite registry ranges target the current or previous workspace major`)];
  assert.deepEqual(ran.sort(), expected.sort(), tap.stdout + tap.stderr);
  // They need no history and no install (#9783 review).
  assert.equal(job.steps[0].with['fetch-depth'], undefined);
  assert.ok(!job.steps.some((st) => /pnpm/.test(String(st.uses ?? st.run ?? ''))), 'no pnpm in release-pr'); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  assert.ok(jobs.test.needs.includes('release-pr')); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  const verifyStep = jobs.test.steps.find((s) => s.run === 'node scripts/ci-release-lane.mjs --verify');
  const gateAt = jobs.test.steps.findIndex((s) => s.name === 'Gate on dependencies');
  assert.ok(jobs.test.steps.indexOf(verifyStep) < gateAt); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  assert.match(verifyStep.if, /needs\.changes\.outputs\.release_lane == 'lean'/); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  const checkout = jobs.test.steps[jobs.test.steps.indexOf(verifyStep) - 1];
  assert.equal(checkout.with['fetch-depth'], 2, 'verify re-reads HEAD~1');
  assert.equal(checkout.if, verifyStep.if);
});

test('leanCheckEnv: no parent test context and no inherited NODE_OPTIONS (#9783 review)', () => {
  assert.deepEqual(leanCheckEnv({ PATH: '/bin', NODE_TEST_CONTEXT: 'child', NODE_OPTIONS: '--test-skip-pattern=registry --test-reporter=spec' }), { PATH: '/bin' });
});

test('WIRING: release.yml queues the release PR only while CI_RELEASE_LANE is exactly `on` (#9783)', () => {
  // Labelling makes the `release` queue take AND merge the release PR, which
  // publishes; `shadow` must stay a pure measurement.
  const steps = RELEASE_WORKFLOW.jobs.release.steps;
  const at = steps.findIndex((s) => s.uses?.startsWith('changesets/action@')); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  assert.ok(at >= 0, 'release.yml has a changesets/action step');
  const step = steps.find((s) => s.name === 'Queue the release PR (CI_RELEASE_LANE=on)');
  assert.ok(step, 'the labelling step exists');
  assert.ok(steps.indexOf(step) > at, 'it runs after changesets/action has opened or updated the PR'); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  // Held off only by the release cadence (scripts/ci-release-cadence.test.mjs pins that half).
  assert.equal(step.if, "steps.changesets.outputs.pr-number != '' && vars.CI_RELEASE_LANE == 'on' && vars.CI_RELEASE_CADENCE != 'on'");
  assert.equal(step['continue-on-error'], true, 'a labelling failure never fails a release run');
  // The output names must be ones the pinned changesets/action declares: a
  // name it never sets reads as empty, and the step silently never runs
  // (`pullRequestNumber` did, #9783 review). Bumping the action fails here
  // until this list is refreshed from its action.yml at the new SHA.
  const CHANGESETS_ACTION = { sha: 'ae32849d5ba541f9ae29e40e22a623bc13562f51', outputs: ['published', 'published-packages', 'has-changesets', 'pr-number'] };
  assert.equal(steps[at].uses.split('@')[1].split(/\s/)[0], CHANGESETS_ACTION.sha, 'refresh CHANGESETS_ACTION.outputs from the new action.yml');
  // Comment lines are prose, not reads.
  const releaseCode = RELEASE_WORKFLOW_TEXT.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n'); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  const read = [...releaseCode.matchAll(/steps\.changesets\.outputs(?:\.([\w-]+)|\[\s*['"]([^'"]+)['"]\s*\])/g)].map((m) => m[1] ?? m[2]); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  assert.ok(read.includes('pr-number'));
  for (const name of read) assert.ok(CHANGESETS_ACTION.outputs.includes(name), `release.yml reads steps.changesets.outputs.${name}, which changesets/action does not declare`);
  // The label the queue's entry rule requires, read from .mergify.yml, not restated.
  const entry = parse(MERGIFY).pull_request_rules.find((r) => r.actions?.queue?.name === 'release');
  const label = entry.conditions.find((c) => c.startsWith('label=')).slice('label='.length); // @source-text-assertion-ok workflow wiring pin: the subject IS the YAML
  assert.equal(step.run, `gh pr edit "$PR" --repo "$REPO" --add-label ${label}`);
});
