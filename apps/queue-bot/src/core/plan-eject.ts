/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Ejection and its evidence, shared by batch validation and the failure policy. */

import { pushOutcome } from './batching.js';
import type { PlanContext } from './plan-context.js';
import type { BatchEntry, BatchMemory, EjectReason, JobState } from './world.js';

/** GitHub 405 merge refusals that reflect a standing branch/ruleset rule rather than a transient race. */
const RULE_VIOLATION_REFUSAL = /\(405\):[\s\S]*(?:repository rule violations|review requesting changes|required status check)/i;

/** GitHub 403 refusal for a GitHub native stacked PR: permanent on REST PUT /pulls/{n}/merge, never retryable. */
const STACKED_PR_REFUSAL = /\(403\):[\s\S]*merging stacked prs via this endpoint is not supported/i;

export function failureEvidence(failed: readonly JobState[]): string {
  return failed
    .map((j) => {
      const outcome = j.conclusion === 'timed_out' ? ' (timed out)' : j.conclusion === 'skipped' ? ' (skipped: did not run)' : '';
      return `${j.name}${outcome}${j.failedStep ? ` (step: ${j.failedStep})` : ''}${j.url ? ` ${j.url}` : ''}`;
    })
    .join('; ');
}

export function eject(ctx: PlanContext, pr: number, headSha: string, reason: EjectReason, evidence: string): void {
  ctx.mutate({ kind: 'eject', pr, reason, evidence });
  // A real CI failure is a PR outcome for the adaptive batch size; conflicts and readiness losses are not.
  if (reason === 'ci-failure') pushOutcome(ctx.mem, 'failed');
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

/**
 * Handles permanent GitHub merge refusals so one unmergeable PR cannot wedge
 * the head of the queue. Stacked-PR 403s eject and apply the hold label on the
 * first refusal; 405 rule violations eject once `maxRefusals` is exhausted.
 */
export function handlePermanentMergeRefusal(
  ctx: PlanContext,
  b: BatchMemory,
  next: BatchEntry,
  maxRefusals: number,
): boolean {
  const refused = next.mergeRefused;
  if (!refused) return false;
  if (STACKED_PR_REFUSAL.test(refused.detail)) {
    const reason = refused.detail.replace(/\s+/g, ' ').trim();
    eject(
      ctx,
      next.pr,
      next.headSha,
      'not-ready',
      `${reason} (unstack or open a standalone PR, then release ${ctx.policy.labels.hold} and push or comment /queue retry)`,
    );
    ctx.mem.entries[String(next.pr)].ejectedHead = next.headSha;
    const prState = ctx.prs.get(next.pr);
    if (!prState || !prState.labels.includes(ctx.policy.labels.hold)) {
      ctx.mutate({ kind: 'label', pr: next.pr, add: [ctx.policy.labels.hold], remove: [] });
      ctx.patchPr(next.pr, (p) => ({ ...p, labels: [...p.labels, ctx.policy.labels.hold] }));
    }
    ctx.emit({
      kind: 'alert',
      severity: 'info',
      text: `GitHub refused to merge stacked PR #${next.pr} from ${b.ref} (403); held and ejected #${next.pr} and rebuilding remaining PRs on main`,
    });
    return true;
  }
  if (refused.count >= maxRefusals && RULE_VIOLATION_REFUSAL.test(refused.detail)) {
    const reason = refused.detail.replace(/\s+/g, ' ').trim();
    eject(ctx, next.pr, next.headSha, 'not-ready', `${reason} (fix the blocking rule, then push or comment /queue retry)`);
    ctx.mem.entries[String(next.pr)].ejectedHead = next.headSha;
    ctx.emit({
      kind: 'alert',
      severity: 'info',
      text: `GitHub refused to merge #${next.pr} from ${b.ref} ${refused.count} times (rule violation); ejected #${next.pr} and rebuilding remaining PRs on main`,
    });
    return true;
  }
  return false;
}
