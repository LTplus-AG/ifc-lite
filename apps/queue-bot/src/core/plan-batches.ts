/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Active-batch evaluation for `plan`: validity (head, label, readiness, base,
 * conflict), then test results, then timeout. A batch whose required checks
 * have already passed is not discarded for age, unless a pending PR-side
 * signal holds the merge past a short grace. Batches are a stack, so once
 * one is discarded every batch above it is rebuilt.
 */

import { isQueueLabelled } from './order.js';
import type { PlanContext } from './plan-context.js';
import { eject } from './plan-eject.js';
import { handleEarlyFailure } from './plan-fail-fast.js';
import { handleFailure } from './plan-failure.js';
import { readiness } from './readiness.js';
import type { BatchMemory, JobState, RunState } from './world.js';

export { failureEvidence } from './plan-eject.js';

export type BatchResult =
  | { state: 'pending' }
  | { state: 'passed' }
  | { state: 'failed'; failed: JobState[]; runId: number; runs: Array<{ runId: number; attempt: number }> };

const PASSING = new Set(['success', 'neutral']);

/** A conclusion that satisfies a required check. */
export function isPassing(conclusion: JobState['conclusion']): boolean {
  return conclusion !== null && PASSING.has(conclusion);
}
/**
 * `skipped` is not a pass: a required job skipped on a queue ref means its
 * lane did not run, and Mergify's `check-success` never accepted it either.
 * It is final for that attempt (waiting would only reach the batch timeout,
 * which rebuilds and skips again), so it fails the batch. `classify.ts` makes
 * it `unknown`, so the `classify_unknown` decision (default `pr`) decides.
 */
const FAILING = new Set(['failure', 'timed_out', 'cancelled', 'skipped']);

/**
 * A job as the planner judges it. GitHub's jobs API can report a job as
 * `in_progress` with a conclusion and `completed_at` set, for over an hour,
 * while its run is `completed` (live sandbox, run 46712379857: an exit-137
 * job). A job is therefore finished once it has a conclusion OR its run is
 * completed; a job left without a conclusion in a completed run never got a
 * result and counts as `cancelled` (classify: infra unless a step failed).
 * Returns null while the job is still going.
 */
export function settledJob(job: JobState, run: RunState): JobState | null {
  if (job.status === 'completed' && job.conclusion !== null) return job;
  if (job.conclusion !== null) return { ...job, status: 'completed' };
  if (run.status === 'completed') return { ...job, status: 'completed', conclusion: 'cancelled' };
  return null;
}

/** Each job name on a batch tip, from its latest attempt (then the newest run). */
export function latestJobs(refSha: string, runs: readonly RunState[]): Map<string, { job: JobState; run: RunState }> {
  const latest = new Map<string, { job: JobState; run: RunState }>();
  for (const run of runs) {
    if (run.headSha !== refSha) continue;
    for (const job of run.jobs) {
      const prev = latest.get(job.name);
      if (!prev || run.attempt > prev.run.attempt || (run.attempt === prev.run.attempt && run.runId > prev.run.runId)) {
        latest.set(job.name, { job, run });
      }
    }
  }
  return latest;
}

/** Evaluates the required checks on a batch tip. The latest attempt of each job wins. */
export function evaluateRuns(refSha: string, runs: readonly RunState[], required: readonly string[]): BatchResult {
  const latest = latestJobs(refSha, runs);
  const failed: JobState[] = [];
  const failedRuns = new Map<number, number>();
  let runId = 0;
  let pending = false;
  for (const name of required) {
    const hit = latest.get(name);
    const job = hit ? settledJob(hit.job, hit.run) : null;
    if (!hit || !job || job.conclusion === null) {
      pending = true;
      continue;
    }
    if (FAILING.has(job.conclusion)) {
      failed.push(job);
      runId = hit.run.runId;
      failedRuns.set(hit.run.runId, hit.run.attempt);
    } else if (!PASSING.has(job.conclusion)) {
      pending = true;
    }
  }
  if (failed.length > 0) {
    const runs = [...failedRuns.entries()].map(([id, attempt]) => ({ runId: id, attempt })).sort((a, b) => a.runId - b.runId);
    return { state: 'failed', failed, runId, runs };
  }
  return pending ? { state: 'pending' } : { state: 'passed' };
}

/**
 * Drops a batch: deletes its ref and cancels the CI still running on its tip.
 * Deleting a ref does not stop its runs; left alone they hold runners the
 * batches stacked behind it are waiting for.
 */
function discard(ctx: PlanContext, b: BatchMemory): void {
  ctx.deleteRef(b.ref);
  if (b.refSha !== null) ctx.cancelRuns(b.id, b.ref, b.refSha);
}

/** Grace window past `batch_timeout_min` for a green batch held only by a pending PR-side readiness signal. */
const PASSED_WAIT_GRACE_MS = 15 * 60_000;

/** Validates and advances every active batch. Returns the batches still active, in stack order. */
export function evaluateBatches(ctx: PlanContext): BatchMemory[] {
  const { world, mem, policy } = ctx;
  const kept: BatchMemory[] = [];
  let broken = false;

  for (const b of mem.batches) {
    const prev = kept[kept.length - 1];
    if (broken) {
      discard(ctx, b);
      continue;
    }

    if (b.conflict) {
      const culprit = b.entries.find((e) => e.pr === b.conflict?.pr);
      eject(ctx, b.conflict.pr, culprit?.headSha ?? '', 'conflict', b.conflict.detail);
      discard(ctx, b);
      broken = true;
      continue;
    }

    const validBases = prev ? [prev.refSha] : [mem.baseSha, mem.baseEquivalent];
    if (!validBases.includes(b.baseSha)) {
      discard(ctx, b);
      broken = true;
      continue;
    }

    let invalid = false;
    // A required signal still pending on an entry holds that entry's merge (but never ejects).
    const notYet = new Map<number, string>();
    for (const e of b.entries) {
      if (e.merged) continue;
      const pr = ctx.prs.get(e.pr);
      if (!pr || !isQueueLabelled(pr, policy)) {
        delete mem.entries[String(e.pr)];
        invalid = true;
        continue;
      }
      if (pr.headSha !== e.headSha) {
        // New head: the PR goes back to WAITING (entry reset in the candidate pass).
        ctx.notes.set(e.pr, `Removed from ${b.ref}: new commits pushed`);
        invalid = true;
        continue;
      }
      const r = readiness(pr, policy);
      // Pending signals (mergeability recomputing after a merge) never eject.
      if (!r.ready && !r.pending) {
        invalid = true;
        if (r.rule === 'hold') continue;
        eject(ctx, e.pr, e.headSha, 'not-ready', r.reason);
      } else if (!r.ready && r.rule !== 'mergeable') {
        // Mergeability recomputing is GitHub's own state, not a signal: the tested tree is what lands.
        notYet.set(e.pr, r.reason);
      }
    }
    if (invalid) {
      discard(ctx, b);
      broken = true;
      continue;
    }

    const result =
      b.status === 'testing' && b.refSha !== null
        ? evaluateRuns(b.refSha, world.runs, policy.queueRef.requiredChecks)
        : null;

    const timeoutMs = policy.queueRef.batchTimeoutMin * 60_000;
    // A batch stuck in `building` (the runtime never recorded the build) times out from creation.
    const since = b.testingSince ?? b.createdAt;
    const age = world.now - since;
    // A green batch with nothing holding the merge is not discarded for age: the
    // bottom one merges, a stacked one waits for `prev`, and a safety pause keeps it.
    // One held by a pending PR-side signal gets a short grace, then is dropped
    // (the PR keeps its place and is rebuilt once that signal clears).
    if (result?.state === 'passed' && notYet.size > 0 && age > timeoutMs + PASSED_WAIT_GRACE_MS) {
      ctx.emit({
        kind: 'alert',
        severity: 'info',
        text: `${b.ref} passed but remained waiting on a pending PR check past ${policy.queueRef.batchTimeoutMin} min + ${Math.round(PASSED_WAIT_GRACE_MS / 60_000)} min grace; rebuilding (PRs keep their place)`,
      });
      discard(ctx, b);
      broken = true;
      continue;
    }
    if (result?.state !== 'passed' && age > timeoutMs) {
      ctx.emit({
        kind: 'alert',
        severity: 'info',
        text: `${b.ref} ${b.status === 'building' ? 'never finished building' : 'timed out'} after ${policy.queueRef.batchTimeoutMin} min; rebuilding (PRs keep their place)`,
      });
      discard(ctx, b);
      broken = true;
      continue;
    }

    if (result) {
      if (result.state === 'failed') {
        // C-5: rerun a flake suspect once, trip the breaker on repeated infra,
        // ask about `unknown`, eject a real failure (plan-failure.ts).
        if (handleFailure(ctx, b, result) === 'discard') {
          discard(ctx, b);
          broken = true;
          continue;
        }
        kept.push(b);
        continue;
      }
      // Fail fast: a job the aggregate gates failed for real before the aggregate reported
      // (plan-fail-fast.ts). Bottom batch only: a stacked batch holds the PRs below it.
      if (result.state === 'pending' && !prev && handleEarlyFailure(ctx, b) === 'discard') {
        discard(ctx, b);
        broken = true;
        continue;
      }
      // Only a safety pause stops a merge; a manual pause lets green batches land in order.
      if (result.state === 'passed' && !prev && !mem.pause.safety) {
        const next = b.entries.find((e) => !e.merged);
        const wait = next && notYet.get(next.pr);
        if (next && wait) {
          ctx.notes.set(next.pr, `Passed on ${b.ref}; waiting to merge: ${wait}`);
        } else if (next && next.tree !== null) {
          ctx.mutate({ kind: 'mergeEntry', batchId: b.id, pr: next.pr, headSha: next.headSha, expectTree: next.tree });
          ctx.notes.set(next.pr, `Merging from ${b.ref}`);
        } else if (next) {
          ctx.emit({ kind: 'alert', severity: 'page', text: `${b.ref} passed but has no recorded tree for #${next.pr}; not merging` });
        }
      }
    }
    kept.push(b);
  }
  return kept;
}
