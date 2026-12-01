/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Failure classification (build plan C-4, implementation plan §3.4 step 1).
 * Rules come from the policy; Grok Bot only decides what lands in `unknown`
 * (the `classify_unknown` hook). The failure policy that acts on these
 * classes is C-5.
 *
 * Signatures are regular expressions tested against `"<job>:<step>"` and
 * against the failed step's log excerpt, so `Detect changes:runner` targets a
 * job/step pair while `exit code 137` targets log text.
 */

import type { QueuePolicy } from './policy.js';
import type { JobState } from './world.js';

export type FailureClass = 'pr' | 'flake-suspect' | 'infra' | 'unknown';

export interface Classification {
  class: FailureClass;
  /** Which rule decided, for the decision log and the eject evidence. */
  rule: string;
}

function firstMatch(signatures: readonly string[], haystacks: readonly string[]): string | null {
  for (const sig of signatures) {
    const re = new RegExp(sig, 'i');
    if (haystacks.some((h) => re.test(h))) return sig;
  }
  return null;
}

/** Classifies one failed job. A job that did not fail is a caller error. */
export function classifyJob(job: JobState, policy: QueuePolicy): Classification {
  if (job.status !== 'completed' || !(job.conclusion === 'failure' || job.conclusion === 'timed_out' || job.conclusion === 'cancelled')) {
    throw new Error(`classifyJob: ${job.name} did not fail (${job.status}/${String(job.conclusion)})`);
  }
  const step = job.failedStep ?? '';
  const haystacks = [`${job.name}:${step}`, job.logExcerpt ?? ''];

  const infra = firstMatch(policy.failure.infraSignatures, haystacks);
  if (infra) return { class: 'infra', rule: `infra signature /${infra}/` };

  if (step && policy.failure.setupSteps.some((s) => s.toLowerCase() === step.toLowerCase())) {
    return { class: 'infra', rule: `setup step "${step}"` };
  }

  const flake = firstMatch(policy.failure.flakeSignatures, haystacks);
  if (flake) return { class: 'flake-suspect', rule: `flake signature /${flake}/` };

  // Cancelled without a step: the run was stopped from outside (superseded,
  // runner lost before reporting). Nothing to blame on the PR.
  if (job.conclusion === 'cancelled' && !step) return { class: 'infra', rule: 'cancelled before any step failed' };

  // A named step failed and nothing points at the runner: the PR's code did it.
  if (step && job.conclusion === 'failure') return { class: 'pr', rule: `step "${step}" failed` };

  return { class: 'unknown', rule: step ? `${String(job.conclusion)} in step "${step}"` : `${String(job.conclusion)} with no failed step` };
}

const SEVERITY: Record<FailureClass, number> = { pr: 0, unknown: 1, 'flake-suspect': 2, infra: 3 };

/**
 * Classifies a failed batch from its failed jobs. Any `pr` failure makes the
 * batch `pr`; otherwise `unknown` beats `flake-suspect` beats `infra`, so a
 * batch is only `infra` when every failure is infra.
 */
export function classifyBatch(failed: readonly JobState[], policy: QueuePolicy): Classification & { jobs: Classification[] } {
  if (failed.length === 0) throw new Error('classifyBatch: no failed jobs');
  const jobs = failed.map((j) => classifyJob(j, policy));
  const worst = jobs.reduce((a, b) => (SEVERITY[b.class] < SEVERITY[a.class] ? b : a));
  return { ...worst, jobs };
}
