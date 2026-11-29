/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reusing an earlier merge-queue candidate's PASSING native-adapter verdict
 * (#12012). A stacked candidate carries the candidate ahead of it, so when its
 * own change lies outside the native adapter's inputs, both trees hold the same
 * native inputs and the second hour-long run proves nothing new (Version
 * Packages #11546 and #11929 on 2026-11-29: runs 46249397867 and 46249620427,
 * trees df6fb20a57 and f38e98067d, which differ only in
 * apps/viewer/src/lib/foreign-script-noise{,.test}.ts).
 *
 * THE INPUT SET. Every tracked file of the candidate's tree (git blob ids, so
 * byte identity, plus the file mode) that matches:
 *   - geometry-platform.yml's `on.pull_request.paths`, the FULL list a labelled
 *     PR runs on (a superset of the batch list, BATCH_EXCLUDE not removed), and
 *     BATCH_KEEP;
 *   - the workflows that drive the job: geometry-platform.yml, test.yml and
 *     every workflow or local action geometry-platform.yml calls;
 *   - every `scripts/` file geometry-platform.yml names, the batch decision CLI,
 *     this reuse CLI, and every `scripts/` module they import;
 *   - the toolchain pins (TOOLCHAIN_PINS): rust-toolchain.toml, pnpm-lock.yaml
 *     (the lane runs `pnpm install --frozen-lockfile`), package.json and any
 *     node version file.
 * The hash is sha256 over a version line and one `mode oid path` row per file,
 * sorted by path. A file added to or removed from the set changes it too.
 *
 * WHICH VERDICT. Only one this module can prove, from the GitHub API:
 *   - recorded by a Test run (test.yml) of THIS repository, head repository
 *     included, on a `pull_request` from a mergify/merge-queue/ branch, created
 *     no more than MAX_AGE_MS ago and EARLIER than this run (a lower run id), so
 *     two candidates never wait on each other;
 *   - whose `native-adapter-inputs-<hash>` artifact names this exact hash;
 *   - whose VERDICT_JOB completed with `success` in the run's latest attempt.
 *     That job runs only after the native adapter itself ran, and fails unless
 *     it passed, so a failed, cancelled or skipped (itself reused) adapter
 *     never counts, and a verdict is reused from the run that executed it only.
 * Anything else, an API error included, answers "run the adapter".
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { BATCH_KEEP, scriptImports } from './native-adapter-batch.mjs';
import { matchesAny } from './ci-path-coverage.mjs';
import { jobBlock, WORKFLOW } from './native-adapter-nightly.mjs';

export const TEST_WORKFLOW = '.github/workflows/test.yml';
export const TRIGGERS_CLI = 'scripts/check-native-adapter-triggers.mjs';
export const REUSE_CLI = 'scripts/native-adapter-reuse.mjs';
/** The repository variable: unset or anything else is off; `shadow` logs only; `on` reuses. */
export const REUSE_VAR = 'NATIVE_ADAPTER_REUSE';
export const INPUTS_ARTIFACT_PREFIX = 'native-adapter-inputs-';
/** test.yml's job that passes only when the native adapter ran in that run and passed. */
export const VERDICT_JOB = 'Native adapter verdict';
export const VERDICT_JOB_ID = 'native-adapter-verdict';
export const REUSE_JOB_ID = 'native-adapter-reuse';
export const SHADOW_JOB_ID = 'native-adapter-reuse-shadow';
export const TOOLCHAIN_PINS = ['rust-toolchain.toml', 'pnpm-lock.yaml', 'package.json', '.nvmrc', '.node-version', '.tool-versions'];
export const HASH_VERSION = 'native-adapter-inputs v1';
/** A queue candidate's run ahead is minutes old; a day-old verdict is not the one ahead of it. */
export const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const BATCH_BRANCH_PREFIX = 'mergify/merge-queue/';
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The input set's globs and literal files. `pr` is geometry-platform.yml's
 * `on.pull_request.paths`; `read(path)` returns a file of the tree or null.
 */
export function inputSpec(pr, read) {
  if (!Array.isArray(pr) || pr.length === 0) throw new Error(`${WORKFLOW} has no on.pull_request.paths`);
  const workflow = read(WORKFLOW);
  if (workflow === null) throw new Error(`${WORKFLOW} is missing`);
  const files = new Set([WORKFLOW, TEST_WORKFLOW, ...TOOLCHAIN_PINS]);
  const globs = new Set([...pr, ...BATCH_KEEP]);
  for (const m of workflow.matchAll(/uses:\s*\.\/(\.github\/workflows\/[\w.-]+\.ya?ml)/g)) files.add(m[1]);
  for (const m of workflow.matchAll(/uses:\s*\.\/(\.github\/actions\/[\w.-]+)/g)) globs.add(`${m[1]}/**`);
  const scripts = [TRIGGERS_CLI, REUSE_CLI];
  for (const m of workflow.matchAll(/\b(scripts\/[\w./-]+\.(?:mjs|cjs|js|sh|py|ts))\b/g)) scripts.push(m[1]);
  for (const s of scriptImports(null, scripts, read)) files.add(s);
  return { globs: [...globs].sort(), files: [...files].sort() };
}

/** `git ls-tree -r` of `rev`, as { mode, type, oid, path } rows. */
export function treeEntries(root, rev) {
  const out = execFileSync('git', ['-C', root, 'ls-tree', '-r', '-z', '--full-tree', rev], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return out.split('\0').filter(Boolean).map((row) => {
    const tab = row.indexOf('\t');
    const [mode, type, oid] = row.slice(0, tab).split(' ');
    return { mode, type, oid, path: row.slice(tab + 1) };
  });
}

/** A `read` over the blobs of `rev`: a file's text, or null when the tree has no such blob. */
export function treeReader(root, rev) {
  return (path) => {
    try {
      return execFileSync('git', ['-C', root, 'cat-file', 'blob', `${rev}:${path}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  };
}

/** The rows of `entries` in the input set, sorted by path. */
export function selectInputs(entries, spec) {
  const files = new Set(spec.files);
  return entries.filter((e) => files.has(e.path) || matchesAny(e.path, spec.globs)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function inputsHash(selected) {
  const h = createHash('sha256').update(`${HASH_VERSION}\n`);
  // JSON per row: a path with a newline or space cannot run into the next row.
  for (const e of selected) h.update(`${JSON.stringify([e.mode, e.oid, e.path])}\n`);
  return h.digest('hex');
}

/** The input hash and the selected rows of tree `rev`, with the spec read from that same tree. */
export function hashTree(root, rev, eventPaths) {
  const read = treeReader(root, rev);
  const workflow = read(WORKFLOW);
  if (workflow === null) throw new Error(`${rev} has no ${WORKFLOW}`);
  const spec = inputSpec(eventPaths(workflow, 'pull_request'), read);
  const selected = selectInputs(treeEntries(root, rev), spec);
  return { hash: inputsHash(selected), selected, spec };
}

/**
 * One candidate run, judged: `pass` (its verdict may be reused), `pending` (it
 * may still pass) or `reject`. `jobs` is the latest attempt's job list, or
 * undefined when not fetched (the identity checks reject first).
 */
export function judgeRun({ run, jobs, repo, ownRunId, now, maxAgeMs = MAX_AGE_MS }) {
  const reject = (reason) => ({ state: 'reject', reason });
  if (!run || !Number.isSafeInteger(run.id)) return reject('the run did not come back');
  if (!(run.id < ownRunId)) return reject('not earlier than this run');
  if (run.repository?.full_name !== repo || run.head_repository?.full_name !== repo) return reject(`not a run of ${repo} on its own branch`);
  if (run.path !== TEST_WORKFLOW) return reject(`a ${run.path} run, not ${TEST_WORKFLOW}`);
  if (run.event !== 'pull_request' || !String(run.head_branch ?? '').startsWith(BATCH_BRANCH_PREFIX)) return reject('not a merge-queue batch run');
  const created = Date.parse(run.created_at);
  if (!Number.isFinite(created) || now - created > maxAgeMs) return reject('older than the reuse window');
  if (jobs === undefined) return { state: 'identity' };
  const verdict = jobs.filter((j) => j?.name === VERDICT_JOB);
  if (verdict.length > 1) return reject(`${verdict.length} "${VERDICT_JOB}" jobs`);
  const job = verdict[0];
  if (job && job.run_attempt !== undefined && job.run_attempt !== run.run_attempt) return reject('the verdict belongs to another attempt');
  if (job?.status === 'completed') return job.conclusion === 'success' ? { state: 'pass' } : reject(`its native adapter verdict is ${job.conclusion}`);
  if (run.status === 'completed') return reject('it completed without a native adapter verdict');
  return { state: 'pending', reason: job ? `its verdict is ${job.status}` : 'its native adapter has not reported' };
}

/**
 * Whether this run may reuse an earlier passing verdict for inputs `hash`.
 * `api(path)` returns parsed JSON or throws. Polls every `pollMs` while a
 * candidate is pending, until `waitMs`. Returns { reuse, runId?, reason, judged }.
 */
export async function decideReuse({ hash, repo, ownRunId, api, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMs = 0, pollMs = 120_000, log = () => {} }) {
  if (!SHA256.test(String(hash))) return { reuse: false, reason: `no valid input hash (${JSON.stringify(hash)})`, judged: [] };
  if (!Number.isSafeInteger(ownRunId) || ownRunId <= 0) return { reuse: false, reason: 'no valid run id for this run', judged: [] };
  const deadline = now() + waitMs;
  const name = `${INPUTS_ARTIFACT_PREFIX}${hash}`;
  const rejected = new Map();
  for (;;) {
    const page = api(`repos/${repo}/actions/artifacts?name=${name}&per_page=100`);
    if (!page || !Array.isArray(page.artifacts)) throw new Error('the artifacts response carried no artifact list');
    const ids = new Set();
    for (const a of page.artifacts) {
      if (a?.name !== name || a.expired === true) continue;
      if (!Number.isSafeInteger(a.workflow_run?.id)) throw new Error('an artifact carried no workflow run');
      if (a.workflow_run.id !== ownRunId) ids.add(a.workflow_run.id);
    }
    const judged = [];
    for (const id of [...ids].sort((x, y) => y - x)) {
      if (rejected.has(id)) { judged.push({ runId: id, state: 'reject', reason: rejected.get(id) }); continue; }
      const run = api(`repos/${repo}/actions/runs/${id}`);
      let verdict = judgeRun({ run, repo, ownRunId, now: now() });
      if (verdict.state === 'identity') {
        const jobs = api(`repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100`);
        if (!jobs || !Array.isArray(jobs.jobs)) throw new Error(`the jobs of run ${id} carried no job list`);
        // A verdict job past the first page would read as "not reported" and wait, never pass.
        if (Number.isSafeInteger(jobs.total_count) && jobs.total_count > jobs.jobs.length) throw new Error(`run ${id} has ${jobs.total_count} jobs, more than one page`);
        verdict = judgeRun({ run, jobs: jobs.jobs, repo, ownRunId, now: now() });
      }
      if (verdict.state === 'reject') rejected.set(id, verdict.reason);
      judged.push({ runId: id, ...verdict });
    }
    const pass = judged.find((j) => j.state === 'pass');
    if (pass) return { reuse: true, runId: pass.runId, reason: `run ${pass.runId} passed the native adapter on these inputs`, judged };
    const pending = judged.filter((j) => j.state === 'pending');
    const why = judged.map((j) => `run ${j.runId}: ${j.reason}`).join('; ');
    if (pending.length === 0) return { reuse: false, reason: judged.length === 0 ? 'no earlier run recorded these inputs' : `no earlier run passed on these inputs (${why})`, judged };
    if (now() >= deadline) return { reuse: false, reason: `still waiting when the wait ended (${why})`, judged };
    log(`waiting on ${pending.map((j) => `run ${j.runId} (${j.reason})`).join(', ')}`);
    await sleep(pollMs);
  }
}

const has = (block, line) => block.split('\n').some((l) => l === line);

/**
 * The native-adapter call's whole gate: the batch decision, then `!cancelled()`
 * (the reuse job it needs is skipped unless NATIVE_ADAPTER_REUSE=on, and a
 * skipped need would skip it too), then the reuse output: only an explicit
 * `true` skips, so a crashed or timed-out reuse job runs the adapter.
 */
export const reuseGate = (batchIf) => `${batchIf} && !cancelled() && needs.changes.result == 'success' && needs.native-adapter-reuse.outputs.reuse != 'true'`;

/** test.yml's reuse wiring: the gate, the verdict job and the aggregate. Only an `on` switch can skip the adapter. */
export function reuseWiringProblems(testText) {
  const out = [];
  const reuse = jobBlock(testText, REUSE_JOB_ID);
  const shadow = jobBlock(testText, SHADOW_JOB_ID);
  const verdict = jobBlock(testText, VERDICT_JOB_ID);
  const caller = jobBlock(testText, 'native-adapter') ?? '';
  if (reuse === null) return [`${TEST_WORKFLOW}: no ${REUSE_JOB_ID} job, which the native-adapter call's reuse gate reads`];
  if (!reuse.includes(`vars.${REUSE_VAR} == 'on'`)) out.push(`${TEST_WORKFLOW}: ${REUSE_JOB_ID} must run only with ${REUSE_VAR}=on; shadow and unset must never gate the adapter`);
  if (!has(caller, '    needs: [changes, native-adapter-reuse]')) out.push(`${TEST_WORKFLOW}: the native-adapter call must need exactly [changes, native-adapter-reuse]; the shadow job must not delay it`);
  if (shadow === null || !shadow.includes(`vars.${REUSE_VAR} == 'shadow'`) || !has(shadow, '    continue-on-error: true')) out.push(`${TEST_WORKFLOW}: ${SHADOW_JOB_ID} must exist, run only with ${REUSE_VAR}=shadow and be continue-on-error`);
  if (verdict === null || !has(verdict, `    name: ${VERDICT_JOB}`) || !has(verdict, '    needs: [changes, native-adapter]') || !verdict.includes("needs.native-adapter.result != 'skipped'") || !verdict.includes('[ "$NATIVE_ADAPTER_RESULT" = success ]')) {
    out.push(`${TEST_WORKFLOW}: ${VERDICT_JOB_ID} must be named "${VERDICT_JOB}", need [changes, native-adapter], skip when the adapter was skipped and fail unless it passed; a reused verdict must never be recorded as a run one`);
  }
  const needs = (jobBlock(testText, 'test') ?? '').match(/^ {4}needs: \[([^\]]*)\]/m);
  if (!needs || !needs[1].split(',').map((s) => s.trim()).includes(REUSE_JOB_ID)) out.push(`${TEST_WORKFLOW}: the Build + WASM + Rust + Node aggregate must need ${REUSE_JOB_ID}, so a reuse is judged and reported`);
  return out;
}
