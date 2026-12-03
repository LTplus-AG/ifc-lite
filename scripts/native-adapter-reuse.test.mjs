/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { eventPaths } from './check-native-adapter-triggers.mjs';
import {
  AGGREGATE_LINES, decideReuse, hashTree, inputsHash, INPUTS_ARTIFACT_PREFIX, judgeRun, reusedRunProblem, reuseWiringProblems, selectInputs, shadowLine,
  sourceVerifier, TEST_WORKFLOW, treeEntries, VERDICT_JOB,
} from './lib/native-adapter-reuse.mjs';
import { jobBlock } from './lib/native-adapter-nightly.mjs';

const REPO = join(import.meta.dirname, '..');
const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, 'lib/__fixtures__/native-adapter-reuse/queue-11546-11929.json'), 'utf8'));
const REPO_NAME = 'LTplus-AG/ifc-lite';
const NOW = Date.parse('2026-11-29T10:00:00Z');

// HEAD's tree and spec, as the changes job reads them.
const HEAD = hashTree(REPO, 'HEAD', eventPaths);
const ENTRIES = treeEntries(REPO, 'HEAD');

/** HEAD's rows with `changes` applied: { path: { mode, oid } }, or null to delete. */
function withChanges(changes) {
  const rows = ENTRIES.filter((e) => !(e.path in changes)).map((e) => ({ ...e }));
  for (const [path, v] of Object.entries(changes)) if (v) rows.push({ mode: v.mode, type: 'blob', oid: v.oid, path });
  return rows;
}
const hashOf = (rows) => inputsHash(selectInputs(rows, HEAD.spec));
const side = (s) => Object.fromEntries(FIXTURE.diff.map((d) => [d.path, d[s]]));
const entryOf = (path) => ENTRIES.find((e) => e.path === path);
const FAKE_OID = 'f'.repeat(40);

/** A fake API over `runs` ({ run, jobs }) and the artifacts that name `hash`. */
function fakeApi(hash, runs, calls = []) {
  return (path) => {
    calls.push(path);
    if (path.startsWith(`repos/${REPO_NAME}/actions/artifacts?name=`)) { // @source-text-assertion-ok routes a fake API path, not source text
      const name = decodeURIComponent(path.split('name=')[1].split('&')[0]);
      return { artifacts: name === `${INPUTS_ARTIFACT_PREFIX}${hash}` ? runs.map((r) => ({ name, expired: false, workflow_run: { id: r.run.id } })) : [] };
    }
    const m = path.match(/actions\/runs\/(\d+)(\/jobs)?/); // @source-text-assertion-ok routes a fake API path, not source text
    const r = runs.find((x) => x.run.id === Number(m[1]));
    if (!r) throw new Error(`404 ${path}`);
    const jobs = typeof r.jobs === 'function' ? r.jobs() : r.jobs;
    return m[2] ? { total_count: jobs.length, jobs } : r.run;
  };
}
const batchRun = (id, extra = {}) => ({
  id, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'pull_request', path: TEST_WORKFLOW,
  head_branch: 'mergify/merge-queue/af39141097', created_at: '2026-11-29T09:50:52Z',
  repository: { full_name: REPO_NAME }, head_repository: { full_name: REPO_NAME },
  actor: { login: 'mergify[bot]' }, triggering_actor: { login: 'mergify[bot]' }, head_sha: FIXTURE.heads.a, ...extra,
});
const VERIFIED = () => ({ ok: true, reason: 'stub: re-derived' });
const verdict = (conclusion, status = 'completed') => [{ name: 'Native adapter (merge-queue batch) / native-adapter', status: 'completed', conclusion: 'success', run_attempt: 1 }, { name: VERDICT_JOB, status, conclusion: status === 'completed' ? conclusion : null, run_attempt: 1 }];
const decide = (hash, runs, extra = {}) => decideReuse({ hash, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api: fakeApi(hash, runs), verifySource: VERIFIED, now: () => NOW, sleep: async () => {}, ...extra });

// ---------------------------------------------------------------- the hash

test('the two recorded queue candidates (#11546, #11929) hash to the same native inputs', () => {
  assert.equal(FIXTURE.diff.length, 2, 'the recorded trees differ in foreign-script-noise{,.test}.ts only');
  assert.deepEqual(selectInputs(FIXTURE.diff.map((d) => ({ ...d.b, path: d.path })), HEAD.spec), [], 'neither differing file is a native input');
  assert.equal(hashOf(withChanges(side('a'))), hashOf(withChanges(side('b'))));
});

test('the recorded trees themselves hash alike, when this clone still has them', (t) => {
  const present = (tree) => { try { execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${tree}^{tree}`], { stdio: 'ignore' }); return true; } catch { return false; } };
  if (!present(FIXTURE.trees.a) || !present(FIXTURE.trees.b)) {
    t.skip('the merge-queue trees are not in this clone; the test above covers the same diff on HEAD');
    return;
  }
  assert.equal(hashTree(REPO, FIXTURE.trees.a, eventPaths).hash, FIXTURE.hash);
  assert.equal(hashTree(REPO, FIXTURE.trees.b, eventPaths).hash, FIXTURE.hash);
});

test('a genuine native input change gives another hash', () => {
  const base = hashOf(withChanges(side('b')));
  const native = ENTRIES.find((e) => e.path.startsWith('native/smlib-adapter/')); // @source-text-assertion-ok matches a decision's reason or a tree path, not source text
  assert.ok(native, 'HEAD has a native/smlib-adapter file');
  const cases = {
    'Cargo.lock': { 'Cargo.lock': { ...entryOf('Cargo.lock'), oid: FAKE_OID } },
    'a native/ file': { [native.path]: { ...native, oid: FAKE_OID } },
    'a new native/ file': { 'native/smlib-adapter/src/new.cpp': { mode: '100644', oid: FAKE_OID } },
    'a deleted native/ file': { [native.path]: null },
    'a mode change': { [native.path]: { ...native, mode: '100755' } },
    'pnpm-lock.yaml (the lane installs from it)': { 'pnpm-lock.yaml': { ...entryOf('pnpm-lock.yaml'), oid: FAKE_OID } },
    'rust-toolchain.toml': { 'rust-toolchain.toml': { ...entryOf('rust-toolchain.toml'), oid: FAKE_OID } },
    'test.yml (it calls the job)': { [TEST_WORKFLOW]: { ...entryOf(TEST_WORKFLOW), oid: FAKE_OID } },
    'geometry-platform.yml': { '.github/workflows/geometry-platform.yml': { ...entryOf('.github/workflows/geometry-platform.yml'), oid: FAKE_OID } },
    'a reusable workflow the job calls': { '.github/workflows/report-scheduled-failure.yml': { ...entryOf('.github/workflows/report-scheduled-failure.yml'), oid: FAKE_OID } },
    'the batch decision': { 'scripts/lib/native-adapter-batch.mjs': { ...entryOf('scripts/lib/native-adapter-batch.mjs'), oid: FAKE_OID } },
    'a script the workflow runs': { 'scripts/check-retained-corpus-summary.mjs': { ...entryOf('scripts/check-retained-corpus-summary.mjs'), oid: FAKE_OID } },
  };
  for (const [what, change] of Object.entries(cases)) {
    for (const [path, v] of Object.entries(change)) if (v) assert.ok(v.oid && v.mode, `${what}: ${path} is in HEAD`);
    assert.notEqual(hashOf(withChanges({ ...side('b'), ...change })), base, what);
  }
  // A plain viewer file, outside every input, does not.
  assert.equal(hashOf(withChanges({ ...side('b'), 'apps/viewer/src/lib/foreign-script-noise.ts': { mode: '100644', oid: FAKE_OID } })), base);
});

test('the spec carries the input sources the issue names', () => {
  const { globs, files } = HEAD.spec;
  for (const g of ['Cargo.toml', 'Cargo.lock', 'native/**', 'rust/geometry/**', '.cargo/**', '.github/actions/setup-wasm-build/**']) assert.ok(globs.includes(g), g);
  for (const f of ['.github/workflows/geometry-platform.yml', TEST_WORKFLOW, 'rust-toolchain.toml', 'pnpm-lock.yaml', 'scripts/native-adapter-reuse.mjs', 'scripts/lib/native-adapter-reuse.mjs', 'scripts/check-native-adapter-triggers.mjs']) assert.ok(files.includes(f), f);
});

// ---------------------------------------------------------------- the verdict

test('the stacked candidate reuses the passing verdict of the run ahead of it', async () => {
  const d = await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a), jobs: verdict('success') }]);
  assert.equal(d.reuse, true, d.reason);
  assert.equal(d.runId, FIXTURE.runs.a);
});

test('a genuine native input change finds no verdict and schedules the adapter', async () => {
  const changed = hashOf(withChanges({ ...side('b'), 'Cargo.lock': { ...entryOf('Cargo.lock'), oid: FAKE_OID } }));
  // The run ahead recorded the old hash only.
  const api = fakeApi(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a), jobs: verdict('success') }]);
  const d = await decideReuse({ hash: changed, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api, verifySource: VERIFIED, now: () => NOW });
  assert.equal(d.reuse, false);
  assert.match(d.reason, /no earlier run recorded these inputs/); // @source-text-assertion-ok matches a decision's reason or a tree path, not source text
});

test('failed, cancelled, skipped and missing verdicts are never reused', async () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out']) {
    const d = await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a, { conclusion: 'failure' }), jobs: verdict(conclusion) }]);
    assert.equal(d.reuse, false, conclusion);
    assert.match(d.reason, new RegExp(`verdict is ${conclusion}`)); // @source-text-assertion-ok matches a decision's reason or a tree path, not source text
  }
  const none = await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a, { conclusion: 'cancelled' }), jobs: verdict('success').slice(0, 1) }]);
  assert.equal(none.reuse, false);
  assert.match(none.reason, /completed without a native adapter verdict/); // @source-text-assertion-ok matches a decision's reason or a tree path, not source text
});

test('only an earlier batch run of this repository counts', async () => {
  const cases = {
    'a later run': batchRun(FIXTURE.runs.b + 1),
    'a fork head': batchRun(FIXTURE.runs.a, { head_repository: { full_name: 'someone/ifc-lite' } }),
    'another repository': batchRun(FIXTURE.runs.a, { repository: { full_name: 'someone/ifc-lite' } }),
    'another workflow': batchRun(FIXTURE.runs.a, { path: '.github/workflows/geometry-platform.yml' }),
    'a plain PR branch': batchRun(FIXTURE.runs.a, { head_branch: 'fix/thing' }),
    'a push': batchRun(FIXTURE.runs.a, { event: 'push' }),
    'a stale run': batchRun(FIXTURE.runs.a, { created_at: '2026-11-27T09:50:52Z' }),
    // No ruleset protects mergify/merge-queue/*: a write-access push there is not the queue.
    'a batch branch a person pushed': batchRun(FIXTURE.runs.a, { actor: { login: 'someone' }, triggering_actor: { login: 'someone' } }),
    'a batch run a person re-ran': batchRun(FIXTURE.runs.a, { triggering_actor: { login: 'someone' } }),
    'no head sha': batchRun(FIXTURE.runs.a, { head_sha: null }),
  };
  for (const [what, run] of Object.entries(cases)) {
    const d = await decide(FIXTURE.hash, [{ run, jobs: verdict('success') }]);
    assert.equal(d.reuse, false, what);
  }
  // This run's own artifact is not a candidate.
  const own = await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.b), jobs: verdict('success') }]);
  assert.equal(own.reuse, false);
  assert.match(own.reason, /no earlier run recorded/); // @source-text-assertion-ok matches a decision's reason or a tree path, not source text
});

// The self-built queue bot's batch (B-7): a `push` to queue/** by its App.
const BOT = 'example-queue-bot[bot]';
const queuePush = (id, extra = {}) => batchRun(id, { event: 'push', head_branch: 'queue/main/42', actor: { login: BOT }, triggering_actor: { login: BOT }, ...extra });

test('a queue/** push run is trusted only when QUEUE_BOT_LOGIN started and triggered it', async () => {
  const ok = await decide(FIXTURE.hash, [{ run: queuePush(FIXTURE.runs.a), jobs: verdict('success') }], { queueBotLogin: BOT });
  assert.equal(ok.reuse, true, ok.reason);
  assert.equal(ok.runId, FIXTURE.runs.a);
  const cases = {
    'pushed by a person': queuePush(FIXTURE.runs.a, { actor: { login: 'someone' }, triggering_actor: { login: 'someone' } }),
    're-run by a person': queuePush(FIXTURE.runs.a, { triggering_actor: { login: 'someone' } }),
    'pushed by Mergify': queuePush(FIXTURE.runs.a, { actor: { login: 'mergify[bot]' }, triggering_actor: { login: 'mergify[bot]' } }),
    'pushed by another App': queuePush(FIXTURE.runs.a, { actor: { login: 'other-bot[bot]' }, triggering_actor: { login: 'other-bot[bot]' } }),
    'no actor': queuePush(FIXTURE.runs.a, { actor: undefined, triggering_actor: undefined }),
    'the staging namespace': queuePush(FIXTURE.runs.a, { head_branch: 'queue-build/main/42' }),
    'a look-alike ref': queuePush(FIXTURE.runs.a, { head_branch: 'Queue/main/42' }),
    'a PR from a queue/ branch': queuePush(FIXTURE.runs.a, { event: 'pull_request' }),
    'a fork head': queuePush(FIXTURE.runs.a, { head_repository: { full_name: 'someone/ifc-lite' } }),
  };
  for (const [what, run] of Object.entries(cases)) {
    const d = await decide(FIXTURE.hash, [{ run, jobs: verdict('success') }], { queueBotLogin: BOT });
    assert.equal(d.reuse, false, what);
  }
});

test('with QUEUE_BOT_LOGIN unset or not an App login, nothing new is trusted', async () => {
  for (const queueBotLogin of [undefined, '', 'example-queue-bot', 'someone', ' example-queue-bot[bot]']) {
    // Even a run whose actor equals the (non-App) value is not trusted.
    const login = queueBotLogin || 'someone';
    const d = await decide(FIXTURE.hash, [{ run: queuePush(FIXTURE.runs.a, { actor: { login }, triggering_actor: { login } }), jobs: verdict('success') }], { queueBotLogin });
    assert.equal(d.reuse, false, JSON.stringify(queueBotLogin));
    const r = judgeRun({ run: queuePush(FIXTURE.runs.a), repo: REPO_NAME, ownRunId: FIXTURE.runs.b, now: NOW, queueBotLogin });
    assert.equal(r.state, 'reject', JSON.stringify(queueBotLogin));
  }
  // The Mergify route is unchanged by the variable, set or not.
  for (const queueBotLogin of [undefined, BOT]) {
    const d = await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a), jobs: verdict('success') }], { queueBotLogin });
    assert.equal(d.reuse, true, d.reason);
  }
});

test('a pending run ahead is waited for, and a wait that ends unproven runs the adapter', async () => {
  let polls = 0;
  const jobs = () => (polls++ < 2 ? verdict(null, 'in_progress') : verdict('success'));
  const waited = await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a, { status: 'in_progress', conclusion: null }), jobs }], { waitMs: 60 * 60_000 });
  assert.equal(waited.reuse, true, waited.reason);
  let t = NOW;
  const timedOut = await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a, { status: 'in_progress', conclusion: null }), jobs: verdict(null, 'in_progress') }], {
    waitMs: 10 * 60_000, now: () => t, sleep: async (ms) => { t += ms; },
  });
  assert.equal(timedOut.reuse, false);
  assert.match(timedOut.reason, /still waiting when the wait ended/); // @source-text-assertion-ok matches a decision's reason or a tree path, not source text
  // Without a wait (shadow polls briefly) a pending run is not a match either.
  const noWait = await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a, { status: 'in_progress', conclusion: null }), jobs: verdict(null, 'queued') }]);
  assert.equal(noWait.reuse, false);
});

test('a passing run behind a failed one is still found; a doubt is never a pass', async () => {
  const z = 46249000000;
  const d = await decide(FIXTURE.hash, [
    { run: batchRun(FIXTURE.runs.a), jobs: verdict('skipped') },
    { run: batchRun(z), jobs: verdict('success') },
  ]);
  assert.equal(d.reuse, true);
  assert.equal(d.runId, z);
  await assert.rejects(decideReuse({ hash: FIXTURE.hash, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api: () => { throw new Error('HTTP 403'); }, verifySource: VERIFIED }), /HTTP 403/);
  for (const hash of ['', undefined, 'abc', FIXTURE.hash.toUpperCase()]) assert.equal((await decide(hash, [])).reuse, false, String(hash));
  // Two verdict jobs, or one from another attempt, are not a verdict.
  assert.equal(judgeRun({ run: batchRun(FIXTURE.runs.a), jobs: [...verdict('success'), ...verdict('success').slice(1)], repo: REPO_NAME, ownRunId: FIXTURE.runs.b, now: NOW }).state, 'reject');
  assert.equal(judgeRun({ run: batchRun(FIXTURE.runs.a, { run_attempt: 2 }), jobs: verdict('success'), repo: REPO_NAME, ownRunId: FIXTURE.runs.b, now: NOW }).state, 'reject');
  // A job list longer than one page cannot be read whole.
  const api = fakeApi(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a), jobs: verdict('success') }]);
  const paged = (path) => (path.includes('/jobs') ? { ...api(path), total_count: 150 } : api(path)); // @source-text-assertion-ok routes a fake API path, not source text
  await assert.rejects(decideReuse({ hash: FIXTURE.hash, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api: paged, verifySource: VERIFIED, now: () => NOW }), /more than one page/);
});

// ---------------------------------------------------------------- the source

test('a passing verdict whose inputs do not re-derive is never reused', async () => {
  const runs = [{ run: batchRun(FIXTURE.runs.a), jobs: verdict('success') }];
  const d = await decide(FIXTURE.hash, runs, { verifySource: () => ({ ok: false, reason: 'its tree hashes to 0123456789ab' }) });
  assert.equal(d.reuse, false);
  assert.match(d.reason, /do not re-derive/); // @source-text-assertion-ok matches a decision's reason, not source text
  // Only a passing candidate is re-derived, once per run however long the wait.
  const seen = [];
  await decide(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a), jobs: verdict('failure') }], { verifySource: (r) => { seen.push(r.id); return VERIFIED(); } });
  assert.deepEqual(seen, []);
  await assert.rejects(decideReuse({ hash: FIXTURE.hash, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api: fakeApi(FIXTURE.hash, runs) }), /needs verifySource/);
});

/** sourceVerifier over this clone's git, with the run's artifact list faked. */
function verifier(hash, artifacts, fetched = []) {
  const api = (path) => {
    assert.match(path, /actions\/runs\/\d+\/artifacts/); // @source-text-assertion-ok matches an API path, not source text
    return { total_count: artifacts.length, artifacts };
  };
  return sourceVerifier({ root: REPO, repo: REPO_NAME, hash, api, eventPaths, fetchCommit: (sha) => fetched.push(sha) });
}
const treeArtifact = (tree) => ({ name: `tested-tree-${tree}`, expired: false });
const hasCommit = (sha) => { try { execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' }); return true; } catch { return false; } };

test('the recorded run ahead re-derives to the stacked candidate\'s hash from its own tree', (t) => {
  if (!hasCommit(FIXTURE.heads.a)) {
    t.skip('the merge-queue head commit is not in this clone; the stubbed cases below cover the decisions');
    return;
  }
  const fetched = [];
  const ok = verifier(FIXTURE.hash, [treeArtifact(FIXTURE.trees.a), { name: 'build-output', expired: false }], fetched)(batchRun(FIXTURE.runs.a));
  assert.deepEqual(ok, { ok: true, reason: `tree ${FIXTURE.trees.a.slice(0, 12)} hashes to ${FIXTURE.hash.slice(0, 12)}` });
  assert.deepEqual(fetched, [FIXTURE.heads.a]);
  // A run whose artifact name claims our hash but whose tree carries another test.yml (or anything hashed) hashes elsewhere.
  const forged = verifier('0'.repeat(64), [treeArtifact(FIXTURE.trees.a)])(batchRun(FIXTURE.runs.a));
  assert.equal(forged.ok, false);
  assert.match(forged.reason, new RegExp(`its tree hashes to ${FIXTURE.hash.slice(0, 12)}`)); // @source-text-assertion-ok matches a decision's reason, not source text
  // It must have tested its own head: another recorded tree, or two of them, is no proof.
  assert.equal(verifier(FIXTURE.hash, [treeArtifact(FIXTURE.trees.b)])(batchRun(FIXTURE.runs.a)).ok, false);
  assert.equal(verifier(FIXTURE.hash, [treeArtifact(FIXTURE.trees.a), treeArtifact(FIXTURE.trees.b)])(batchRun(FIXTURE.runs.a)).ok, false);
});

test('source verification fails closed on a missing tree, a failed fetch or a short page', () => {
  assert.equal(verifier(FIXTURE.hash, [])(batchRun(FIXTURE.runs.a)).ok, false);
  assert.equal(verifier(FIXTURE.hash, [{ ...treeArtifact(FIXTURE.trees.a), expired: true }])(batchRun(FIXTURE.runs.a)).ok, false);
  const failingFetch = sourceVerifier({ root: REPO, repo: REPO_NAME, hash: FIXTURE.hash, api: () => ({ artifacts: [treeArtifact(FIXTURE.trees.a)] }), eventPaths, fetchCommit: () => { throw new Error('fatal: remote error'); } });
  assert.deepEqual(failingFetch(batchRun(FIXTURE.runs.a)), { ok: false, reason: 'fatal: remote error' });
  const paged = sourceVerifier({ root: REPO, repo: REPO_NAME, hash: FIXTURE.hash, api: () => ({ total_count: 200, artifacts: [treeArtifact(FIXTURE.trees.a)] }), eventPaths, fetchCommit: () => {} });
  assert.equal(paged(batchRun(FIXTURE.runs.a)).ok, false);
  const noCommit = sourceVerifier({ root: REPO, repo: REPO_NAME, hash: FIXTURE.hash, api: () => ({ artifacts: [treeArtifact(FIXTURE.trees.a)] }), eventPaths, fetchCommit: () => {} });
  assert.equal(noCommit(batchRun(FIXTURE.runs.a, { head_sha: 'e'.repeat(40) })).ok, false);
});

// ---------------------------------------------------------------- shadow

test('the shadow line says MATCH only for a reuse the adapter that ran agrees with', () => {
  const base = { dryResult: 'success', reuse: 'true', reusedRun: '46249397867', waited: '1260', reason: 'run 46249397867 passed', own: 'success' };
  assert.equal(shadowLine(base), "MATCH: would have reused run 46249397867 after waiting 1260 s; this run's own native adapter: success (agrees)");
  assert.match(shadowLine({ ...base, own: 'failure' }), /^MISMATCH: .*\(DISAGREES\)$/); // @source-text-assertion-ok matches a report line, not source text
  assert.match(shadowLine({ ...base, reuse: 'false', reason: 'no earlier run recorded these inputs' }), /^MISMATCH: would have run the adapter after waiting 1260 s \(no earlier run recorded/); // @source-text-assertion-ok matches a report line, not source text
  assert.match(shadowLine({ ...base, reusedRun: '' }), /^MISMATCH: reuse=true names no numeric reused_run/); // @source-text-assertion-ok matches a report line, not source text
  assert.match(shadowLine({ ...base, dryResult: 'failure', reuse: '' }), /^MISMATCH: the shadow decision did not report \(job failure\)/); // @source-text-assertion-ok matches a report line, not source text
  assert.equal(reusedRunProblem('false', ''), null);
  assert.equal(reusedRunProblem('true', '46249397867'), null);
  for (const bad of ['', 'abc', '1; rm -rf /', undefined]) assert.notEqual(reusedRunProblem('true', bad), null, String(bad));
});

/**
 * The real `--decide` CLI against a stub `gh` that serves one passing run ahead
 * whose head is HEAD, and a `git` shim that only skips the network fetch: the
 * rest (rev-parse, the re-derived hash) is real. Returns $GITHUB_OUTPUT's rows.
 */
function decideOutputs(t) {
  const dir = mkdtempSync(join(tmpdir(), 'native-adapter-reuse-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [sha, tree] = execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD', 'HEAD^{tree}'], { encoding: 'utf8' }).trim().split('\n');
  const runId = 100;
  const responses = {
    [`repos/${REPO_NAME}/actions/artifacts?name=${INPUTS_ARTIFACT_PREFIX}${HEAD.hash}&per_page=100`]: { artifacts: [{ name: `${INPUTS_ARTIFACT_PREFIX}${HEAD.hash}`, expired: false, workflow_run: { id: runId } }] },
    [`repos/${REPO_NAME}/actions/runs/${runId}`]: batchRun(runId, { head_sha: sha, created_at: new Date().toISOString() }),
    [`repos/${REPO_NAME}/actions/runs/${runId}/jobs?filter=latest&per_page=100`]: { total_count: 2, jobs: verdict('success') },
    [`repos/${REPO_NAME}/actions/runs/${runId}/artifacts?per_page=100`]: { total_count: 1, artifacts: [{ name: `tested-tree-${tree}`, expired: false }] },
  };
  writeFileSync(join(dir, 'responses.json'), JSON.stringify(responses));
  const realGit = execFileSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const sq = (v) => `'${v.replaceAll("'", "'\\''")}'`;
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(join(dir, 'gh.cjs'))} "$@"\n`);
  writeFileSync(join(dir, 'gh.cjs'), `const r = JSON.parse(require('fs').readFileSync(${JSON.stringify(join(dir, 'responses.json'))}, 'utf8'))[process.argv[3]];\nif (r === undefined) { console.error('404 ' + process.argv[3]); process.exit(1); }\nconsole.log(JSON.stringify(r));\n`);
  writeFileSync(join(dir, 'git'), `#!/bin/sh\ncase " $* " in *" fetch "*) exit 0 ;; esac\nexec ${sq(realGit)} "$@"\n`);
  for (const f of ['gh', 'git']) chmodSync(join(dir, f), 0o755);
  const output = join(dir, 'output');
  writeFileSync(output, '');
  execFileSync(process.execPath, [join(REPO, 'scripts/native-adapter-reuse.mjs'), '--decide'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_REPOSITORY: REPO_NAME, GITHUB_RUN_ID: '200', INPUTS_HASH: HEAD.hash, WAIT_MINUTES: '0' },
  });
  return readFileSync(output, 'utf8').trim().split('\n').map((row) => {
    const [key, ...value] = row.split('=');
    return [key, value.join('=')];
  });
}

// #12014: a crash between the two output writes must not leave reuse=true naming no run.
test('--decide writes reused_run before reuse=true, so a crash between them leaves no unnamed reuse', (t) => {
  const rows = decideOutputs(t);
  const shown = JSON.stringify(rows);
  const at = (name) => rows.findIndex(([key]) => key === name);
  assert.deepEqual([rows[at('reused_run')], rows[at('reuse')]], [['reused_run', '100'], ['reuse', 'true']], shown);
  assert.ok(at('reused_run') < at('reuse'), `reused_run must precede reuse: ${shown}`);
  // Every prefix a crash could leave is one the aggregate fails closed on or accepts with its run named.
  for (let n = 0; n <= rows.length; n++) {
    const got = Object.fromEntries(rows.slice(0, n));
    assert.equal(reusedRunProblem(got.reuse ?? '', got.reused_run), null, `after ${n} row(s): ${JSON.stringify(got)}`);
  }
});

// ---------------------------------------------------------------- the wiring

const TEXT = readFileSync(join(REPO, TEST_WORKFLOW), 'utf8');

test('test.yml wires reuse behind NATIVE_ADAPTER_REUSE=on, and shadow runs the same decision', () => {
  assert.deepEqual(reuseWiringProblems(TEXT), []);
  const cases = [
    // Parsed and compared whole: a disjunction appended to the switch fails.
    [(t) => t.replace(" && vars.NATIVE_ADAPTER_REUSE == 'on'\n", " && vars.NATIVE_ADAPTER_REUSE == 'on' || true\n"), 'native-adapter-reuse must be gated on exactly'],
    [(t) => t.replace(" && vars.NATIVE_ADAPTER_REUSE == 'on'\n", " && vars.NATIVE_ADAPTER_REUSE != ''\n"), 'native-adapter-reuse must be gated on exactly'],
    [(t) => t.replace("needs.changes.outputs.native_inputs != '' && vars.NATIVE_ADAPTER_REUSE == 'shadow'\n    continue-on-error", "needs.changes.outputs.native_inputs != '' && (vars.NATIVE_ADAPTER_REUSE == 'shadow' || true)\n    continue-on-error"), 'native-adapter-reuse-dry must be gated on exactly'],
    [(t) => t.replace('    needs: [changes, native-adapter-reuse]\n', '    needs: [changes, native-adapter-reuse, native-adapter-reuse-dry]\n'), 'must need exactly [changes, native-adapter-reuse]'],
    [(t) => t.replace(/(  native-adapter-reuse-dry:\n(?: {4}.*\n)*?) {4}continue-on-error: true\n/, '$1'), 'must be continue-on-error'],
    [(t) => t.replace(/(  native-adapter-reuse-dry:\n[\s\S]*?)        run: node scripts\/native-adapter-reuse\.mjs --decide\n/, '$1        run: echo skip\n'), 'native-adapter-reuse-dry must need only changes and run'],
    [(t) => t.replace('    needs: [changes, native-adapter, native-adapter-reuse-dry]\n', '    needs: [changes, native-adapter]\n'), 'native-adapter-reuse-shadow must need'],
    [(t) => t.replace('          [ "$NATIVE_ADAPTER_RESULT" = success ]\n', ''), 'fail unless the adapter passed'],
    [(t) => t.replace(" && needs.native-adapter.result != 'skipped'", ''), 'native-adapter-verdict must be gated on exactly'],
    [(t) => t.replace(', native-adapter-reuse, native-adapter-verdict]', ', native-adapter-verdict]'), 'aggregate must need native-adapter-reuse'],
    [(t) => t.replace(', native-adapter-reuse, native-adapter-verdict]', ', native-adapter-reuse]'), 'aggregate must need native-adapter-verdict'],
    [(t) => t.replace('&& "$reused_run" =~ ^[0-9]+$ ]]; then', '&& -n "$reused_run" ]]; then'), 'the aggregate must carry'],
    [(t) => t.replace('                continue ;;\n', '                continue ;;\n              native-adapter)\n                continue ;;\n'), 'may exempt exactly'],
    [(t) => t.replace('              native-adapter-reuse|native-adapter-verdict)\n', '              native-adapter-reuse|native-adapter-verdict|native-adapter)\n'), 'may exempt exactly'],
    [(t) => t.replace('                continue ;;\n', '                continue ;;\n              native-adapter) continue ;;\n'), 'may exempt exactly'],
    [(t) => t.replace('            echo "  $j: $r"\n', '            echo "  $j: $r"\n            [[ "$j" == native-adapter ]] && continue\n'), 'may exempt exactly'],
    [(t) => t.replace('              native-adapter-reuse|native-adapter-verdict)\n', '              native-adapter) ;&\n              native-adapter-reuse|native-adapter-verdict)\n'), 'may exempt exactly'],
    [(t) => t.replace('              *) fail=1 ;;\n', '              failure) fail=1 ;;\n'), 'may exempt exactly'],
    [(t) => t.replace("        if: (vars.NATIVE_ADAPTER_REUSE == 'on' || vars.NATIVE_ADAPTER_REUSE == 'shadow') && ", "        if: (vars.NATIVE_ADAPTER_REUSE != 'off') && "), 'the nativeinputs step must be'],
  ];
  for (const [fn, expected] of cases) {
    const mutated = fn(TEXT);
    assert.notEqual(mutated, TEXT, `mutation anchor drifted: ${expected}`);
    const problems = reuseWiringProblems(mutated);
    assert.ok(problems.some((p) => p.includes(expected)), `${expected}:\n${problems.join('\n')}`); // @source-text-assertion-ok the subject IS the workflow wiring; each case mutates test.yml and expects the guard to report it
  }
});

/** The aggregate's whole "Gate on dependencies" script, run by bash: every `needs.<job>.result` defaults to success, any other `${{ }}` must be given. */
/** Read per call, so a moved aggregate fails the aggregate tests, not the whole file's import. */
function gateScript() {
  const block = jobBlock(TEXT, 'test');
  const from = block.indexOf('          declare -A results=('); // @source-text-assertion-ok locates the aggregate script this test then RUNS under bash
  const to = block.indexOf('          exit $fail', from); // @source-text-assertion-ok locates the aggregate script this test then RUNS under bash
  assert.ok(from > 0 && to > from, 'the aggregate carries its results loop and the reuse block');
  return block.slice(from, to);
}
const gateJobs = () => [...gateScript().matchAll(/^ {12}\[([\w-]+)\]="\$\{\{ needs\.\1\.result \}\}"$/gm)].map((m) => m[1]);

function aggregateVerdict(values) {
  const unused = new Set(Object.keys(values));
  const script = gateScript().replace(/\$\{\{\s*([\w.-]+)\s*\}\}/g, (_, k) => {
    unused.delete(k);
    if (k in values) return values[k];
    const [scope, , field, extra] = k.split('.');
    // The adapter's own result is never defaulted: each case states which path it tests.
    assert.ok(scope === 'needs' && field === 'result' && extra === undefined && k !== 'needs.native-adapter.result', `no value for ${k}`);
    return 'success';
  });
  assert.deepEqual([...unused], [], 'every given value is one the script reads');
  const out = execFileSync('bash', ['-c', `${script}\necho "fail=$fail"`], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '/dev/null' } });
  return out.trim().split('\n').at(-1);
}

// #12014: the aggregate's real loop, run under bash, is what proves a failed adapter fails it.
// The aggregate's results map is an associative array: bash 4 or later (CI's), not macOS's stock 3.2.
const BASH_MAJOR = Number(execFileSync('bash', ['-c', 'echo "$BASH_VERSINFO"'], { encoding: 'utf8' }).trim());
const NEEDS_BASH4 = BASH_MAJOR >= 4 ? {} : { skip: `bash ${BASH_MAJOR} has no associative arrays; the aggregate needs bash 4+` };

test('the aggregate\'s whole results loop fails a failed adapter, and exempts only the reuse evidence jobs', NEEDS_BASH4, () => {
  const jobs = gateJobs();
  // Every job the aggregate needs is in the map this test probes, so none escapes the probe below.
  const needs = jobBlock(TEXT, 'test').match(/^ {4}needs: \[([^\]]*)\]/m)[1].split(',').map((x) => x.trim()); // @source-text-assertion-ok lists the aggregate's needs so the bash probe below RUNS every one
  assert.deepEqual([...jobs].sort(), needs.sort());
  const ran = { 'needs.native-adapter.result': 'success', 'needs.changes.outputs.batch': 'true', 'needs.changes.outputs.noop': 'false', 'needs.changes.outputs.native_adapter': 'true', 'needs.native-adapter-reuse.outputs.reuse': 'false', 'needs.native-adapter-reuse.outputs.reused_run': '' };
  assert.equal(aggregateVerdict(ran), 'fail=0');
  // A reuse claim never excuses an adapter that ran and failed.
  for (const reuse of [{}, { 'needs.native-adapter-reuse.outputs.reuse': 'true', 'needs.native-adapter-reuse.outputs.reused_run': '46249397867' }]) {
    assert.equal(aggregateVerdict({ ...ran, ...reuse, 'needs.native-adapter.result': 'failure' }), 'fail=1');
  }
  // Every job but the two evidence jobs is judged: a new exemption fails here.
  for (const result of ['failure', 'cancelled']) {
    const exempt = jobs.filter((job) => aggregateVerdict({ ...ran, [`needs.${job}.result`]: result }) === 'fail=0');
    assert.deepEqual(exempt.sort(), ['native-adapter-reuse', 'native-adapter-verdict'], result);
  }
});

test('the aggregate fails a skipped adapter on a triggering batch unless a numeric reused run is named', NEEDS_BASH4, () => {
  const batch = {
    'needs.native-adapter.result': 'skipped', 'needs.changes.outputs.batch': 'true', 'needs.changes.outputs.noop': 'false',
    'needs.changes.outputs.native_adapter': 'true', 'needs.native-adapter-reuse.outputs.reuse': 'true', 'needs.native-adapter-reuse.outputs.reused_run': '46249397867',
  };
  assert.equal(aggregateVerdict(batch), 'fail=0');
  assert.equal(aggregateVerdict({ ...batch, 'needs.native-adapter-reuse.outputs.reused_run': '' }), 'fail=1');
  assert.equal(aggregateVerdict({ ...batch, 'needs.native-adapter-reuse.outputs.reused_run': 'x' }), 'fail=1');
  // A crashed reuse job (no outputs) cannot excuse a skip.
  assert.equal(aggregateVerdict({ ...batch, 'needs.native-adapter-reuse.outputs.reuse': '', 'needs.native-adapter-reuse.outputs.reused_run': '' }), 'fail=1');
  // Skips the batch decision or the event explains stay passes; a run adapter is judged by the map.
  assert.equal(aggregateVerdict({ ...batch, 'needs.changes.outputs.native_adapter': 'false', 'needs.native-adapter-reuse.outputs.reuse': '' }), 'fail=0');
  assert.equal(aggregateVerdict({ ...batch, 'needs.changes.outputs.batch': 'false', 'needs.native-adapter-reuse.outputs.reuse': '' }), 'fail=0');
  assert.equal(aggregateVerdict({ ...batch, 'needs.native-adapter.result': 'success', 'needs.native-adapter-reuse.outputs.reuse': '' }), 'fail=0');
  // The evidence jobs are listed but not judged: their infrastructure failure leaves the adapter's own verdict.
  assert.ok(AGGREGATE_LINES.includes('              native-adapter-reuse|native-adapter-verdict)'));
});
