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
 * jobs that aggregate gates; once one of them ends `failure` or `timed_out` on
 * the batch tip, the outcome of the aggregate is known, and this module acts
 * on it the way plan-failure.ts would act on the aggregate:
 *
 * - `pr`: eject the culprit and discard the batch now (batches above rebuild).
 * - `unknown`: ask `classify_unknown` now; an answer (or default) of `pr`
 *   ejects now. Any other answer waits for the run to finish.
 * - `flake-suspect`, `infra`: wait for the run to finish, as before. GitHub
 *   reruns failed jobs only once a run has completed. Cancelling the run to
 *   rerun it sooner would also restart every long job still going from
 *   scratch (no time saved for the slowest lane), and would turn the rerun
 *   into a cancelled-then-rerun attempt the failure policy never had to judge.
 *   The run's own result then goes through plan-failure.ts unchanged: single
 *   rerun, breaker, eject.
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
 * the keys plan-failure.ts uses, so the aggregate's own result is still
 * judged exactly as before when the run finishes.
 */

import { classifyBatch } from './classify.js';
import { jobNameMatches } from './glob.js';
import { latestJobs } from './plan-batches.js';
import type { PlanContext } from './plan-context.js';
import { decisionVerdict, ejectCulprit, openUnknownDecision, verdictClass, type FailureOutcome } from './plan-failure.js';
import type { BatchMemory, JobState } from './world.js';

export const EARLY_KEY_PREFIX = 'early:';

const EARLY_FAILING = new Set<JobState['conclusion']>(['failure', 'timed_out']);

export interface EarlyFailure {
  failed: JobState[];
  runs: Array<{ runId: number; attempt: number }>;
}

/** Gated jobs that already failed in a run still going on `refSha`; null when none. */
export function earlyFailure(ctx: PlanContext, refSha: string): EarlyFailure | null {
  const { failFastJobs, requiredChecks } = ctx.policy.queueRef;
  if (failFastJobs.length === 0) return null;
  const failed: JobState[] = [];
  const runs = new Map<number, number>();
  for (const [name, { job, run }] of latestJobs(refSha, ctx.world.runs)) {
    if (run.status === 'completed' || requiredChecks.includes(name)) continue;
    if (job.status !== 'completed' || !EARLY_FAILING.has(job.conclusion)) continue;
    if (!jobNameMatches(name, failFastJobs)) continue;
    failed.push(job);
    runs.set(run.runId, run.attempt);
  }
  if (failed.length === 0) return null;
  return { failed, runs: [...runs.entries()].map(([runId, attempt]) => ({ runId, attempt })).sort((a, b) => a.runId - b.runId) };
}

export function earlyKey(e: EarlyFailure): string {
  return EARLY_KEY_PREFIX + e.runs.map((r) => `${r.runId}#${r.attempt}`).join(',');
}

/** Acts on an early real failure of a testing batch whose required checks are still pending. */
export function handleEarlyFailure(ctx: PlanContext, b: BatchMemory): FailureOutcome {
  if (b.refSha === null) return 'keep';
  const early = earlyFailure(ctx, b.refSha);
  if (early === null) return 'keep';
  const key = earlyKey(early);
  const note = ' (failed before the run finished; the required aggregate gates it)';
  const prior = b.failures?.[key];

  if (prior?.action === 'decide') {
    const verdict = decisionVerdict(ctx, prior.decisionId ?? '');
    if (verdict === null || verdictClass(verdict) !== 'pr') return 'keep';
    return ejectCulprit(ctx, b, early, key, { class: 'pr', rule: `classify_unknown ${prior.decisionId ?? ''} answered ${verdict}` }, note);
  }
  if (prior) return 'keep';

  const cls = classifyBatch(early.failed, ctx.policy);
  if (cls.class === 'pr') return ejectCulprit(ctx, b, early, key, cls, note);
  // A job whose log excerpt was not read this tick (per-tick budget) may classify
  // differently once read: wait for it rather than open a decision on no evidence.
  if (early.failed.some((j) => j.logError?.stage === 'not-read')) return 'keep';
  if (cls.class !== 'unknown') return 'keep';

  const hp = ctx.policy.hooks.classifyUnknown;
  const culprit = b.entries.find((e) => !e.merged);
  // Kill switch on: nobody can answer, the default applies now.
  if (!ctx.grokAvailable || hp.deadlineS === 0 || !culprit) {
    if (verdictClass(hp.default) !== 'pr') return 'keep';
    return ejectCulprit(ctx, b, early, key, { class: 'pr', rule: `unknown (${cls.rule}); classify_unknown default ${hp.default}` }, note);
  }
  openUnknownDecision(ctx, b, key, cls.rule, culprit);
  return 'keep';
}
