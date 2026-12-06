/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fail fast: act on a real failure before the required aggregate reports.
 *
 * ifc-lite's required `Build + WASM + Rust + Node` only reports once every job
 * it `needs` has finished, and fails if any of them failed. A job that failed
 * in minute 10 therefore held the batch (and every batch stacked on it) until
 * the slowest job finished, an hour later. `queue_ref.fail_fast_jobs` lists the
 * jobs that aggregate gates (absent or empty: this module does nothing). Once
 * one of them ends `failure` or `timed_out` on the tip of the bottom batch,
 * the aggregate is certain to fail, and this module acts on it the way
 * plan-failure.ts acts on the aggregate:
 *
 * - `pr` or `unknown`: ask `classify_unknown` now (with the kill switch on, its
 *   default applies at once). An answer or default of `pr` ejects the culprit
 *   and discards the batch now; any other answer waits for the run. `pr` goes
 *   through the decision too: the aggregate's failure reaches C-5 as its
 *   "Gate on dependencies" step, which is `unknown`, so a gated job's failure
 *   has always been decided by `classify_unknown`. classify.ts has no `pr`
 *   signatures; its only `pr` is the catch-all "a named step failed", which is
 *   no stronger evidence here than there. When the run finishes, C-5 reuses
 *   this decision instead of asking again (plan-failure.ts `askUnknown`).
 * - `flake-suspect`, `infra`: nothing early. The run finishes and C-5 judges
 *   the aggregate unchanged: "Gate on dependencies" is `unknown`, so a
 *   `classify_unknown` decision, and a `flake` answer reruns the failed jobs
 *   once. GitHub reruns failed jobs only once a run has completed. Cancelling
 *   the run to rerun it sooner would restart every long job still going from
 *   scratch (no time saved for the slowest lane) and add a cancelled-then-
 *   rerun attempt the failure policy was never built to judge.
 *
 * Only the bottom batch (the one on `main`) fails fast. A stacked batch holds
 * the PRs below it, so its gated job can fail because of a PR in a batch that
 * is still testing; acting on it would eject the wrong PR. Upper batches wait
 * for their aggregate, or are rebuilt when the batch below fails, as before.
 *
 * What counts: only jobs matching the policy list, whose latest attempt reads
 * `completed` with conclusion `failure` or `timed_out`, in a run still going
 * (a completed run is judged by the aggregate itself). A job retrying inside
 * itself (CI_SHARD_RETRY on the viewer shards) has no conclusion until its
 * retry is over, so a first attempt that failed never counts. `cancelled` and
 * `skipped` never count: the gate passes a skip, and a cancellation is not the
 * PR's doing.
 *
 * Records go in `batch.failures` under `early:<runId>#<attempt>`, apart from
 * the keys plan-failure.ts uses.
 */

import { classifyBatch } from './classify.js';
import { jobNameMatches } from './glob.js';
import { latestJobs, settledJob } from './plan-batches.js';
import type { PlanContext } from './plan-context.js';
import { EARLY_KEY_PREFIX, decisionVerdict, ejectCulprit, openUnknownDecision, verdictClass, type FailureOutcome } from './plan-failure.js';
import type { BatchMemory, JobState } from './world.js';

export { EARLY_KEY_PREFIX } from './plan-failure.js';

const EARLY_FAILING = new Set<JobState['conclusion']>(['failure', 'timed_out']);

export interface EarlyFailure {
  failed: JobState[];
  runs: Array<{ runId: number; attempt: number }>;
}

/** Gated jobs that already failed per still-running workflow run on `refSha`, ordered by run id then attempt. */
export function earlyFailures(ctx: PlanContext, refSha: string): EarlyFailure[] {
  const { failFastJobs, requiredChecks } = ctx.policy.queueRef;
  if (failFastJobs.length === 0) return [];
  const byRun = new Map<string, EarlyFailure>();
  for (const [name, hit] of latestJobs(refSha, ctx.world.runs)) {
    const { run } = hit;
    if (run.status === 'completed' || requiredChecks.includes(name)) continue;
    // A conclusion is final even while GitHub still reports the job `in_progress`:
    // settledJob reads it as completed, as the aggregate's own evaluation does.
    const job = settledJob(hit.job, run);
    if (job === null || !EARLY_FAILING.has(job.conclusion)) continue;
    if (!jobNameMatches(name, failFastJobs)) continue;
    const rk = `${run.runId}#${run.attempt}`;
    let group = byRun.get(rk);
    if (!group) {
      group = { failed: [], runs: [{ runId: run.runId, attempt: run.attempt }] };
      byRun.set(rk, group);
    }
    group.failed.push(job);
  }
  return [...byRun.values()].sort((a, b) => a.runs[0].runId - b.runs[0].runId || a.runs[0].attempt - b.runs[0].attempt);
}

export function earlyKey(e: EarlyFailure): string {
  return EARLY_KEY_PREFIX + e.runs.map((r) => `${r.runId}#${r.attempt}`).join(',');
}

/** Acts on an early real failure of the bottom testing batch, whose required checks are still pending. */
export function handleEarlyFailure(ctx: PlanContext, b: BatchMemory): FailureOutcome {
  if (b.refSha === null) return 'keep';
  const failures = earlyFailures(ctx, b.refSha);
  if (failures.length === 0) return 'keep';
  for (const early of failures) {
    if (handleRunEarlyFailure(ctx, b, early) === 'discard') return 'discard';
  }
  return 'keep';
}

function handleRunEarlyFailure(ctx: PlanContext, b: BatchMemory, early: EarlyFailure): FailureOutcome {
  const key = earlyKey(early);
  const note = ' (failed before the run finished; the required aggregate gates it)';
  const prior = b.failures?.[key];

  // Any job whose excerpt could not be read (download error or per-tick excerpt cap)
  // waits a tick before opening a new decision, but an already-open decision's
  // verdict is still acted on even when this tick's log download fails.
  const readJobs = early.failed.filter((j) => j.logError === undefined);

  if (prior?.action === 'decide') {
    const verdict = decisionVerdict(ctx, prior.decisionId ?? '');
    if (verdict === null) return 'keep';
    if (verdictClass(verdict) === 'pr') {
      const covered = new Set(prior.failedJobs ?? []);
      const decidedUnchecked = early.failed.filter((j) => covered.has(j.name) && !isEarlyChecked(b, early, j.name));
      const decided = decidedUnchecked.length > 0 ? decidedUnchecked : early.failed.filter((j) => covered.has(j.name));
      const active = readJobs.filter((j) => !isEarlyChecked(b, early, j.name));
      const evidence = decided.length > 0 ? decided : active.length > 0 ? active : readJobs.length > 0 ? readJobs : early.failed;
      return ejectCulprit(ctx, b, { failed: evidence }, key, { class: 'pr', rule: `${prior.rule}; classify_unknown ${prior.decisionId ?? ''} answered ${verdict}` }, note);
    }
    // Prior decision settled non-pr (`flake`/`infra`): mark its jobs checked so later ticks
    // spend log excerpts on unread jobs, and still classify distinct failures in the same run.
    if (prior.failedJobs === undefined) return 'keep';
    markEarlyChecked(b, early, prior.failedJobs);
    const covered = new Set(prior.failedJobs);
    const fresh = readJobs.filter((j) => !covered.has(j.name) && !isEarlyChecked(b, early, j.name));
    if (fresh.length === 0) return 'keep';
    return judgeJobs(ctx, b, early, fresh, key, note, prior.failedJobs);
  }
  if (prior || readJobs.length === 0) return 'keep';

  const unchecked = readJobs.filter((j) => !isEarlyChecked(b, early, j.name));
  if (unchecked.length === 0) return 'keep';
  return judgeJobs(ctx, b, early, unchecked, key, note, []);
}

function runKeyFor(early: EarlyFailure): string {
  return `${early.runs[0].runId}#${early.runs[0].attempt}`;
}

function isEarlyChecked(b: BatchMemory, early: EarlyFailure, name: string): boolean {
  return b.earlyChecked?.[runKeyFor(early)]?.includes(name) ?? false;
}

function markEarlyChecked(b: BatchMemory, early: EarlyFailure, names: readonly string[]): void {
  const rk = runKeyFor(early);
  const map = (b.earlyChecked ??= {});
  const next = new Set(map[rk] ?? []);
  for (const name of names) next.add(name);
  map[rk] = [...next].sort();
}

function judgeJobs(
  ctx: PlanContext,
  b: BatchMemory,
  early: EarlyFailure,
  jobs: readonly JobState[],
  key: string,
  note: string,
  covered: readonly string[],
): FailureOutcome {
  const cls = classifyBatch(jobs, ctx.policy);
  if (cls.class !== 'pr' && cls.class !== 'unknown') {
    markEarlyChecked(b, early, jobs.map((j) => j.name));
    return 'keep';
  }
  const rule = cls.class === 'pr' ? `${cls.rule}, no signature (gated by the required aggregate)` : cls.rule;

  const hp = ctx.policy.hooks.classifyUnknown;
  const culprit = b.entries.find((e) => !e.merged);
  const failedJobs = [...new Set([...covered, ...jobs.map((j) => j.name)])].sort();
  // Kill switch on: nobody can answer, the default applies now.
  if (!ctx.grokAvailable || hp.deadlineS === 0 || !culprit) {
    if (verdictClass(hp.default) !== 'pr') {
      markEarlyChecked(b, early, jobs.map((j) => j.name));
      if (b.failures?.[key]) b.failures[key].failedJobs = failedJobs;
      return 'keep';
    }
    return ejectCulprit(ctx, b, { failed: [...jobs] }, key, { class: 'pr', rule: `${rule}; classify_unknown default ${hp.default}` }, note);
  }
  openUnknownDecision(ctx, b, key, rule, culprit, failedJobs);
  return 'keep';
}
