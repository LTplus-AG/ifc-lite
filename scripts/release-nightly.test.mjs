/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Nightly snapshot releases: the green-commit walk, the publish-plan vet, the
 * CLI against injected reads, and the wiring in release.yml and
 * .changeset/config.json.
 *
 * Run: node --test scripts/release-nightly.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import {
  CI_GATE,
  alreadyPublished,
  isNightlyOf,
  mainGateVerdict,
  readTarget,
  pickGreenCommit,
  run,
  vetPlan,
} from './release-nightly.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The script under test, named from this file so no literal source path appears here.
const SCRIPT = join('scripts', basename(fileURLToPath(import.meta.url)).replace('.test', ''));
const workflow = (name) => parse(readFileSync(join(REPO_ROOT, '.github/workflows', name), 'utf8'));

const TMP = mkdtempSync(join(tmpdir(), 'release-nightly-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));

const SHA = '1d07f1448a0b7c3e9d2f00000000000000000000';
const OTHER = 'abcdef0123456789abcdef0123456789abcdef01';
const nightly = (v, sha = SHA) => `${v}-nightly-20261214135630.g${sha.slice(0, 7)}`;
const entry = (name, version, extra = {}) => ({ kind: 'publish', name, version, access: 'public', tag: 'latest', ...extra });

// One of main's test.yml push runs, as readTarget's query returns it.
const ciRun = (id, conclusion, extra = {}) => ({ id, check_suite_id: id, run_attempt: 1, status: 'completed', conclusion, created_at: `2026-12-14T1${id}:00:00Z`, ...extra });
// The run read again after the gate: unchanged unless a test says otherwise.
const same = (r) => ({ status: r.status, run_attempt: r.run_attempt });
const gateJobs = (byRun) => ({ id }) => (id in byRun ? { status: 'completed', conclusion: byRun[id] } : null);

test('mainGateVerdict: the latest main run decides, by its gate job; a run in progress is not green', () => {
  assert.equal(mainGateVerdict([], gateJobs({}), same), 'absent');
  assert.equal(mainGateVerdict([ciRun(1, 'failure'), ciRun(2, 'success')], gateJobs({ 1: 'failure', 2: 'success' }), same), 'success');
  assert.equal(mainGateVerdict([ciRun(2, 'failure'), ciRun(1, 'success')], gateJobs({ 1: 'success', 2: 'failure' }), same), 'failure');
  // A re-run of a green run is in progress again.
  assert.equal(mainGateVerdict([ciRun(1, null, { status: 'in_progress' })], gateJobs({ 1: 'success' }), same), 'in_progress');
  // The run decides only through its gate job: a green run whose gate was skipped is not green.
  assert.equal(mainGateVerdict([ciRun(1, 'success')], gateJobs({ 1: 'skipped' }), same), 'skipped');
  // A finished run that never created its gate job (startup failure, cancel) is settled, not pending.
  assert.equal(mainGateVerdict([ciRun(1, 'startup_failure')], gateJobs({}), same), 'startup_failure');
  assert.equal(mainGateVerdict([ciRun(1, 'cancelled')], gateJobs({}), same), 'cancelled');
  // A green run with no gate job: the gate was renamed or removed, never green.
  assert.equal(mainGateVerdict([ciRun(1, 'success')], gateJobs({}), same), 'no-gate');
  // A re-run that started after the listing: the gate just read may be the old attempt's.
  assert.equal(mainGateVerdict([ciRun(1, 'success')], gateJobs({ 1: 'success' }), () => ({ status: 'queued', run_attempt: 2 })), 'queued');
  assert.equal(mainGateVerdict([ciRun(1, 'success')], gateJobs({ 1: 'success' }), () => ({ status: 'completed', run_attempt: 2 })), 'pending');
});

/** The fake GitHub needs jq; without it the readTarget tests skip and say so. */
const NO_JQ = spawnSync('jq', ['--version']).status !== 0 && 'jq not on PATH: the fake GitHub applies readTarget\'s --jq filters with it';

/** A test.yml run as GitHub's API returns it, with fields readTarget does not read. */
const asApi = (r) => ({ id: r.id, name: 'Test', head_sha: r.sha, event: r.event, head_branch: r.branch, check_suite_id: r.suite, run_attempt: r.attempt, status: r.status, conclusion: r.conclusion, created_at: r.created_at, run_number: r.id });

/**
 * A fake `gh api` serving only the endpoints readTarget should call, the way
 * GitHub does: the run listing honours its query filters, and a check suite's
 * check runs are filtered by `check_name` and default to the latest one, and
 * a run reads back its status and attempt. Any other endpoint (the
 * commit-wide check runs, say) throws. Each `runs` entry is a test.yml run
 * whose check suite holds the gate's check runs, oldest first; `onGateRead`
 * can change a run while its gate is being read. Responses carry GitHub's
 * shape, with fields readTarget does not read, and go through the caller's
 * `--jq` with jq (gh uses gojq; the filters here behave the same in both),
 * so a field the filter drops is gone, as with `gh` (#13686: a projection
 * the fake did itself let a dropped `run_attempt` pass).
 */
function fakeGitHub({ main, runs, onGateRead = () => {} }) {
  const respond = (args) => {
    const url = new URL(args[0], 'https://api.github.test/');
    const q = (k) => url.searchParams.get(k);
    if (url.pathname === '/repos/o/r/commits' && q('sha') === 'main') {
      return main.map((sha, i) => ({ sha, node_id: `C_${i}`, parents: main[i + 1] ? [{ sha: main[i + 1], url: 'x' }] : [] }));
    }
    if (url.pathname === '/repos/o/r/actions/workflows/test.yml/runs') {
      const hit = runs.filter((r) => (q('head_sha') ?? r.sha) === r.sha && (q('event') ?? r.event) === r.event && (q('branch') ?? r.branch) === r.branch);
      return { total_count: hit.length, workflow_runs: hit.map(asApi) };
    }
    const runId = /^\/repos\/o\/r\/actions\/runs\/(\d+)$/.exec(url.pathname)?.[1];
    if (runId) return asApi(runs.find((x) => x.id === Number(runId)));
    const suite = /^\/repos\/o\/r\/check-suites\/(\d+)\/check-runs$/.exec(url.pathname)?.[1];
    if (suite) {
      const checkName = args.includes(`check_name=${CI_GATE}`) ? CI_GATE : null;
      const run = runs.find((r) => r.suite === Number(suite));
      onGateRead(run);
      // GitHub's default filter is `latest`; `filter=all` returns every attempt's.
      const named = (run?.gate ?? []).filter((g) => g.name === checkName);
      const latest = args.includes('filter=all') ? named : named.slice(-1);
      return { total_count: latest.length, check_runs: latest.map((g, i) => ({ id: i + 1, ...g, started_at: run.created_at })) };
    }
    throw new Error(`fake GitHub: no endpoint for ${args.join(' ')}`);
  };
  return (args) => {
    const jq = args.indexOf('--jq');
    if (jq < 0) throw new Error(`fake GitHub: readTarget always filters with --jq: ${args.join(' ')}`);
    const out = spawnSync('jq', ['-c', args[jq + 1]], { input: JSON.stringify(respond(args)), encoding: 'utf8' });
    if (out.error || out.status !== 0) throw new Error(`fake GitHub: jq failed on ${args[jq + 1]}: ${out.error?.message ?? out.stderr}`);
    return out.stdout;
  };
}

const gate = (conclusion) => [{ name: CI_GATE, status: 'completed', conclusion }];
// A run's check suite id differs from its run id, as on GitHub.
const fakeRun = (id, sha, event, branch, conclusion, at) => ({ id, suite: id + 900, attempt: 1, status: 'completed', sha, event, branch, conclusion, created_at: `2026-12-14T${at}:00Z`, gate: gate(conclusion) });

test('readTarget: main\'s red push run decides, though newer queue, PR and dispatch runs of the same commit are green', { skip: NO_JQ }, () => {
  const api = fakeGitHub({
    main: [SHA, OTHER],
    runs: [
      fakeRun(11, SHA, 'pull_request', 'feature', 'success', '09:00'),
      fakeRun(12, SHA, 'push', 'main', 'failure', '10:00'),
      fakeRun(13, SHA, 'push', 'gh-readonly-queue/main/pr-1-abc', 'success', '11:00'),
      fakeRun(14, SHA, 'pull_request', 'feature', 'success', '12:00'),
      // On main, but not a push: only `event=push` keeps it out.
      fakeRun(15, SHA, 'workflow_dispatch', 'main', 'success', '13:00'),
      fakeRun(21, OTHER, 'push', 'main', 'success', '08:00'),
    ],
  });
  const got = readTarget({ REPO: 'o/r' }, api);
  assert.deepEqual(got.tip, { sha: SHA, verdict: 'failure' });
  assert.equal(got.sha, OTHER);
});

test('readTarget: a re-run of main\'s push run that failed after a success is red', { skip: NO_JQ }, () => {
  const rerun = { ...fakeRun(12, SHA, 'push', 'main', 'failure', '10:00'), gate: [...gate('success'), ...gate('failure')] };
  const api = fakeGitHub({ main: [SHA], runs: [rerun, fakeRun(13, SHA, 'push', 'gh-readonly-queue/main/pr-1-abc', 'success', '11:00')] });
  assert.deepEqual(readTarget({ REPO: 'o/r' }, api).tip, { sha: SHA, verdict: 'failure' });
  const green = fakeGitHub({ main: [SHA], runs: [fakeRun(12, SHA, 'push', 'main', 'success', '10:00')] });
  assert.deepEqual(readTarget({ REPO: 'o/r' }, green), { tip: { sha: SHA, verdict: 'success' }, sha: SHA, skipped: [] });
});

test('readTarget: a re-run that starts while the gate is read is not green on the old attempt\'s gate', { skip: NO_JQ }, () => {
  const rerunStarts = (r) => Object.assign(r, { status: 'in_progress', attempt: 2 });
  const api = fakeGitHub({ main: [SHA, OTHER], runs: [fakeRun(12, SHA, 'push', 'main', 'success', '10:00'), fakeRun(21, OTHER, 'push', 'main', 'success', '08:00')], onGateRead: (r) => r.sha === SHA && rerunStarts(r) });
  assert.deepEqual(readTarget({ REPO: 'o/r' }, api).tip, { sha: SHA, verdict: 'in_progress' });
  // A re-run that already finished by the re-read: only the attempt number tells.
  const rerunDone = (r) => Object.assign(r, { attempt: 2 });
  const done = fakeGitHub({ main: [SHA, OTHER], runs: [fakeRun(12, SHA, 'push', 'main', 'success', '10:00'), fakeRun(21, OTHER, 'push', 'main', 'success', '08:00')], onGateRead: (r) => r.sha === SHA && rerunDone(r) });
  assert.deepEqual(readTarget({ REPO: 'o/r' }, done).tip, { sha: SHA, verdict: 'pending' });
});

test('pickGreenCommit: walks first parents to the newest green commit', () => {
  const parents = { c3: 'c2', c2: 'c1', c1: null };
  const verdicts = { c3: 'in_progress', c2: 'failure', c1: 'success' };
  const got = pickGreenCommit({ tip: 'c3', parentOf: (s) => parents[s], verdictOf: (s) => verdicts[s] });
  assert.equal(got.sha, 'c1');
  assert.deepEqual(got.tip, { sha: 'c3', verdict: 'in_progress' });
  assert.deepEqual(got.skipped, [{ sha: 'c3', verdict: 'in_progress' }, { sha: 'c2', verdict: 'failure' }]);
  assert.deepEqual(pickGreenCommit({ tip: 'c1', parentOf: (s) => parents[s], verdictOf: () => 'success' }), { tip: { sha: 'c1', verdict: 'success' }, sha: 'c1', skipped: [] });
});

test('pickGreenCommit: none green within the walk, or a root reached, is null', () => {
  let reads = 0;
  const deep = pickGreenCommit({ tip: 'x', parentOf: () => 'x', verdictOf: () => { reads++; return 'failure'; }, max: 5 });
  assert.equal(deep.sha, null);
  assert.equal(reads, 5);
  assert.equal(pickGreenCommit({ tip: 'r', parentOf: () => null, verdictOf: () => 'absent' }).sha, null);
  assert.deepEqual(pickGreenCommit({ tip: 'z', parentOf: () => null, verdictOf: () => 'success', max: 0 }).tip, { sha: 'z', verdict: 'unread' });
});

test('isNightlyOf: only a nightly of that exact commit', () => {
  assert.equal(isNightlyOf(nightly('2.0.0'), SHA), true);
  assert.equal(isNightlyOf(nightly('2.0.0', OTHER), SHA), false);
  assert.equal(isNightlyOf('2.0.0', SHA), false);
  assert.equal(isNightlyOf('2.0.0-beta.1', SHA), false);
  assert.equal(isNightlyOf('2.0.0-nightly-2026121413.g1d07f14', SHA), false);
  assert.equal(isNightlyOf(null, SHA), false);
});

const onNpm = () => ({ latest: '1.0.0' });
const noDeps = () => [];

test('vetPlan: retags every entry to nightly and keeps the dependency chunks', () => {
  const plan = [[entry('@ifc-lite/base', nightly('7.2.1'))], [entry('@ifc-lite/geo', nightly('0.2.1')), entry('@ifc-lite/lca', nightly('0.2.0'))]];
  const got = vetPlan({ plan, sha: SHA, privateNames: new Set(), tagsOf: onNpm, depsOf: noDeps });
  assert.deepEqual(got.problems, []);
  assert.deepEqual(got.dropped, []);
  assert.deepEqual(got.plan.map((c) => c.map((e) => `${e.name}:${e.tag}`)), [['@ifc-lite/base:nightly'], ['@ifc-lite/geo:nightly', '@ifc-lite/lca:nightly']]);
  assert.equal(got.releases.length, 3);
  // The input plan is not mutated.
  assert.equal(plan[0][0].tag, 'latest');
});

test('vetPlan: drops a stable version and a first publish, with every dependent, and keeps the rest', () => {
  const plan = [
    [entry('@ifc-lite/stable', '1.2.3'), entry('@ifc-lite/fresh', nightly('0.1.1')), entry('@ifc-lite/base', nightly('7.2.1'))],
    [entry('@ifc-lite/uses-stable', nightly('2.0.1'))],
    [entry('@ifc-lite/uses-dependent', nightly('3.0.1')), entry('@ifc-lite/geo', nightly('0.2.1'))],
  ];
  const deps = { '@ifc-lite/uses-stable': ['@ifc-lite/stable'], '@ifc-lite/uses-dependent': ['@ifc-lite/uses-stable'], '@ifc-lite/geo': ['@ifc-lite/base'] };
  // lca today: only a staged placeholder on npm, but `latest` exists, so it is not a first publish.
  const tags = { '@ifc-lite/fresh': null, '@ifc-lite/base': { latest: '0.0.0-stage' } };
  const got = vetPlan({ plan, sha: SHA, privateNames: new Set(), tagsOf: (n) => (n in tags ? tags[n] : onNpm()), depsOf: (n) => deps[n] ?? [] });
  assert.deepEqual(got.problems, []);
  assert.deepEqual(got.plan.map((c) => c.map((e) => e.name)), [['@ifc-lite/base'], ['@ifc-lite/geo']]);
  assert.equal(got.dropped.length, 4);
  assert.match(got.dropped.join('\n'), /stable@1\.2\.3: a stable version/);
  assert.match(got.dropped.join('\n'), /fresh@.*not on npm yet/);
  assert.match(got.dropped.join('\n'), /uses-dependent@.*depends on @ifc-lite\/uses-stable/);
});

test('vetPlan: leaves out server-bin, whose binary only the stable release builds', () => {
  const got = vetPlan({ plan: [[entry('@ifc-lite/server-bin', nightly('4.2.3')), entry('@ifc-lite/geo', nightly('0.2.1'))]], sha: SHA, privateNames: new Set(), tagsOf: onNpm, depsOf: noDeps });
  assert.deepEqual(got.plan.flat().map((e) => e.name), ['@ifc-lite/geo']);
  assert.match(got.dropped[0], /server-v<version> GitHub release/);
});

test('vetPlan: a private allowlisted package holds nothing back', () => {
  const plan = [[entry('@ifc-lite/ai', nightly('2.0.1'))]];
  const depsOf = (n) => (n === '@ifc-lite/lca' ? ['@ifc-lite/ai'] : []);
  const vet = (privateNames) => vetPlan({ plan, sha: SHA, privateNames, tagsOf: onNpm, depsOf }).plan.flat().map((e) => e.name);
  assert.deepEqual(vet(new Set()), []);
  assert.deepEqual(vet(new Set(['@ifc-lite/lca'])), ['@ifc-lite/ai']);
});

test('vetPlan: leaves out what create-ifc-lite 1.16.2 pins, with its dependents', () => {
  const plan = [[entry('@ifc-lite/server-client', nightly('6.3.0')), entry('@ifc-lite/geometry', nightly('7.0.0'))], [entry('@ifc-lite/ai', nightly('2.0.1')), entry('@ifc-lite/lca', nightly('0.2.0'))]];
  const deps = { '@ifc-lite/ai': ['@ifc-lite/geometry'] };
  const got = vetPlan({ plan, sha: SHA, privateNames: new Set(), tagsOf: onNpm, depsOf: (n) => deps[n] ?? [] });
  assert.deepEqual(got.plan.flat().map((e) => e.name), ['@ifc-lite/lca']);
  assert.equal(got.dropped.filter((d) => /create-ifc-lite 1\.16\.2/.test(d)).length, 2);
  // Not only the six: what they depend on is held too, and so are its dependents.
  const closure = vetPlan({
    plan: [[entry('@ifc-lite/encoding', nightly('1.0.1'))], [entry('@ifc-lite/export', nightly('3.0.0')), entry('@ifc-lite/lca', nightly('0.2.0'))]],
    sha: SHA, privateNames: new Set(), tagsOf: onNpm,
    depsOf: (n) => ({ '@ifc-lite/parser': ['@ifc-lite/encoding'], '@ifc-lite/export': ['@ifc-lite/encoding'] })[n] ?? [],
  });
  assert.deepEqual(closure.plan.flat().map((e) => e.name), ['@ifc-lite/lca']);
  assert.match(closure.dropped.join('\n'), /@ifc-lite\/encoding@.*: held back/);
});

test('vetPlan: leaves out what was built against a held package\'s unreleased source, except the allowlist', () => {
  const deps = { '@ifc-lite/sdk': ['@ifc-lite/bridge'], '@ifc-lite/bridge': ['@ifc-lite/parser'], '@ifc-lite/lca': ['@ifc-lite/ai'], '@ifc-lite/ai': ['@ifc-lite/parser'] };
  const plan = [[entry('@ifc-lite/sdk', nightly('3.0.0')), entry('@ifc-lite/flow', nightly('1.0.1')), entry('@ifc-lite/lca', nightly('0.2.0'))]];
  const got = vetPlan({ plan, sha: SHA, privateNames: new Set(), tagsOf: onNpm, depsOf: (n) => deps[n] ?? [], stale: new Set(['@ifc-lite/parser']) });
  assert.deepEqual(got.plan.flat().map((e) => e.name), ['@ifc-lite/flow', '@ifc-lite/lca']);
  assert.deepEqual(got.dropped, [`@ifc-lite/sdk@${nightly('3.0.0')}: built against main's @ifc-lite/parser, whose held-back changes are not on npm`]);
  // Nothing stale: the same plan ships whole.
  assert.equal(vetPlan({ plan, sha: SHA, privateNames: new Set(), tagsOf: onNpm, depsOf: (n) => deps[n] ?? [] }).releases.length, 3);
});

test('vetPlan: refuses another commit, a private package and a git-tag entry', () => {
  const plan = [[
    entry('@ifc-lite/old', nightly('1.0.0', OTHER)),
    entry('@ifc-lite/secret', nightly('0.1.0')),
    { kind: 'tag-only', name: '@ifc-lite/app', version: '1.0.0' },
  ]];
  const { problems } = vetPlan({ plan, sha: SHA, privateNames: new Set(['@ifc-lite/secret']), tagsOf: onNpm, depsOf: noDeps });
  assert.equal(problems.length, 3);
  assert.match(problems[0], /@ifc-lite\/old@.*another commit than 1d07f1448/);
  assert.match(problems[1], /@ifc-lite\/secret@.*private/);
  assert.match(problems[2], /tag-only entry/);
});

test('alreadyPublished: only when every package already has nightly on this commit', () => {
  const releases = [{ name: 'a' }, { name: 'b' }];
  assert.equal(alreadyPublished({ releases, sha: SHA, nightlyOf: () => nightly('1.0.0') }), true);
  assert.equal(alreadyPublished({ releases, sha: SHA, nightlyOf: (n) => (n === 'a' ? nightly('1.0.0') : nightly('1.0.0', OTHER)) }), false);
  assert.equal(alreadyPublished({ releases, sha: SHA, nightlyOf: () => null }), false);
  assert.equal(alreadyPublished({ releases: [], sha: SHA, nightlyOf: () => nightly('1.0.0') }), false);
  // The allowlist counts only when nothing else is planned.
  const lcaBehind = (n) => (n === '@ifc-lite/lca' ? nightly('0.2.0', OTHER) : nightly('1.0.0'));
  assert.equal(alreadyPublished({ releases: [...releases, { name: '@ifc-lite/lca' }], sha: SHA, nightlyOf: lcaBehind }), true);
  assert.equal(alreadyPublished({ releases: [{ name: '@ifc-lite/lca' }], sha: SHA, nightlyOf: lcaBehind }), false);
  assert.equal(alreadyPublished({ releases: [{ name: '@ifc-lite/lca' }], sha: SHA, nightlyOf: () => nightly('0.2.0') }), true);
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

/** A prune record: which held packages lost a changeset entry. */
const heldFile = (root, stale = []) => {
  const file = join(root, 'held.json');
  writeFileSync(file, JSON.stringify({ stale }));
  return file;
};

const writePlan = (root, plan) => {
  const file = join(root, 'plan.json');
  writeFileSync(file, JSON.stringify({ version: 1, plan }));
  return file;
};

/** Everything `fn` printed with console.log. */
async function logsOf(fn) {
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { await fn(); } finally { console.log = log; }
  return lines;
}

test('CLI target: writes the sha only when the run\'s commit is main\'s green tip; none green fails', async () => {
  const w = workspace('target');
  const env = { ...w.env, GITHUB_SHA: SHA };
  const green = (sha) => ({ sha, verdict: 'success' });
  const busy = (sha) => ({ sha, verdict: 'in_progress' });
  const skipLine = (tip, verdict) => `main's tip ${tip.slice(0, 9)} is not green ('${CI_GATE}' ${verdict};`;
  await run(['target'], { env, target: () => ({ tip: green(SHA), sha: SHA, skipped: [] }) });
  assert.equal(w.output(), `sha=${SHA}\n`);
  // The run's commit is the tip, still in CI; an older commit is green, but provenance would name the tip.
  const inCi = await run(['target'], { env: { ...w.env, GITHUB_SHA: OTHER }, target: () => ({ tip: busy(OTHER), sha: SHA, skipped: [busy(OTHER)] }) });
  assert.equal(inCi.code, 0);
  assert.ok(inCi.line.includes(skipLine(OTHER, 'in_progress')), inCi.line);
  // The run's commit is green, but main has moved on to a tip still in CI.
  const behind = await run(['target'], { env, target: () => ({ tip: busy(OTHER), sha: SHA, skipped: [busy(OTHER)] }) });
  assert.equal(behind.code, 0);
  assert.ok(behind.line.includes(skipLine(OTHER, 'in_progress')), behind.line);
  // Main has moved on to a tip that is already green: a later run publishes that tip, not this one.
  const superseded = await run(['target'], { env: { ...w.env, GITHUB_SHA: OTHER }, target: () => ({ tip: green(SHA), sha: SHA, skipped: [] }) });
  assert.equal(superseded.code, 0);
  assert.ok(superseded.line.includes(`main's tip is ${SHA.slice(0, 9)}, which is green`), superseded.line);
  // A red tip warns, so a main that stays red is not a string of quiet skips.
  const logged = await logsOf(async () => {
    await run(['target'], { env, target: () => ({ tip: { sha: SHA, verdict: 'failure' }, sha: OTHER, skipped: [{ sha: SHA, verdict: 'failure' }] }) });
    await run(['target'], { env, target: () => ({ tip: { sha: SHA, verdict: 'skipped' }, sha: OTHER, skipped: [{ sha: SHA, verdict: 'skipped' }] }) });
    await run(['target'], { env, target: () => ({ tip: { sha: SHA, verdict: 'no-gate' }, sha: OTHER, skipped: [{ sha: SHA, verdict: 'no-gate' }] }) });
    // Still in CI, or the gate's check run not created yet: routine, no warning.
    await run(['target'], { env, target: () => ({ tip: busy(SHA), sha: OTHER, skipped: [busy(SHA)] }) });
    await run(['target'], { env, target: () => ({ tip: { sha: SHA, verdict: 'absent' }, sha: OTHER, skipped: [{ sha: SHA, verdict: 'absent' }] }) });
  });
  const warning = (verdict) => `::warning title=Nightly waits for a green main::main's tip ${SHA.slice(0, 9)} has '${CI_GATE}' ${verdict}; no nightly until main is green again`;
  assert.deepEqual(logged.filter((m) => m.startsWith('::warning')), [warning('failure'), warning('skipped'), warning('no-gate')]);
  const none = await run(['target'], { env, target: () => ({ tip: busy(SHA), sha: null, skipped: [busy(SHA)] }) });
  assert.equal(none.code, 1);
  assert.ok(none.line.includes(`no commit in the last 40 on main has a green '${CI_GATE}'`), none.line);
  assert.equal(w.output(), `sha=${SHA}\n${'sha=\n'.repeat(9)}`);
});

test('CLI prune: removes the held-back entries, keeps the rest of a mixed changeset, deletes an emptied one', async () => {
  const w = workspace('prune');
  const pkg = (dir, json) => {
    mkdirSync(join(w.root, 'packages', dir), { recursive: true });
    writeFileSync(join(w.root, 'packages', dir, 'package.json'), JSON.stringify(json));
  };
  pkg('geometry', { name: '@ifc-lite/geometry', version: '7.0.0', dependencies: { '@ifc-lite/wasm': 'workspace:^' } });
  pkg('wasm', { name: '@ifc-lite/wasm', version: '3.0.0' });
  pkg('ai', { name: '@ifc-lite/ai', version: '2.0.0', dependencies: { '@ifc-lite/geometry': 'workspace:^' } });
  pkg('lca', { name: '@ifc-lite/lca', version: '0.1.0', dependencies: { '@ifc-lite/ai': 'workspace:^' } });
  pkg('flow', { name: '@ifc-lite/flow', version: '1.0.0' });
  const dir = join(w.root, '.changeset');
  mkdirSync(dir, { recursive: true });
  const changeset = (file, names) => writeFileSync(join(dir, file), `---\n${names.map((n) => `"${n}": minor`).join('\n')}\n---\n\nThe summary.\n\nMore of it.\n`);
  changeset('lca.md', ['@ifc-lite/lca', '@ifc-lite/ai']);
  changeset('wasm.md', ['@ifc-lite/wasm']);
  changeset('mixed.md', ['@ifc-lite/lca', '@ifc-lite/geometry']);
  writeFileSync(join(dir, 'README.md'), '# not a changeset\n');
  changeset('flow.md', ['@ifc-lite/flow']);
  const before = readFileSync(join(dir, 'flow.md'), 'utf8');
  const held = join(w.root, 'nightly', 'held.json');
  // No --out: refused before any changeset is touched.
  await assert.rejects(run(['prune'], { env: w.env, cwd: w.root }), /--out/);
  assert.equal(readFileSync(join(dir, 'lca.md'), 'utf8'), '---\n"@ifc-lite/lca": minor\n"@ifc-lite/ai": minor\n---\n\nThe summary.\n\nMore of it.\n');
  await run(['prune', '--out', held], { env: w.env, cwd: w.root });
  assert.deepEqual(readdirSync(dir).sort(), ['README.md', 'flow.md', 'lca.md', 'mixed.md']);
  assert.equal(readFileSync(join(dir, 'flow.md'), 'utf8'), before);
  // ai is held too: lca, allowlisted, depends on it.
  const lcaOnly = '---\n"@ifc-lite/lca": minor\n---\n\nThe summary.\n\nMore of it.\n';
  assert.equal(readFileSync(join(dir, 'lca.md'), 'utf8'), lcaOnly);
  assert.equal(readFileSync(join(dir, 'mixed.md'), 'utf8'), lcaOnly);
  assert.deepEqual(JSON.parse(readFileSync(held, 'utf8')), { stale: ['@ifc-lite/ai', '@ifc-lite/geometry', '@ifc-lite/wasm'] });
  assert.equal(w.output(), 'count=3\n');
});

test('CLI target --recheck: a built nightly that does not ship warns', async () => {
  const w = workspace('recheck');
  const env = { ...w.env, GITHUB_SHA: SHA };
  const moved = () => ({ tip: { sha: OTHER, verdict: 'in_progress' }, sha: SHA, skipped: [{ sha: OTHER, verdict: 'in_progress' }] });
  const warned = (lines) => lines.filter((l) => l.startsWith('::warning title=Nightly built but not published::'));
  assert.equal(warned(await logsOf(() => run(['target', '--recheck'], { env, target: moved }))).length, 1);
  // The first check skipping is routine, and a recheck that passes is quiet.
  assert.equal(warned(await logsOf(() => run(['target'], { env, target: moved }))).length, 0);
  assert.equal(warned(await logsOf(() => run(['target', '--recheck'], { env, target: () => ({ tip: { sha: SHA, verdict: 'success' }, sha: SHA, skipped: [] }) }))).length, 0);
});

test('`target` and `pending` load with no node_modules anywhere: they run before `pnpm install`', () => {
  const bare = join(TMP, 'no-node-modules');
  cpSync(join(REPO_ROOT, 'scripts'), join(bare, 'scripts'), { recursive: true });
  mkdirSync(join(bare, '.changeset'));
  writeFileSync(join(bare, '.changeset', 'a.md'), '---\n"@x/y": patch\n---\n\nx\n');
  const pending = spawnSync(process.execPath, [SCRIPT, 'pending'], { cwd: bare, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(pending.status, 0, pending.stderr);
  // No REPO: `target` loaded and reached its own input check.
  const target = spawnSync(process.execPath, [SCRIPT, 'target'], { cwd: bare, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(target.status, 1);
  assert.equal(target.stderr.trim(), '[release-nightly] ERROR: REPO (owner/name) is required');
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
  const r = await run(['vet', '--plan', writePlan(w.root, [[entry('@ifc-lite/pub', nightly('1.0.1'))]]), '--held', heldFile(w.root), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, distTags: async () => ({ latest: '1.0.0' }) });
  assert.equal(r.code, 0);
  assert.equal(w.output(), 'publish=true\n');
  const vetted = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(vetted.version, 1);
  assert.deepEqual(vetted.plan, [[entry('@ifc-lite/pub', nightly('1.0.1'), { tag: 'nightly' })]]);
});

test('CLI vet keeps an allowlisted registry pin independent of a held workspace version', async () => {
  const ai = '@ifc-lite/ai';
  const lca = '@ifc-lite/lca';
  const phases = [
    { lane: 'registry-pin', dependencies: { [ai]: '0.2.4' }, keep: true },
    { lane: 'workspace-version', dependencies: { [ai]: '0.2.5' }, keep: false },
    { lane: 'workspace-protocol', dependencies: { [ai]: 'workspace:^' }, keep: false },
    { lane: 'registry-range', dependencies: { [ai]: '^0.2.4' }, keep: false },
  ];
  for (const { lane, dependencies, keep } of phases) {
    const w = workspace(lane);
    for (const [dir, manifest] of [
      ['ai', { name: ai, version: '0.2.5' }],
      ['lca', { name: lca, version: nightly('0.3.0'), dependencies }],
      ['consumer', { name: '@ifc-lite/consumer', version: nightly('1.0.1'), dependencies: { [ai]: '0.2.4' } }],
    ]) {
      const packageDir = join(w.root, 'packages', dir);
      mkdirSync(packageDir, { recursive: true });
      writeFileSync(join(packageDir, 'package.json'), JSON.stringify(manifest));
    }
    const plan = writePlan(w.root, [
      [entry(ai, '0.2.5')],
      [entry(lca, nightly('0.3.0')), entry('@ifc-lite/consumer', nightly('1.0.1'))],
    ]);
    const out = join(w.root, 'vetted.json');
    const result = await run(['vet', '--plan', plan, '--held', heldFile(w.root), '--out', out, '--sha', SHA], {
      env: w.env, cwd: w.root, distTags: async () => ({ latest: '0.2.4' }),
    });
    assert.equal(result.code, 0);
    assert.equal(existsSync(out), keep, lane);
    if (keep) {
      const { plan: vetted } = JSON.parse(readFileSync(out, 'utf8'));
      assert.deepEqual(vetted, [[entry(lca, nightly('0.3.0'), { tag: 'nightly' })]]);
      const verified = await run(['verify', '--plan', out, '--dir', join(w.root, 'verify')], {
        env: w.env, cwd: w.root,
        verify: ({ names }) => {
          assert.deepEqual(names, [lca]);
          return new Map([[lca, 'registry pin failed the clean-install smoke']]);
        },
      });
      assert.equal(verified.outputs.publish, 'false');
      assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).plan, []);
    }
  }
});

test('CLI vet: a package not on npm yet is left out; nothing left means no publish', async () => {
  const w = workspace('vet-first');
  const out = join(w.root, 'vetted.json');
  const r = await run(['vet', '--plan', writePlan(w.root, [[entry('@ifc-lite/pub', nightly('1.0.1'))]]), '--held', heldFile(w.root), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, distTags: async () => null });
  assert.equal(r.code, 0);
  assert.match(r.line, /plan is empty/);
  assert.equal(existsSync(out), false);
});

test('CLI vet: a private package in the plan fails and writes no plan', async () => {
  const w = workspace('vet-private');
  const out = join(w.root, 'vetted.json');
  const r = await run(['vet', '--plan', writePlan(w.root, [[entry('@ifc-lite/priv', nightly('1.0.1'))]]), '--held', heldFile(w.root), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, distTags: async () => ({ latest: '1.0.0' }) });
  assert.equal(r.code, 1);
  assert.equal(w.output(), 'publish=false\n');
  assert.equal(existsSync(out), false);
});

test('CLI vet: skips when every package already has nightly on this commit, and on an empty plan', async () => {
  const w = workspace('vet-skip');
  const out = join(w.root, 'vetted.json');
  const plan = writePlan(w.root, [[entry('@ifc-lite/pub', nightly('1.0.1'))]]);
  const again = await run(['vet', '--plan', plan, '--held', heldFile(w.root), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, distTags: async () => ({ latest: '1.0.0', nightly: nightly('1.0.1') }) });
  assert.equal(again.code, 0);
  assert.match(again.line, /already names 1d07f1448/);
  // An allowlisted package that failed its smoke test on this commit does not make every later run republish the rest.
  const withLca = writePlan(w.root, [[entry('@ifc-lite/pub', nightly('1.0.1')), entry('@ifc-lite/lca', nightly('0.2.0'))]]);
  const lcaBehind = await run(['vet', '--plan', withLca, '--held', heldFile(w.root), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, distTags: async (n) => ({ latest: '1.0.0', nightly: n === '@ifc-lite/lca' ? nightly('0.2.0', OTHER) : nightly('1.0.1') }) });
  assert.match(lcaBehind.line, /already names 1d07f1448/);
  const empty = await run(['vet', '--plan', writePlan(w.root, []), '--held', heldFile(w.root), '--out', out, '--sha', SHA], { env: w.env, cwd: w.root, distTags: async () => ({ latest: '1.0.0' }) });
  assert.match(empty.line, /plan is empty/);
  assert.equal(w.output(), 'publish=false\npublish=false\npublish=false\n');
  assert.equal(existsSync(out), false);
});

test('CLI verify: an allowlisted package that fails its smoke test is left out, with its dependents', async () => {
  const w = workspace('verify');
  const plan = [[entry('@ifc-lite/pub', nightly('1.0.1'), { tag: 'nightly' })], [entry('@ifc-lite/lca', nightly('0.2.0'), { tag: 'nightly' })]];
  const file = writePlan(w.root, plan);
  const calls = [];
  await run(['verify', '--plan', file, '--dir', join(w.root, 'v')], { env: w.env, cwd: w.root, verify: (input) => { calls.push(input.names); return new Map([['@ifc-lite/lca', 'Cannot find export runModelRequest']]); } });
  assert.deepEqual(calls, [['@ifc-lite/lca']]);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).plan, [plan[0]]);
  const passes = await run(['verify', '--plan', writePlan(w.root, plan), '--dir', join(w.root, 'v')], { env: w.env, cwd: w.root, verify: () => new Map() });
  assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'plan.json'), 'utf8')).plan, plan);
  assert.equal(passes.code, 0);
  // Only lca, failing, in the plan: nothing left to publish.
  await run(['verify', '--plan', writePlan(w.root, [plan[1]]), '--dir', join(w.root, 'v')], { env: w.env, cwd: w.root, verify: () => new Map([['@ifc-lite/lca', 'x']]) });
  assert.equal(w.output(), 'publish=true\npublish=true\npublish=false\n');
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

test('#13830 denied manual runs fail before checkout instead of skipping the route job', () => {
  const { route } = release.jobs;
  assert.equal(route.if, undefined);
  const [guard, checkout] = route.steps;
  assert.match(checkout.uses, /^actions\/checkout@/);
  assert.equal(guard.if, undefined);
  assert.equal(guard['continue-on-error'], undefined);
  const run = (env) => spawnSync('bash', ['-eo', 'pipefail', '-c', guard.run], { env, encoding: 'utf8' });
  const owner = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: 'louistrue',
    GITHUB_ACTOR_ID: '78563314', GITHUB_TRIGGERING_ACTOR: 'louistrue' };
  for (const key of ['GITHUB_ACTOR', 'GITHUB_ACTOR_ID', 'GITHUB_TRIGGERING_ACTOR']) {
    for (const value of ['other', '']) {
      const denied = run({ ...owner, [key]: value });
      assert.equal(denied.status, 1, key);
      assert.match(denied.stderr, /::error::/);
    }
  }
  assert.equal(run(owner).status, 0);
  for (const event of ['push', 'schedule']) assert.equal(run({ GITHUB_EVENT_NAME: event }).status, 0);
});

test('WIRING: the nightly runs in release.yml, in release-publish, on schedule and dispatch only', () => {
  assert.ok(release.on.schedule?.length === 1, 'one nightly cron');
  assert.equal(release.on.workflow_dispatch.inputs.dry_run.type, 'boolean');
  assert.deepEqual(release.on.push.branches, ['main']);
  // npm trusted publishing matches on this file and this environment.
  assert.equal(nightlyJob.environment, 'release-publish');
  assert.deepEqual(nightlyJob.permissions, { contents: 'read', actions: 'read', checks: 'read', 'id-token': 'write' });
  assert.equal(nightlyJob.if, "needs.route.outputs.mode == 'nightly' && github.ref == 'refs/heads/main'");
  // The stable job and its verifiers stay on push.
  assert.equal(release.jobs.release.if, "github.event_name == 'push' && needs.route.outputs.mode == 'ordinary'");
  for (const job of ['verify-npm-publish', 'verify-crates-publish']) assert.match(release.jobs[job].if, /github\.event_name == 'push'/, job);
});

test('#13830: scheduled failures are reported even when routing skips the nightly job', () => {
  const report = release.jobs['report-nightly-failure'];
  assert.equal(nightlyJob.needs, 'route');
  assert.deepEqual(report.needs, ['route', 'nightly']);
  assert.equal(report.uses, './.github/workflows/report-scheduled-failure.yml');
  assert.equal(report.if, "always() && github.event_name == 'schedule' && (needs.route.result != 'success' || needs.nightly.result != 'success')");
  assert.equal(report.with.jobs, 'route, nightly');
  // oxlint-disable-next-line no-template-curly-in-string -- GitHub Actions expressions
  assert.equal(report.with.result, 'route=${{ needs.route.result }}, nightly=${{ needs.nightly.result }}');
});

test('WIRING: the nightly publishes the vetted pack to nightly, with provenance, and never pushes or tags', () => {
  const runs = nightlyJob.steps.map((s) => s.run ?? '').join('\n');
  const vet = step('Version, plan and vet the snapshot').run;
  assert.match(vet, /^pnpm changeset version --snapshot nightly\n/);
  // The held-back changesets are gone before Changesets reads any, and none left
  // skips `changeset version`, which fails on zero changesets.
  // oxlint-disable-next-line no-template-curly-in-string -- literal workflow text, not an interpolation
  assert.equal(step('Hold back what stable scaffolds pin').run, 'node scripts/release-nightly.mjs prune --out "${RUNNER_TEMP}/nightly/held.json"');
  // vet reads what prune recorded, to leave out what was built against unreleased held source.
  assert.match(vet, /release-nightly\.mjs vet --plan \S+ \\\n\s+--held "\$\{RUNNER_TEMP\}\/nightly\/held\.json"/);
  const at = (name) => nightlyJob.steps.findIndex((s) => s.name === name);
  assert.ok(at('Install Dependencies') < at('Hold back what stable scaffolds pin'));
  assert.ok(at('Hold back what stable scaffolds pin') < at('Version, plan and vet the snapshot'));
  assert.equal(step('Version, plan and vet the snapshot').if, "steps.prune.outputs.count != '' && steps.prune.outputs.count != '0'");
  assert.match(vet, /node scripts\/release-nightly\.mjs vet/);
  // Provenance names GITHUB_SHA, so the job builds the commit it checked out: no second checkout.
  assert.equal(nightlyJob.steps.filter((s) => s.uses?.startsWith('actions/checkout')).length, 1);
  assert.doesNotMatch(runs, /git (fetch|checkout)/);
  assert.match(step('Pack').run, /changeset pack --from-publish-plan "\$\{RUNNER_TEMP\}\/nightly\/vetted\.json"/);
  const publish = step('Publish to the nightly dist-tag');
  // oxlint-disable-next-line no-template-curly-in-string -- literal workflow text, not an interpolation
  assert.equal(publish.run, 'pnpm changeset publish --from-pack-dir "${RUNNER_TEMP}/nightly/packs" --no-git-tag');
  assert.equal(publish.env.NPM_CONFIG_PROVENANCE, 'true');
  assert.equal(publish.if, "steps.allow.outputs.publish == 'true' && inputs.dry_run != true && steps.recheck.outputs.sha == steps.target.outputs.sha");
  // The allowlist check runs after the build, on dry runs too, and decides what is packed.
  const allow = step('Verify allowlisted packages against npm');
  assert.equal(allow.id, 'allow');
  assert.equal(allow.if, "steps.vet.outputs.publish == 'true'");
  // oxlint-disable-next-line no-template-curly-in-string -- literal workflow text, not an interpolation
  assert.equal(allow.run, 'node scripts/release-nightly.mjs verify --plan "${RUNNER_TEMP}/nightly/vetted.json" --dir "${RUNNER_TEMP}/nightly/verify"');
  assert.ok(at('Build Packages') < at(allow.name) && at(allow.name) < at('Pack'));
  assert.equal(step('Pack').if, "steps.allow.outputs.publish == 'true'");
  assert.doesNotMatch(runs, /git push|git tag|--tag latest|npm dist-tag/);
  // No credential that can push: no PAT, and the checkout keeps none.
  assert.doesNotMatch(JSON.stringify(nightlyJob), /RELEASE_PAT/);
  assert.equal(step('Checkout Repo').with['persist-credentials'], false);
  // The expensive build runs only after the vet said publish.
  const names = nightlyJob.steps.map((s) => s.name);
  assert.ok(names.indexOf('Version, plan and vet the snapshot') < names.indexOf('Build Packages'));
  // Nothing is installed before the pending count says there is work.
  assert.ok(names.indexOf('Count pending changesets') < names.indexOf('Install Dependencies'));
  assert.equal(step('Build Packages').if, "steps.vet.outputs.publish == 'true'");
});

test('WIRING: main\'s tip is checked again after the build, right before publishing', () => {
  const names = nightlyJob.steps.map((s) => s.name);
  const recheck = step('Is this commit still main\'s green tip');
  assert.equal(recheck.id, 'recheck');
  assert.equal(recheck.run, `${step('Is this commit main\'s green tip').run} --recheck`);
  assert.deepEqual(recheck.env, step('Is this commit main\'s green tip').env);
  // After everything slow, and the last step before the publish.
  assert.ok(names.indexOf('Build Packages') < names.indexOf(recheck.name));
  assert.ok(names.indexOf('Pack') < names.indexOf(recheck.name));
  assert.equal(names.indexOf(recheck.name) + 1, names.indexOf('Publish to the nightly dist-tag'));
  // An empty recheck sha (main moved, or its tip is not green) never equals the target's.
  assert.match(step('Publish to the nightly dist-tag').if, /steps\.recheck\.outputs\.sha == steps\.target\.outputs\.sha/);
});

test('#13830: push classification cannot fill protected recovery or stable writer capacity', () => {
  assert.deepEqual(release.concurrency, {
    // oxlint-disable-next-line no-template-curly-in-string -- literal workflow expression
    group: "${{ github.event_name == 'push' && format('Release-route-{0}', github.run_id) || (inputs.operation == 'review' || inputs.operation == 'execute') && 'Release-protected-recovery' || 'Release-nightly' }}",
    queue: 'max',
  });
  assert.equal(release.jobs.route.concurrency, undefined);
  assert.deepEqual(release.jobs.release.concurrency, { group: 'Release-protected-recovery', queue: 'max' });
  assert.equal(release.jobs['recovery-execute'].concurrency, undefined);
  assert.equal(release.jobs['recovery-tags'].concurrency, undefined);
});

test('#13830 a single-job rerun checks the triggering user even when route succeeded earlier', () => {
  for (const name of ['nightly', 'recovery-review', 'recovery-execute', 'recovery-tags']) {
    const [guard, checkout] = release.jobs[name].steps;
    assert.equal(guard.if, undefined);
    assert.equal(guard['continue-on-error'], undefined);
    assert.equal(typeof guard.run, 'string', name);
    assert.match(checkout.uses, /^actions\/checkout@/);
    const rerun = (actor) => spawnSync('bash', ['-eo', 'pipefail', '-c', guard.run], {
      env: { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '2',
        GITHUB_ACTOR: 'louistrue', GITHUB_ACTOR_ID: '78563314', GITHUB_TRIGGERING_ACTOR: actor },
      encoding: 'utf8',
    });
    const denied = rerun('other');
    assert.equal(denied.status, 1, name);
    assert.match(denied.stderr, /::error::/);
    // Recovery independently requires attempt 1 in its source check.
    assert.equal(rerun('louistrue').status, 0, name);
  }
  assert.equal(release.jobs['recovery-scaffolds'].if,
    "github.run_attempt == 1 && inputs.phase == 'continue' && needs.recovery-execute.result == 'success'");
});
