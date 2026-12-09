/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reusing an earlier merge-queue candidate's PASSING native-adapter verdict
 * (#12012). A stacked candidate carries the candidate ahead of it, so when its
 * own change lies outside the native adapter's inputs, both trees hold the same
 * trigger-equivalent inputs and the second hour-long run proves nothing new
 * (Version Packages #11546 and #11929 on 2026-11-29: runs 46249397867 and
 * 46249620427, trees df6fb20a57 and f38e98067d, which differ only in
 * apps/viewer/src/lib/foreign-script-noise{,.test}.ts).
 *
 * THE INPUT SET: trigger-equivalent, not "every byte the lane could read". It
 * is every tracked file of the tree (git blob id and mode, so byte identity)
 * that matches:
 *   - geometry-platform.yml's `on.pull_request.paths`, the FULL list a labelled
 *     PR runs on (a superset of the batch list, BATCH_EXCLUDE not removed), and
 *     BATCH_KEEP: what already decides whether the lane must run;
 *   - the workflows that drive the job: geometry-platform.yml, test.yml and
 *     every workflow or local action geometry-platform.yml calls;
 *   - every `scripts/` file geometry-platform.yml names, the batch decision CLI,
 *     this reuse CLI, and every `scripts/` module they import;
 *   - the toolchain pins (TOOLCHAIN_PINS): rust-toolchain.toml, pnpm-lock.yaml
 *     (the lane runs `pnpm install --frozen-lockfile`), package.json and any
 *     node version file.
 * A file the lane reads outside that set is a gap in the trigger list too, and
 * belongs in `on.pull_request.paths`. The hash is sha256 over a version line and
 * one `mode oid path` row per file, sorted by path; adding or removing a file in
 * the set changes it.
 *
 * WHICH VERDICT. Only one this module can prove, from the GitHub API and git:
 *   - recorded by a Test run (test.yml) of THIS repository, head repository
 *     included, that is a batch run of a merge queue: EITHER a `pull_request`
 *     from a mergify/merge-queue/ branch that mergify[bot] both started and
 *     triggered (MERGIFY_ACTOR), OR a `push` to a `queue/**` ref that the
 *     queue-bot App, named by the repository variable QUEUE_BOT_LOGIN, both
 *     started and triggered (unset: no queue push is ever trusted); created no
 *     more than MAX_AGE_MS ago and EARLIER than this run (a lower run id), so
 *     two candidates never wait on each other;
 *   - whose VERDICT_JOB completed with `success` in the run's latest attempt.
 *     That job runs only after the native adapter itself ran, and fails unless
 *     it passed, so a failed, cancelled or skipped (itself reused) adapter
 *     never counts, and a verdict is reused from the run that executed it only;
 *   - whose inputs THIS run re-derives (verifySource): the run's head commit,
 *     fetched by sha, has the tree its `tested-tree-<tree>` artifact names, and
 *     that tree hashes, with this run's code, to this run's hash. The
 *     `native-adapter-inputs-<hash>` artifact only finds candidates; its name is
 *     never trusted, so a run with a tampered test.yml (hashed, so another
 *     hash) cannot stand in for one with ours.
 * Anything else, an API or git error included, answers "run the adapter".
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { BATCH_KEEP, scriptImports } from './native-adapter-batch.mjs';
import { matchesAny } from './ci-path-coverage.mjs';
import { jobBlock, WORKFLOW } from './native-adapter-nightly.mjs';
import { jobCondition } from './workflow-job-condition.mjs';
import { BATCH_REF_EXPRESSION, isMergifyBatchRef, isQueueBotPushRun, isQueueBotRef, queueBotLogin } from './queue-ref.mjs';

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
export const DRY_JOB_ID = 'native-adapter-reuse-dry';
export const SHADOW_JOB_ID = 'native-adapter-reuse-shadow';
/** The only actor whose batch runs a verdict may come from: the merge queue itself. */
export const MERGIFY_ACTOR = 'mergify[bot]';
export const TREE_ARTIFACT_PREFIX = 'tested-tree-';
export const TOOLCHAIN_PINS = ['rust-toolchain.toml', 'pnpm-lock.yaml', 'package.json', '.nvmrc', '.node-version', '.tool-versions'];
export const HASH_VERSION = 'native-adapter-inputs v1';
/** A queue candidate's run ahead is minutes old; a day-old verdict is not the one ahead of it. */
export const MAX_AGE_MS = 12 * 60 * 60 * 1000;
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
export function judgeRun({ run, jobs, repo, ownRunId, now, maxAgeMs = MAX_AGE_MS, queueBotLogin: rawLogin }) {
  const reject = (reason) => ({ state: 'reject', reason });
  if (!run || !Number.isSafeInteger(run.id)) return reject('the run did not come back');
  if (!(run.id < ownRunId)) return reject('not earlier than this run');
  if (run.repository?.full_name !== repo || run.head_repository?.full_name !== repo) return reject(`not a run of ${repo} on its own branch`);
  if (run.path !== TEST_WORKFLOW) return reject(`a ${run.path} run, not ${TEST_WORKFLOW}`);
  const by = `started by ${run.actor?.login ?? '?'} / ${run.triggering_actor?.login ?? '?'}`;
  if (run.event === 'pull_request' && isMergifyBatchRef(run.head_branch)) {
    // No ruleset protects mergify/merge-queue/* branches: anyone with write access can push one.
    if (run.actor?.login !== MERGIFY_ACTOR || run.triggering_actor?.login !== MERGIFY_ACTOR) return reject(`${by}, not ${MERGIFY_ACTOR}`);
  } else if (run.event === 'push' && isQueueBotRef(run.head_branch)) {
    // Once the queue.json ruleset is applied, queue/** is protected and the queue
    // bot is its only bypass. The actor check is required regardless: before that
    // ruleset (or if it is ever relaxed) anyone with write access can push one, and
    // only the actor separates the bot's batch from a person's branch.
    const login = queueBotLogin(rawLogin);
    if (login === null) return reject('a queue/** push, but QUEUE_BOT_LOGIN names no queue-bot App, so no queue push is trusted');
    if (!isQueueBotPushRun(run, login)) return reject(`${by}, not ${login}`);
  } else {
    return reject('not a merge-queue batch run');
  }
  if (!/^[0-9a-f]{40}$/.test(String(run.head_sha))) return reject('no valid head sha');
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
 * `api(path)` returns parsed JSON or throws; `verifySource(run)` re-derives a
 * passing run's inputs ({ ok, reason }, see sourceVerifier). Polls every
 * `pollMs` while a candidate is pending, until `waitMs`. Returns
 * { reuse, runId?, reason, judged, waitedMs }.
 */
export async function decideReuse({ hash, repo, ownRunId, api, verifySource, queueBotLogin: login, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMs = 0, pollMs = 120_000, log = () => {} }) {
  if (typeof verifySource !== 'function') throw new Error('decideReuse needs verifySource: an artifact name alone proves nothing');
  if (!SHA256.test(String(hash))) return { reuse: false, reason: `no valid input hash (${JSON.stringify(hash)})`, judged: [] };
  if (!Number.isSafeInteger(ownRunId) || ownRunId <= 0) return { reuse: false, reason: 'no valid run id for this run', judged: [] };
  const started = now();
  const deadline = started + waitMs;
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
      let verdict = judgeRun({ run, repo, ownRunId, now: now(), queueBotLogin: login });
      if (verdict.state === 'identity') {
        const jobs = api(`repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100`);
        if (!jobs || !Array.isArray(jobs.jobs)) throw new Error(`the jobs of run ${id} carried no job list`);
        // A verdict job past the first page would read as "not reported" and wait, never pass.
        if (Number.isSafeInteger(jobs.total_count) && jobs.total_count > jobs.jobs.length) throw new Error(`run ${id} has ${jobs.total_count} jobs, more than one page`);
        verdict = judgeRun({ run, jobs: jobs.jobs, repo, ownRunId, now: now(), queueBotLogin: login });
      }
      if (verdict.state === 'pass') {
        const source = verifySource(run);
        if (!source?.ok) verdict = { state: 'reject', reason: `its inputs do not re-derive to this hash (${source?.reason ?? 'no answer'})` };
      }
      if (verdict.state === 'reject') rejected.set(id, verdict.reason);
      judged.push({ runId: id, ...verdict });
    }
    const pass = judged.find((j) => j.state === 'pass');
    if (pass) return { reuse: true, runId: pass.runId, reason: `run ${pass.runId} passed the native adapter on these inputs`, judged, waitedMs: now() - started };
    const pending = judged.filter((j) => j.state === 'pending');
    const why = judged.map((j) => `run ${j.runId}: ${j.reason}`).join('; ');
    if (pending.length === 0) return { reuse: false, reason: judged.length === 0 ? 'no earlier run recorded these inputs' : `no earlier run passed on these inputs (${why})`, judged, waitedMs: now() - started };
    if (now() >= deadline) return { reuse: false, reason: `still waiting when the wait ended (${why})`, judged, waitedMs: now() - started };
    log(`waiting on ${pending.map((j) => `run ${j.runId} (${j.reason})`).join(', ')}`);
    await sleep(pollMs);
  }
}

/**
 * Re-derives a candidate run's inputs: its `tested-tree-<tree>` artifact names
 * exactly one tree, its head commit (fetched by sha) has that tree, so the run
 * tested its own head and main had not moved under it, and that tree hashes,
 * with THIS run's code, to `hash`. `fetchCommit(sha)` makes the commit local.
 */
export function sourceVerifier({ root, repo, hash, api, eventPaths, fetchCommit }) {
  const cache = new Map();
  return (run) => {
    if (cache.has(run.id)) return cache.get(run.id);
    let answer;
    try {
      const page = api(`repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`);
      if (!page || !Array.isArray(page.artifacts)) throw new Error('the artifacts response carried no artifact list');
      if (Number.isSafeInteger(page.total_count) && page.total_count > page.artifacts.length) throw new Error(`run ${run.id} has more than one page of artifacts`);
      const trees = [...new Set(page.artifacts.filter((a) => a?.expired !== true && String(a?.name).startsWith(TREE_ARTIFACT_PREFIX)).map((a) => a.name.slice(TREE_ARTIFACT_PREFIX.length)))];
      if (trees.length !== 1 || !/^[0-9a-f]{40}$/.test(trees[0])) throw new Error(`${trees.length} tested-tree artifacts`);
      fetchCommit(run.head_sha);
      const headTree = execFileSync('git', ['-C', root, 'rev-parse', `${run.head_sha}^{tree}`], { encoding: 'utf8' }).trim();
      if (headTree !== trees[0]) throw new Error(`it tested tree ${trees[0].slice(0, 12)}, not its head's ${headTree.slice(0, 12)}`);
      const derived = hashTree(root, run.head_sha, eventPaths).hash;
      answer = derived === hash ? { ok: true, reason: `tree ${headTree.slice(0, 12)} hashes to ${hash.slice(0, 12)}` } : { ok: false, reason: `its tree hashes to ${derived.slice(0, 12)}` };
    } catch (err) {
      answer = { ok: false, reason: err.message.split('\n')[0] };
    }
    cache.set(run.id, answer);
    return answer;
  };
}

/** Why `reuse`/`reused_run` outputs cannot stand for a verdict, or null when they can. */
export function reusedRunProblem(reuse, reusedRun) {
  if (reuse !== 'true') return null;
  return /^[0-9]+$/.test(String(reusedRun ?? '')) ? null : `reuse=true names no numeric reused_run (${JSON.stringify(reusedRun ?? '')})`;
}

/**
 * The shadow comparison: the dry `--decide` job's answer against this run's
 * own native adapter. MATCH only when it would have reused AND the adapter
 * that ran passed; every other answer is a MISMATCH, and a reuse that the
 * adapter's own failure contradicts says DISAGREES.
 */
export function shadowLine({ dryResult, reuse, reusedRun, waited, reason, own }) {
  const w = /^[0-9]+$/.test(String(waited ?? '')) ? `${waited} s` : 'unknown time';
  if (dryResult !== 'success' || (reuse !== 'true' && reuse !== 'false')) return `MISMATCH: the shadow decision did not report (job ${dryResult || 'unknown'}); this run's own native adapter: ${own}`;
  const bad = reusedRunProblem(reuse, reusedRun);
  if (bad) return `MISMATCH: ${bad}, which the aggregate would fail; this run's own native adapter: ${own}`;
  if (reuse === 'true') {
    return own === 'success'
      ? `MATCH: would have reused run ${reusedRun} after waiting ${w}; this run's own native adapter: success (agrees)`
      : `MISMATCH: would have reused run ${reusedRun} after waiting ${w}, but this run's own native adapter: ${own} (DISAGREES)`;
  }
  return `MISMATCH: would have run the adapter after waiting ${w} (${reason || 'no reason given'}); this run's own native adapter: ${own}`;
}

const has = (block, line) => block.split('\n').some((l) => l === line);
const BATCH_TRIGGERED = "needs.changes.outputs.batch == 'true' && needs.changes.outputs.noop != 'true' && needs.changes.outputs.native_adapter != 'false' && needs.changes.outputs.native_inputs != ''";

/**
 * The native-adapter call's whole gate: the batch decision, then `!cancelled()`
 * (the reuse job it needs is skipped unless NATIVE_ADAPTER_REUSE=on, and a
 * skipped need would skip it too), then the reuse output: only an explicit
 * `true` skips, so a crashed or timed-out reuse job runs the adapter.
 */
export const reuseGate = (batchIf) => `${batchIf} && !cancelled() && needs.changes.result == 'success' && needs.native-adapter-reuse.outputs.reuse != 'true'`;

/** The exact `if:` of each reuse job, compared whole after parsing, so `== 'on' || true` is refused. */
export const REUSE_CONDITIONS = {
  [REUSE_JOB_ID]: `${BATCH_TRIGGERED} && vars.${REUSE_VAR} == 'on'`,
  [DRY_JOB_ID]: `${BATCH_TRIGGERED} && vars.${REUSE_VAR} == 'shadow'`,
  [SHADOW_JOB_ID]: `${BATCH_TRIGGERED} && vars.${REUSE_VAR} == 'shadow' && !cancelled()`,
  [VERDICT_JOB_ID]: "needs.changes.outputs.batch == 'true' && needs.changes.outputs.native_inputs != '' && !cancelled() && needs.native-adapter.result != 'skipped'",
};
/** The `changes` step that hashes the inputs; only a set switch runs it. */
export const HASH_STEP_IF = `(vars.${REUSE_VAR} == 'on' || vars.${REUSE_VAR} == 'shadow') && (steps.lane.outputs.batch == 'true' || ${BATCH_REF_EXPRESSION}) && steps.noop.outputs.noop != 'true' && steps.nativeadapter.outputs.native_adapter != 'false'`;
/** A literal GitHub expression, built so no string holds a template-looking `${`. */
const gh = (e) => '$' + '{{ ' + e + ' }}';
/** Lines the aggregate must carry: reuse and verdict are evidence, the adapter is judged, a skip needs a numeric reused run. */
export const AGGREGATE_LINES = [
  '              native-adapter-reuse|native-adapter-verdict)',
  `          na_result="${gh('needs.native-adapter.result')}"`,
  `          na_reuse="${gh('needs.native-adapter-reuse.outputs.reuse')}"`,
  `          reused_run="${gh('needs.native-adapter-reuse.outputs.reused_run')}"`,
  '          if [[ "$na_result" == skipped && "$na_batch" == true && "$na_noop" != true && "$na_decision" != false ]]; then',
  '            if [[ "$na_reuse" == true && "$reused_run" =~ ^[0-9]+$ ]]; then',
];

/** test.yml's reuse wiring: the gates, the dry and shadow jobs, the verdict job and the aggregate. */
export function reuseWiringProblems(testText) {
  const out = [];
  const bad = (msg) => out.push(`${TEST_WORKFLOW}: ${msg}`);
  for (const [id, expected] of Object.entries(REUSE_CONDITIONS)) {
    const block = jobBlock(testText, id);
    if (block === null) { bad(`no ${id} job`); continue; }
    let cond;
    try { cond = jobCondition(block, id)?.replace(/\s+/g, ' ') ?? null; } catch (err) { bad(err.message); continue; }
    if (cond !== expected) bad(`${id} must be gated on exactly: if: ${expected} (found ${JSON.stringify(cond)})`);
  }
  const reuse = jobBlock(testText, REUSE_JOB_ID) ?? '';
  const dry = jobBlock(testText, DRY_JOB_ID) ?? '';
  const shadow = jobBlock(testText, SHADOW_JOB_ID) ?? '';
  const verdict = jobBlock(testText, VERDICT_JOB_ID) ?? '';
  const caller = jobBlock(testText, 'native-adapter') ?? '';
  if (!has(caller, '    needs: [changes, native-adapter-reuse]')) bad('the native-adapter call must need exactly [changes, native-adapter-reuse]; the shadow jobs must not delay it');
  for (const [id, block] of [[REUSE_JOB_ID, reuse], [DRY_JOB_ID, dry]]) {
    if (!has(block, '    needs: changes') || !has(block, `        run: node ${REUSE_CLI} --decide`)) bad(`${id} must need only changes and run node ${REUSE_CLI} --decide (shadow exercises the on path)`);
  }
  if (!has(dry, '    continue-on-error: true') || !has(shadow, '    continue-on-error: true')) bad(`${DRY_JOB_ID} and ${SHADOW_JOB_ID} must be continue-on-error`);
  if (!has(shadow, `    needs: [changes, native-adapter, ${DRY_JOB_ID}]`) || !has(shadow, `        run: node ${REUSE_CLI} --shadow`)) bad(`${SHADOW_JOB_ID} must need [changes, native-adapter, ${DRY_JOB_ID}] and run --shadow`);
  // Nothing on the verdict path may wait on the dry decision.
  for (const m of testText.matchAll(/^ {4}needs: \[([^\]]*)\]/gm)) {
    if (m[1].split(',').map((x) => x.trim()).includes(DRY_JOB_ID) && m[0] !== `    needs: [changes, native-adapter, ${DRY_JOB_ID}]`) bad(`only ${SHADOW_JOB_ID} may need ${DRY_JOB_ID}`);
  }
  if (!has(verdict, `    name: ${VERDICT_JOB}`) || !has(verdict, '    needs: [changes, native-adapter]') || !has(verdict, '          [ "$NATIVE_ADAPTER_RESULT" = success ]')) {
    bad(`${VERDICT_JOB_ID} must be named "${VERDICT_JOB}", need [changes, native-adapter] and fail unless the adapter passed; a reused verdict must never be recorded as a run one`);
  }
  const step = testText.match(/^ {6}- name: [^\n]*\n {8}id: nativeinputs\n((?: {8}.*\n)+)/m);
  if (!step || !has(step[1], `        if: ${HASH_STEP_IF}`) || !has(step[1], '        continue-on-error: true')) bad(`the nativeinputs step must be continue-on-error and gated on exactly: if: ${HASH_STEP_IF}`);
  const aggregate = jobBlock(testText, 'test') ?? '';
  const needs = aggregate.match(/^ {4}needs: \[([^\]]*)\]/m)?.[1].split(',').map((x) => x.trim()) ?? [];
  for (const id of [REUSE_JOB_ID, VERDICT_JOB_ID]) if (!needs.includes(id)) bad(`the Build + WASM + Rust + Node aggregate must need ${id}, so a reuse is reported and checked`);
  for (const line of AGGREGATE_LINES) if (!has(aggregate, line)) bad(`the aggregate must carry: ${line.trim()}`);
  // PR-time screen for the usual exemptions (a second `continue`, `break`, fall-through, a narrowed failure arm);
  // the authority is the test's bash probe, which runs the real loop with each job failed.
  const loopBody = aggregate.match(/^( +)for j in "\$\{!results\[@\]\}"; do\n([\s\S]*?)^\1done$/m)?.[2] ?? '';
  const loop = loopBody.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  const continues = loop.match(/\bcontinue\b/g)?.length ?? 0;
  const evidenceArm = loop.includes(`${AGGREGATE_LINES[0]}\n                continue ;;\n`);
  const judged = loop.includes('            case "$r" in\n              success|skipped) ;;\n              *) fail=1 ;;\n            esac\n');
  if (continues !== 1 || !evidenceArm || !judged || /;;&|;&|\bbreak\b/.test(loop)) bad(`the aggregate may exempt exactly ${REUSE_JOB_ID} and ${VERDICT_JOB_ID} from judgement, in one arm and with the only continue of its results loop`);
  return out;
}
