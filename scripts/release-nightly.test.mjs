/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Nightly snapshot releases: the green-commit walk, the publish-plan vet, the
 * CLI against injected reads, and the wiring in release.yml,
 * release-pr-freshness.yml and .changeset/config.json.
 *
 * Run: node --test scripts/release-nightly.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import {
  CI_GATE,
  alreadyPublished,
  isNightlyOf,
  latestVerdict,
  pickGreenCommit,
  run,
  vetPlan,
} from './release-nightly.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = (name) => parse(readFileSync(join(REPO_ROOT, '.github/workflows', name), 'utf8'));

const TMP = mkdtempSync(join(tmpdir(), 'release-nightly-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));

const SHA = '1d07f1448a0b7c3e9d2f00000000000000000000';
const OTHER = 'abcdef0123456789abcdef0123456789abcdef01';
const nightly = (v, sha = SHA) => `${v}-nightly-20261214135630.g${sha.slice(0, 7)}`;
const entry = (name, version, extra = {}) => ({ kind: 'publish', name, version, access: 'public', tag: 'latest', ...extra });

test('latestVerdict: the newest run decides, and no run is absent', () => {
  assert.equal(latestVerdict([]), 'absent');
  assert.equal(latestVerdict([
    { started_at: '2026-12-14T10:00:00Z', conclusion: 'success' },
    { started_at: '2026-12-14T11:00:00Z', conclusion: 'failure' },
  ]), 'failure');
  assert.equal(latestVerdict([{ started_at: '2026-12-14T10:00:00Z', conclusion: null, status: 'in_progress' }]), 'in_progress');
});

test('pickGreenCommit: walks first parents to the newest green commit', () => {
  const parents = { c3: 'c2', c2: 'c1', c1: null };
  const verdicts = { c3: 'in_progress', c2: 'failure', c1: 'success' };
  const got = pickGreenCommit({ tip: 'c3', parentOf: (s) => parents[s], verdictOf: (s) => verdicts[s] });
  assert.equal(got.sha, 'c1');
  assert.deepEqual(got.skipped, [{ sha: 'c3', verdict: 'in_progress' }, { sha: 'c2', verdict: 'failure' }]);
  assert.equal(pickGreenCommit({ tip: 'c1', parentOf: (s) => parents[s], verdictOf: () => 'success' }).sha, 'c1');
});

test('pickGreenCommit: none green within the walk, or a root reached, is null', () => {
  let reads = 0;
  const deep = pickGreenCommit({ tip: 'x', parentOf: () => 'x', verdictOf: () => { reads++; return 'failure'; }, max: 5 });
  assert.equal(deep.sha, null);
  assert.equal(reads, 5);
  assert.equal(pickGreenCommit({ tip: 'r', parentOf: () => null, verdictOf: () => 'absent' }).sha, null);
});

test('isNightlyOf: only a nightly of that exact commit', () => {
  assert.equal(isNightlyOf(nightly('2.0.0'), SHA), true);
  assert.equal(isNightlyOf(nightly('2.0.0', OTHER), SHA), false);
  assert.equal(isNightlyOf('2.0.0', SHA), false);
  assert.equal(isNightlyOf('2.0.0-beta.1', SHA), false);
  assert.equal(isNightlyOf('2.0.0-nightly-2026121413.g1d07f14', SHA), false);
  assert.equal(isNightlyOf(null, SHA), false);
});

test('vetPlan: retags every entry to nightly and keeps the dependency chunks', () => {
  const plan = [[entry('@ifc-lite/data', nightly('7.2.1'))], [entry('@ifc-lite/geo', nightly('0.2.1')), entry('@ifc-lite/lca', nightly('0.2.0'))]];
  const got = vetPlan({ plan, sha: SHA, privateNames: new Set() });
  assert.deepEqual(got.problems, []);
  assert.deepEqual(got.plan.map((c) => c.map((e) => `${e.name}:${e.tag}`)), [['@ifc-lite/data:nightly'], ['@ifc-lite/geo:nightly', '@ifc-lite/lca:nightly']]);
  assert.equal(got.releases.length, 3);
  // The input plan is not mutated.
  assert.equal(plan[0][0].tag, 'latest');
});

test('vetPlan: refuses a stable version, another commit, a private package and a git-tag entry', () => {
  const plan = [[
    entry('@ifc-lite/stable', '1.2.3'),
    entry('@ifc-lite/old', nightly('1.0.0', OTHER)),
    entry('@ifc-lite/secret', nightly('0.1.0')),
    { kind: 'tag-only', name: '@ifc-lite/app', version: '1.0.0' },
  ]];
  const { problems } = vetPlan({ plan, sha: SHA, privateNames: new Set(['@ifc-lite/secret']) });
  assert.equal(problems.length, 4);
  assert.match(problems[0], /@ifc-lite\/stable@1\.2\.3: not a nightly snapshot/);
  assert.match(problems[1], /@ifc-lite\/old@.*not a nightly snapshot of 1d07f1448/);
  assert.match(problems[2], /@ifc-lite\/secret@.*private/);
  assert.match(problems[3], /tag-only entry/);
});

test('alreadyPublished: only when every package already has nightly on this commit', () => {
  const releases = [{ name: 'a' }, { name: 'b' }];
  assert.equal(alreadyPublished({ releases, sha: SHA, nightlyOf: () => nightly('1.0.0') }), true);
  assert.equal(alreadyPublished({ releases, sha: SHA, nightlyOf: (n) => (n === 'a' ? nightly('1.0.0') : nightly('1.0.0', OTHER)) }), false);
  assert.equal(alreadyPublished({ releases, sha: SHA, nightlyOf: () => null }), false);
  assert.equal(alreadyPublished({ releases: [], sha: SHA, nightlyOf: () => nightly('1.0.0') }), false);
});

/** A workspace with one public and one private package, and a GITHUB_OUTPUT file. */
function workspace(name) {
  const root = join(TMP, name);
  for (const [dir, json] of [['pub', { name: '@ifc-lite/pub', version: '1.0.0' }], ['priv', { name: '@ifc-lite/priv', version: '1.0.0', private: true }]]) {
    mkdirSync(join(root, 'packages', dir), { recursive: true });
    writeFileSync(join(root, 'packages', dir, 'package.json'), JSON.stringify(json));
  }
  const env = { GITHUB_OUTPUT: join(root, 'out.txt') };
  writeFileSync(env.GITHUB_OUTPUT, '');
  return { root, env, output: () => readFileSync(env.GITHUB_OUTPUT, 'utf8') };
}

const writePlan = (root, plan) => {
  const file = join(root, 'plan.json');
  writeFileSync(file, JSON.stringify({ version: 1, plan }));
  return file;
};

test('CLI target: writes the green sha, or an empty one with a warning', async () => {
  const w = workspace('target');
  await run(['target'], { env: w.env, target: () => ({ sha: SHA, skipped: [{ sha: OTHER, verdict: 'failure' }] }) });
  assert.equal(w.output(), `sha=${SHA}\n`);
  const none = await run(['target'], { env: w.env, target: () => ({ sha: null, skipped: [] }) });
  assert.ok(none.line.includes(`no commit in the last 40 on main has a green '${CI_GATE}'`), none.line);
  assert.equal(w.output(), `sha=${SHA}\nsha=\n`);
});

test('CLI pending: zero is a skip, the count is written either way', async () => {
  const w = workspace('pending');
  assert.match((await run(['pending'], { env: w.env, cwd: w.root, pending: async () => 0 })).line, /no pending changesets/);
  assert.match((await run(['pending'], { env: w.env, cwd: w.root, pending: async () => 3 })).line, /3 pending changeset/);
  assert.equal(w.output(), 'count=0\ncount=3\n');
});

test('CLI vet: a clean plan is written retagged and publishes', async () => {
  const w = workspace('vet-clean');
  const out = join(w.root, 'vetted.json');
  const r = await run(['vet', '--plan', writePlan(w.root, [[entry('@ifc-lite/pub', nightly('1.0.1'))]]), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, nightlyOf: () => null });
  assert.equal(r.code, 0);
  assert.equal(w.output(), 'publish=true\n');
  const vetted = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(vetted.version, 1);
  assert.deepEqual(vetted.plan, [[entry('@ifc-lite/pub', nightly('1.0.1'), { tag: 'nightly' })]]);
});

test('CLI vet: a private package in the plan fails and writes no plan', async () => {
  const w = workspace('vet-private');
  const out = join(w.root, 'vetted.json');
  const r = await run(['vet', '--plan', writePlan(w.root, [[entry('@ifc-lite/priv', nightly('1.0.1'))]]), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, nightlyOf: () => null });
  assert.equal(r.code, 1);
  assert.equal(w.output(), 'publish=false\n');
  assert.equal(existsSync(out), false);
});

test('CLI vet: skips when every package already has nightly on this commit, and on an empty plan', async () => {
  const w = workspace('vet-skip');
  const out = join(w.root, 'vetted.json');
  const plan = writePlan(w.root, [[entry('@ifc-lite/pub', nightly('1.0.1'))]]);
  const again = await run(['vet', '--plan', plan, '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, nightlyOf: () => nightly('1.0.1') });
  assert.equal(again.code, 0);
  assert.match(again.line, /already names 1d07f1448/);
  const empty = await run(['vet', '--plan', writePlan(w.root, []), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, nightlyOf: () => null });
  assert.match(empty.line, /plan is empty/);
  assert.equal(w.output(), 'publish=false\npublish=false\n');
  assert.equal(existsSync(out), false);
});

test('CLI: unknown mode, missing flag, and a plan of the wrong version throw', async () => {
  const w = workspace('cli-errors');
  await assert.rejects(run(['publish'], { env: w.env }), /usage/);
  await assert.rejects(run(['vet', '--sha', SHA], { env: w.env, cwd: w.root }), /--out <value> is required/);
  const bad = join(w.root, 'bad.json');
  writeFileSync(bad, JSON.stringify({ version: 2, plan: [] }));
  await assert.rejects(run(['vet', '--plan', bad, '--out', join(w.root, 'o.json'), '--sha', SHA], { env: w.env, cwd: w.root }), /version 1 publish plan/);
});

test('CONFIG: the snapshot template produces what isNightlyOf accepts', () => {
  const config = JSON.parse(readFileSync(join(REPO_ROOT, '.changeset/config.json'), 'utf8'));
  assert.equal(config.snapshot.useCalculatedVersion, true);
  // Changesets fills {datetime} with 14 digits and {commit-short} with 7 characters.
  const version = `2.0.0-${config.snapshot.prereleaseTemplate.replace('{tag}', 'nightly').replace('{datetime}', '20261214135630').replace('{commit-short}', SHA.slice(0, 7))}`;
  assert.equal(isNightlyOf(version, SHA), true, version);
});

const release = workflow('release.yml');
const nightlyJob = release.jobs.nightly;
const step = (name) => nightlyJob.steps.find((s) => s.name === name);

test('WIRING: the nightly runs in release.yml, in release-publish, on schedule and dispatch only', () => {
  assert.ok(release.on.schedule?.length === 1, 'one nightly cron');
  assert.equal(release.on.workflow_dispatch.inputs.dry_run.type, 'boolean');
  assert.deepEqual(release.on.push.branches, ['main']);
  // npm trusted publishing matches on this file and this environment.
  assert.equal(nightlyJob.environment, 'release-publish');
  assert.deepEqual(nightlyJob.permissions, { contents: 'read', checks: 'read', 'id-token': 'write' });
  assert.equal(nightlyJob.if, "github.event_name != 'push' && github.ref == 'refs/heads/main'");
  // The stable job and its verifiers stay on push.
  assert.equal(release.jobs.release.if, "github.event_name == 'push'");
  for (const job of ['verify-npm-publish', 'verify-crates-publish']) assert.match(release.jobs[job].if, /github\.event_name == 'push'/, job);
});

test('WIRING: the nightly publishes the vetted pack to nightly, with provenance, and never pushes or tags', () => {
  const runs = nightlyJob.steps.map((s) => s.run ?? '').join('\n');
  assert.match(step('Version the snapshot').run, /^pnpm changeset version --snapshot nightly$/);
  assert.match(step('Plan and vet the publish').run, /release-nightly\.mjs" vet/);
  assert.match(step('Pack').run, /changeset pack --from-publish-plan "\$\{RUNNER_TEMP\}\/nightly\/vetted\.json"/);
  const publish = step('Publish to the nightly dist-tag');
  assert.equal(publish.run, 'pnpm changeset publish --from-pack-dir "${RUNNER_TEMP}/nightly/packs" --no-git-tag');
  assert.equal(publish.env.NPM_CONFIG_PROVENANCE, 'true');
  assert.equal(publish.if, "steps.vet.outputs.publish == 'true' && inputs.dry_run != true");
  assert.doesNotMatch(runs, /git push|git tag|--tag latest|npm dist-tag/);
  // No credential that can push: no PAT, and the checkout keeps none.
  assert.doesNotMatch(JSON.stringify(nightlyJob), /RELEASE_PAT/);
  assert.equal(step('Checkout Repo').with['persist-credentials'], false);
  // The expensive build runs only after the vet said publish.
  const names = nightlyJob.steps.map((s) => s.name);
  assert.ok(names.indexOf('Plan and vet the publish') < names.indexOf('Build Packages'));
  assert.equal(step('Build Packages').if, "steps.vet.outputs.publish == 'true'");
});

test('WIRING: the nightly does not share the stable concurrency group', () => {
  assert.equal(release.concurrency.group, "${{ github.workflow }}-${{ github.event_name == 'push' && github.ref || 'nightly' }}");
});

test('WIRING: release-pr-freshness no longer churns a label on the release PR', () => {
  const script = workflow('release-pr-freshness.yml').jobs.freshness.steps.map((s) => s.run ?? '').join('\n');
  assert.doesNotMatch(script, /version-pr-stale|\/labels/);
  assert.match(script, /gh pr ready "\$\{PR\}" --repo "\$\{REPO\}" --undo/);
});
