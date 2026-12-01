/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Active-batch evaluation for `plan`: validity (head, label, readiness, base,
 * conflict, timeout), test results and the merge decision. Batches are a
 * stack, so once one is discarded every batch above it is rebuilt.
 */

import { isQueueLabelled } from './order.js';
import type { PlanContext } from './plan-context.js';
import { readiness } from './readiness.js';
import type { BatchMemory, EjectReason, JobState, RunState } from './world.js';

export type BatchResult =
  | { state: 'pending' }
  | { state: 'passed' }
  | { state: 'failed'; failed: JobState[]; runId: number };

const PASSING = new Set(['success', 'skipped', 'neutral']);
const FAILING = new Set(['failure', 'timed_out', 'cancelled']);

/** Evaluates the required checks on a batch tip. The latest attempt of each job wins. */
export function evaluateRuns(refSha: string, runs: readonly RunState[], required: readonly string[]): BatchResult {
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
  const failed: JobState[] = [];
  let runId = 0;
  let pending = false;
  for (const name of required) {
    const hit = latest.get(name);
    if (!hit || hit.job.status !== 'completed' || hit.job.conclusion === null) {
      pending = true;
      continue;
    }
    if (FAILING.has(hit.job.conclusion)) {
      failed.push(hit.job);
      runId = hit.run.runId;
    } else if (!PASSING.has(hit.job.conclusion)) {
      pending = true;
    }
  }
  if (failed.length > 0) return { state: 'failed', failed, runId };
  return pending ? { state: 'pending' } : { state: 'passed' };
}

export function failureEvidence(failed: readonly JobState[]): string {
  return failed
    .map((j) => `${j.name}${j.failedStep ? ` (step: ${j.failedStep})` : ''}${j.url ? ` ${j.url}` : ''}`)
    .join('; ');
}

function discard(ctx: PlanContext, b: BatchMemory): void {
  ctx.deleteRef(b.ref);
}

function eject(ctx: PlanContext, pr: number, headSha: string, reason: EjectReason, evidence: string): void {
  ctx.mutate({ kind: 'eject', pr, reason, evidence });
  ctx.event({
    kind: reason === 'conflict' ? 'pr.conflict' : 'pr.ejected',
    pr,
    headSha,
    reason,
    detail: evidence,
  });
  ctx.mem.entries[String(pr)] = {
    headSha,
    readySince: null,
    admitted: false,
    admitDecisionId: null,
    ejectedHead: reason === 'not-ready' ? null : headSha,
  };
  ctx.notes.set(pr, `Ejected: ${reason === 'not-ready' ? evidence : reason}`);
}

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
      }
    }
    if (invalid) {
      discard(ctx, b);
      broken = true;
      continue;
    }

    const timeoutMs = policy.queueRef.batchTimeoutMin * 60_000;
    // A batch stuck in `building` (the runtime never recorded the build) times out from creation.
    const since = b.testingSince ?? b.createdAt;
    if (world.now - since > timeoutMs) {
      ctx.emit({
        kind: 'alert',
        severity: 'info',
        text: `${b.ref} ${b.status === 'building' ? 'never finished building' : 'timed out'} after ${policy.queueRef.batchTimeoutMin} min; rebuilding (PRs keep their place)`,
      });
      discard(ctx, b);
      broken = true;
      continue;
    }

    if (b.status === 'testing' && b.refSha !== null) {
      const result = evaluateRuns(b.refSha, world.runs, policy.queueRef.requiredChecks);
      if (result.state === 'failed') {
        // Batch size 1: the only unmerged entry is the culprit. Bisect (C-8) replaces this.
        const culprit = b.entries.find((e) => !e.merged);
        if (culprit) eject(ctx, culprit.pr, culprit.headSha, 'ci-failure', failureEvidence(result.failed));
        discard(ctx, b);
        broken = true;
        continue;
      }
      // Only a safety pause stops a merge; a manual pause lets green batches land in order.
      if (result.state === 'passed' && !prev && !mem.pause.safety) {
        const next = b.entries.find((e) => !e.merged);
        if (next && next.tree !== null) {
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
