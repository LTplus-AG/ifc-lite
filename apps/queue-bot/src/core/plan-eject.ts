/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Ejection and its evidence, shared by batch validation and the failure policy. */

import { pushOutcome } from './batching.js';
import type { PlanContext } from './plan-context.js';
import type { EjectReason, JobState } from './world.js';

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
