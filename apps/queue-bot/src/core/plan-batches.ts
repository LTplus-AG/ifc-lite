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

import { deferSpeculativeConflict } from './plan-conflict.js';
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

/** A run on `refSha` whose job list could not be read: no other run's job may stand in for its jobs. */
export function hasUnreadableRun(refSha: string, runs: readonly RunState[]): boolean {
  return runs.some((r) => r.headSha === refSha && r.unreadable === true);
}

/** Evaluates the required checks on a batch tip. The latest attempt of each job wins; pending while a run on it is unreadable. */
export function evaluateRuns(refSha: string, runs: readonly RunState[], required: readonly string[]): BatchResult {
  if (hasUnreadableRun(refSha, runs)) return { state: 'pending' };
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
  const landed = b.entries.filter((e) => e.merged);
  if (landed.length > 0) {
    const rest = b.entries.filter((e) => !e.merged).map((e) => `#${e.pr}`);
    const lastMerged = landed[landed.length - 1];
    const onIntermediate = lastMerged?.mergeSha !== undefined && lastMerged.mergeSha === ctx.world.base.sha;
    const where = onIntermediate ? 'main holds an exact but untested intermediate tree' : `main moved to ${ctx.world.base.sha.slice(0, 7)}`;
    ctx.emit({
      kind: 'alert',
      severity: 'info',
      text: `${b.ref} dropped after #${landed.map((e) => e.pr).join(', #')} merged: ${where}; ${rest.join(', ')} requeued`,
    });
  }
}

/**
 * The batch still sits where it was built. Stacked: on the tip of the batch
 * below. At the bottom with nothing merged: on `main` or the tip `main`'s tree
 * equals. Partly merged (C-8): `main` must still be the commit its last merged
 * entry landed as; anything else means something landed between two entries
 * of one batch, and the batch is dropped before another entry merges
 * (`checkBase` has already safety-paused for a `main` the queue did not write).
 */
function onValidBase(ctx: PlanContext, b: BatchMemory, prev: BatchMemory | undefined): boolean {
  const { mem } = ctx;
  if (prev) return b.baseSha === prev.refSha;
  const lastMerged = b.entries.filter((e) => e.merged).pop();
  if (lastMerged) return lastMerged.mergeSha !== undefined && lastMerged.mergeSha === mem.baseSha;
  return b.baseSha === mem.baseSha || b.baseSha === mem.baseEquivalent;
}

/**
 * Merges the next entry of a green batch on `main`, one entry per tick: each
 * merge needs the commit the previous one landed as (`expectedBaseSha`), which
 * only the runtime learns. Every entry's merge is checked by `merge.ts`
 * against the tree recorded for it on the batch ref, on the previous entry's
 * commit; the last entry's tree is the tested tip tree, so once the batch has
 * landed `main` equals what CI tested.
 *
 * Nothing merges until every unmerged entry is ready to: a batch that starts
 * landing should finish, not stop half-way behind a pending signal.
 *
 * A clean refusal (GitHub did not merge) comes back as `mergeRefused` on the
 * entry: retried after a backoff, and after `MAX_MERGE_REFUSALS` the batch is
 * dropped and rebuilt, so a refusal never waits for the batch timeout.
 */
function mergeNext(ctx: PlanContext, b: BatchMemory, notYet: ReadonlyMap<number, string>): 'keep' | 'discard' {
  const open = b.entries.filter((e) => !e.merged);
  const next = open[0];
  if (!next) return 'keep';
  const refused = next.mergeRefused;
  if (refused && refused.count >= MAX_MERGE_REFUSALS) {
    if (RULE_VIOLATION_REFUSAL.test(refused.detail)) {
      const reason = refused.detail.replace(/\s+/g, ' ').trim();
      eject(ctx, next.pr, next.headSha, 'not-ready', `${reason} (fix the blocking rule, then push or comment /queue retry)`);
      ctx.mem.entries[String(next.pr)].ejectedHead = next.headSha;
      ctx.emit({
        kind: 'alert',
        severity: 'info',
        text: `GitHub refused to merge #${next.pr} from ${b.ref} ${refused.count} times (rule violation); ejected #${next.pr} and rebuilding remaining PRs on main`,
      });
      return 'discard';
    }
    ctx.emit({
      kind: 'alert',
      severity: 'info',
      text: `GitHub refused to merge #${next.pr} from ${b.ref} ${refused.count} times (last: ${refused.detail}); dropping the batch, its PRs are rebuilt on main`,
    });
    return 'discard';
  }
  const waiting = open.find((e) => notYet.has(e.pr));
  if (waiting) {
    for (const e of open) {
      ctx.notes.set(e.pr, e === waiting ? `Passed on ${b.ref}; waiting to merge: ${notYet.get(e.pr)}` : `Passed on ${b.ref}; waiting to merge with #${waiting.pr}`);
    }
    return 'keep';
  }
  const missing = open.find((e) => e.tree === null || e.tree === '');
  if (missing) {
    ctx.emit({ kind: 'alert', severity: 'page', text: `${b.ref} passed but has no recorded tree for #${missing.pr}; not merging` });
    return 'keep';
  }
  const last = b.entries[b.entries.length - 1];
  if (b.tipTree && last.tree !== b.tipTree) {
    ctx.emit({ kind: 'alert', severity: 'page', text: `${b.ref} passed but its last entry's tree ${last.tree?.slice(0, 7)} is not the tested tip tree ${b.tipTree.slice(0, 7)}; not merging` });
    return 'keep';
  }
  if (refused && ctx.world.now < refused.at + mergeRetryMs(refused.count)) {
    ctx.notes.set(next.pr, `Passed on ${b.ref}; GitHub refused the merge (${refused.detail}), retrying`);
    return 'keep';
  }
  ctx.mutate({ kind: 'mergeEntry', batchId: b.id, pr: next.pr, headSha: next.headSha, expectTree: next.tree ?? '' });
  ctx.notes.set(next.pr, `Merging from ${b.ref}${b.entries.length > 1 ? ` (${b.entries.length - open.length + 1} of ${b.entries.length})` : ''}`);
  return 'keep';
}

/**
 * Clean merge refusals of one entry (GitHub did not act: 405 "Base branch was
 * modified", 409, 422, a PR closed or retargeted) before the batch is dropped
 * and its PRs rebuilt. Below it, the merge is planned again after a backoff.
 */
export const MAX_MERGE_REFUSALS = 3;

/** GitHub 405 merge refusals that reflect a standing branch/ruleset rule rather than a transient race. */
const RULE_VIOLATION_REFUSAL = /\(405\):[\s\S]*(?:repository rule violations|review requesting changes|required status check)/i;

/** Maximum time a partly merged batch may wait between entries (e.g. pending PR signal) before dropping. */
export const LANDING_TIMEOUT_MS = 15 * 60_000;

/** Spacing after a refused merge: 30 s on the 1st refusal, 60 s on the 2nd (3rd drops the batch). */
export function mergeRetryMs(refused: number): number {
  return 30_000 * 2 ** Math.min(Math.max(refused - 1, 0), 2);
}

/** Grace window past `batch_timeout_min` for a green batch held only by a pending PR-side readiness signal. */
const PASSED_WAIT_GRACE_MS = 15 * 60_000;

/** Validates and advances every active batch. Returns the batches still active, in stack order. */
export function evaluateBatches(ctx: PlanContext): BatchMemory[] {
  const { world, mem, policy } = ctx;
  const kept: BatchMemory[] = [];
  /** Batches whose required checks passed AND every batch below them passed this tick. */
  const passed = new Set<string>();
  let broken = false;

  for (const b of mem.batches) {
    const prev = kept[kept.length - 1];
    if (broken) {
      discard(ctx, b);
      continue;
    }

    if (!onValidBase(ctx, b, prev)) {
      discard(ctx, b);
      broken = true;
      continue;
    }

    const conflictIdx = b.conflict ? b.entries.findIndex((e) => e.pr === b.conflict?.pr) : -1;
    // A member read in part freezes its batch: no ejection (conflict, CI failure or a block), merge or judgement until a
    // full read (#13704 review). Only a broken stack and the timeouts still drop it, ejecting nobody.
    const frozen = b.entries.some((e) => !e.merged && ctx.readInPart(e.pr));
    let invalid = false;
    let prefixInvalid = false;
    // A required signal still pending on an entry holds that entry's merge (but never ejects).
    const notYet = new Map<number, string>();
    for (let i = 0; i < b.entries.length; i++) {
      const e = b.entries[i];
      if (e.merged) continue;
      const isConflictPr = b.conflict !== null && i === conflictIdx;
      const inPrefix = b.conflict !== null && (conflictIdx < 0 || i <= conflictIdx);
      const pr = ctx.prs.get(e.pr);
      if (frozen) continue;
      if (!pr || !isQueueLabelled(pr, policy)) {
        delete mem.entries[String(e.pr)];
        invalid = true;
        if (inPrefix) prefixInvalid = true;
        continue;
      }
      if (pr.headSha !== e.headSha) {
        // New head: the PR goes back to WAITING (entry reset in the candidate pass).
        ctx.notes.set(e.pr, `Removed from ${b.ref}: new commits pushed`);
        invalid = true;
        if (inPrefix) prefixInvalid = true;
        continue;
      }
      const r = readiness(pr, policy);
      // Pending signals (mergeability recomputing after a merge) never eject.
      if (!r.ready && !r.pending) {
        // A PR conflicting with main may also read `mergeable: dirty`; keep `conflict` as the ejection reason.
        if (isConflictPr && r.rule === 'mergeable') continue;
        invalid = true;
        if (inPrefix) prefixInvalid = true;
        if (r.rule === 'hold' || r.rule === 'base-branch') continue;
        eject(ctx, e.pr, e.headSha, 'not-ready', r.reason);
      } else if (!r.ready && r.rule !== 'mergeable') {
        // Mergeability recomputing is GitHub's own state, not a signal: the tested tree is what lands.
        notYet.set(e.pr, r.reason);
      }
    }
    if (b.conflict && !prefixInvalid && !frozen) {
      const culprit = conflictIdx >= 0 ? b.entries[conflictIdx] : undefined;
      if (!deferSpeculativeConflict(ctx, kept, b, conflictIdx)) {
        eject(ctx, b.conflict.pr, culprit?.headSha ?? '', 'conflict', b.conflict.detail);
      }
      discard(ctx, b);
      broken = true;
      continue;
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
    // A batch that has started landing gets a dedicated landing timeout (`LANDING_TIMEOUT_MS`)
    // instead of the 90-min test timeout: a merge past minute 89 still finishes, while any
    // non-safety-paused stall (pending PR signals or repeated HTTP 429s that do not record
    // `mergeRefused`) drops instead of leaving `main` on an intermediate tree indefinitely.
    // Safety-paused time is excluded because `resumeQueue` / `resumeSafety` refresh `lastMergedAt`.
    // A green batch not yet landing gets PASSED_WAIT_GRACE_MS past batch_timeout_min.
    const landing = b.entries.some((e) => e.merged);
    if (!landing && result?.state === 'passed' && (notYet.size > 0 || frozen) && age > timeoutMs + PASSED_WAIT_GRACE_MS) {
      ctx.emit({
        kind: 'alert',
        severity: 'info',
        text: `${b.ref} passed but remained waiting on a pending PR check past ${policy.queueRef.batchTimeoutMin} min + ${Math.round(PASSED_WAIT_GRACE_MS / 60_000)} min grace; rebuilding (PRs keep their place)`,
      });
      discard(ctx, b);
      broken = true;
      continue;
    }
    if (!landing && result?.state !== 'passed' && age > timeoutMs) {
      ctx.emit({
        kind: 'alert',
        severity: 'info',
        text: `${b.ref} ${b.status === 'building' ? 'never finished building' : 'timed out'} after ${policy.queueRef.batchTimeoutMin} min; rebuilding (PRs keep their place)`,
      });
      discard(ctx, b);
      broken = true;
      continue;
    }
    if (landing && !mem.pause.safety) {
      const landingSince = b.lastMergedAt ?? since + timeoutMs;
      if (world.now - landingSince > LANDING_TIMEOUT_MS) {
        ctx.emit({
          kind: 'alert',
          severity: 'info',
          text: `${b.ref} timed out while landing remaining entries after ${Math.round(LANDING_TIMEOUT_MS / 60_000)} min; dropping and requeuing`,
        });
        discard(ctx, b);
        broken = true;
        continue;
      }
    }

    if (result && !frozen) {
      if (result.state === 'passed' && (!prev || passed.has(prev.id))) passed.add(b.id);
      if (result.state === 'failed' && prev && !passed.has(prev.id)) {
        // A stacked batch carries every PR below it, so a failure here may be
        // theirs: judge it only once the batch below has passed. If that one
        // fails, `broken` drops this one unjudged; batch_timeout_min bounds the wait.
        for (const e of b.entries) ctx.notes.set(e.pr, `Failed on ${b.ref}; waiting for ${prev.ref} below before judging it`);
        kept.push(b);
        continue;
      }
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
      // (plan-fail-fast.ts). Bottom batch only (and not once landing has started).
      if (result.state === 'pending' && !prev && !landing && handleEarlyFailure(ctx, b) === 'discard') {
        discard(ctx, b);
        broken = true;
        continue;
      }
      // Only a safety pause stops a merge; a manual pause lets green batches land in order.
      if (result.state === 'passed' && !prev && !mem.pause.safety && mergeNext(ctx, b, notYet) === 'discard') {
        discard(ctx, b);
        broken = true;
        continue;
      }
    }
    kept.push(b);
  }
  return kept;
}
