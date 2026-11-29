/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { eventPaths } from './check-native-adapter-triggers.mjs';
import {
  decideReuse, hashTree, inputsHash, INPUTS_ARTIFACT_PREFIX, judgeRun, reuseWiringProblems, selectInputs, TEST_WORKFLOW, treeEntries, VERDICT_JOB,
} from './lib/native-adapter-reuse.mjs';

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
    if (path.startsWith(`repos/${REPO_NAME}/actions/artifacts?name=`)) {
      const name = decodeURIComponent(path.split('name=')[1].split('&')[0]);
      return { artifacts: name === `${INPUTS_ARTIFACT_PREFIX}${hash}` ? runs.map((r) => ({ name, expired: false, workflow_run: { id: r.run.id } })) : [] };
    }
    const m = path.match(/actions\/runs\/(\d+)(\/jobs)?/);
    const r = runs.find((x) => x.run.id === Number(m[1]));
    if (!r) throw new Error(`404 ${path}`);
    const jobs = typeof r.jobs === 'function' ? r.jobs() : r.jobs;
    return m[2] ? { total_count: jobs.length, jobs } : r.run;
  };
}
const batchRun = (id, extra = {}) => ({
  id, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'pull_request', path: TEST_WORKFLOW,
  head_branch: 'mergify/merge-queue/af39141097', created_at: '2026-11-29T09:50:52Z',
  repository: { full_name: REPO_NAME }, head_repository: { full_name: REPO_NAME }, ...extra,
});
const verdict = (conclusion, status = 'completed') => [{ name: 'Native adapter (merge-queue batch) / native-adapter', status: 'completed', conclusion: 'success', run_attempt: 1 }, { name: VERDICT_JOB, status, conclusion: status === 'completed' ? conclusion : null, run_attempt: 1 }];
const decide = (hash, runs, extra = {}) => decideReuse({ hash, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api: fakeApi(hash, runs), now: () => NOW, sleep: async () => {}, ...extra });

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
  const d = await decideReuse({ hash: changed, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api, now: () => NOW });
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
  await assert.rejects(decideReuse({ hash: FIXTURE.hash, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api: () => { throw new Error('HTTP 403'); } }), /HTTP 403/);
  for (const hash of ['', undefined, 'abc', FIXTURE.hash.toUpperCase()]) assert.equal((await decide(hash, [])).reuse, false, String(hash));
  // Two verdict jobs, or one from another attempt, are not a verdict.
  assert.equal(judgeRun({ run: batchRun(FIXTURE.runs.a), jobs: [...verdict('success'), ...verdict('success').slice(1)], repo: REPO_NAME, ownRunId: FIXTURE.runs.b, now: NOW }).state, 'reject');
  assert.equal(judgeRun({ run: batchRun(FIXTURE.runs.a, { run_attempt: 2 }), jobs: verdict('success'), repo: REPO_NAME, ownRunId: FIXTURE.runs.b, now: NOW }).state, 'reject');
  // A job list longer than one page cannot be read whole.
  const api = fakeApi(FIXTURE.hash, [{ run: batchRun(FIXTURE.runs.a), jobs: verdict('success') }]);
  const paged = (path) => (path.includes('/jobs') ? { ...api(path), total_count: 150 } : api(path));
  await assert.rejects(decideReuse({ hash: FIXTURE.hash, repo: REPO_NAME, ownRunId: FIXTURE.runs.b, api: paged, now: () => NOW }), /more than one page/);
});

// ---------------------------------------------------------------- the wiring

test('test.yml wires reuse behind NATIVE_ADAPTER_REUSE=on only', () => {
  const text = readFileSync(join(REPO, TEST_WORKFLOW), 'utf8');
  assert.deepEqual(reuseWiringProblems(text), []);
  const cases = [
    [(t) => t.replace(" && vars.NATIVE_ADAPTER_REUSE == 'on'\n", " && vars.NATIVE_ADAPTER_REUSE != ''\n"), 'must run only with NATIVE_ADAPTER_REUSE=on'],
    [(t) => t.replace('    needs: [changes, native-adapter-reuse]\n', '    needs: [changes, native-adapter-reuse, native-adapter-reuse-shadow]\n'), 'must need exactly [changes, native-adapter-reuse]'],
    [(t) => t.replace(/(  native-adapter-reuse-shadow:\n(?: {4}.*\n)*?) {4}continue-on-error: true\n/, '$1'), 'be continue-on-error'],
    [(t) => t.replace('          [ "$NATIVE_ADAPTER_RESULT" = success ]\n', ''), 'fail unless it passed'],
    [(t) => t.replace(" && needs.native-adapter.result != 'skipped'", ''), 'skip when the adapter was skipped'],
    [(t) => t.replace(', native-adapter-reuse, native-adapter-verdict]', ', native-adapter-verdict]'), 'aggregate must need native-adapter-reuse'],
  ];
  for (const [fn, expected] of cases) {
    const mutated = fn(text);
    assert.notEqual(mutated, text, expected);
    const problems = reuseWiringProblems(mutated);
    assert.ok(problems.some((p) => p.includes(expected)), `${expected}:\n${problems.join('\n')}`); // @source-text-assertion-ok the subject IS the workflow wiring; each case mutates test.yml and expects the guard to report it
  }
});
