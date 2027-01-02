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
 * against the job log excerpt, so `Detect changes:runner` targets a
 * job/step pair while `exit code 137` targets log text.
 */

import { jobNameMatches } from './glob.js';
import type { QueuePolicy } from './policy.js';
import type { JobState } from './world.js';

/**
 * Steps that only aggregate other jobs (`needs:` gates). They fail whenever a
 * dependency failed, so their own step and log say nothing about the cause.
 * 103 of the 128 failed `Test` runs on queue heads in the week of 2026-11-24
 * carry one next to the job that really failed (the other 25 are the verdict
 * replay gate).
 */
export const DEPENDENCY_GATE = 'Build + WASM + Rust + Node';
export const AGGREGATE_STEPS: readonly string[] = ['Gate on dependencies'];

export function isAggregate(job: JobState): boolean {
  // A gate that itself timed out is a real failure, even alongside other jobs.
  if (job.conclusion === 'timed_out') return false;
  const step = (job.failedStep ?? '').toLowerCase();
  return AGGREGATE_STEPS.some((s) => s.toLowerCase() === step);
}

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

/** Only the required gate's own attempt can explain its dependency failure. */
function gateBlockers(job: JobState, policy: QueuePolicy, siblings: readonly JobState[]): JobState[] {
  if (job.conclusion !== 'failure' || job.name !== DEPENDENCY_GATE || !isAggregate(job)) return [];
  // The gate can also reject a missing native-adapter reuse verdict.
  const reuseRejected = /^\s*(?:##\[error\]|::error[^\n]*::).*the native adapter was skipped/im;
  if (reuseRejected.test(job.logMarker ?? '') || reuseRejected.test(job.logExcerpt ?? '')) return [];
  const blockers = siblings.filter((sibling) =>
    jobNameMatches(sibling.name, policy.queueRef.failFastJobs) &&
    sibling.conclusion !== 'success' && sibling.conclusion !== 'skipped',
  );
  return blockers.some((b) => b.failedBeforeCancellation) ? [] : blockers;
}

/** Include timed-out dependencies in both classification and eject/split evidence.
 * A separate failing dependency still needs its own judgement. */
export function gatedTimeouts(job: JobState, policy: QueuePolicy, siblings: readonly JobState[]): JobState[] {
  const blockers = gateBlockers(job, policy, siblings);
  if (blockers.some((b) => b.conclusion !== 'timed_out' && b.conclusion !== 'cancelled')) return [];
  return blockers.filter((b) => b.conclusion === 'timed_out' && !policy.queueRef.requiredChecks.includes(b.name));
}

/** Classifies one failed job. A job that did not fail is a caller error. */
export function classifyJob(job: JobState, policy: QueuePolicy, siblings: readonly JobState[] = []): Classification {
  if (job.status !== 'completed' || !(job.conclusion === 'failure' || job.conclusion === 'timed_out' || job.conclusion === 'cancelled' || job.conclusion === 'skipped')) {
    throw new Error(`classifyJob: ${job.name} did not fail (${job.status}/${String(job.conclusion)})`);
  }
  // A required job that was skipped never ran: no step, no log, nothing to
  // blame on the PR or the runner by signature. Someone has to look.
  if (job.conclusion === 'skipped') return { class: 'unknown', rule: 'required job skipped: its lane did not run' };
  // #15101: the explicit conclusion outranks setup/log heuristics (including
  // exit 137) and needs no excerpt. Use the existing once-per-run retry.
  if (job.conclusion === 'timed_out') return { class: 'flake-suspect', rule: 'job timed out' };
  const step = job.failedStep ?? '';
  if (isAggregate(job)) {
    const blockers = gateBlockers(job, policy, siblings);
    if (job.logExcerpt && blockers.length > 0 && blockers.every((b) => b.conclusion === 'cancelled')) {
      return { class: 'infra', rule: 'dependency gate failed only on cancelled jobs' };
    }
    return { class: 'unknown', rule: `aggregate step "${step}": the cause is in a dependency job` };
  }
  // No excerpt: the log could not be read, so only job/step signatures can decide.
  const noLog = job.logExcerpt === undefined;
  const haystacks = noLog ? [`${job.name}:${step}`] : [`${job.name}:${step}`, job.logExcerpt ?? ''];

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

  // A missing log is not evidence against the PR, nor a reason to rerun it as a
  // flake: the exit-137 OOM kill of live sandbox run 46701751253 was ejected
  // as `pr` after its excerpt silently failed to download. Someone decides.
  if (noLog && job.conclusion !== 'cancelled') return { class: 'unknown', rule: `no log excerpt (${whyNoLog(job)}); no job/step signature matched` };

  // A named step failed and nothing points at the runner: the PR's code did it,
  // unless the policy asks for one rerun of failures no signature explains.
  if (step && job.conclusion === 'failure') {
    if (policy.failure.rerunUnclassifiedOnce) {
      return { class: 'flake-suspect', rule: `step "${step}" failed with no signature (rerun_unclassified_once)` };
    }
    return { class: 'pr', rule: `step "${step}" failed` };
  }

  return { class: 'unknown', rule: step ? `${String(job.conclusion)} in step "${step}"` : `${String(job.conclusion)} with no failed step` };
}

function whyNoLog(job: JobState): string {
  const e = job.logError;
  if (!e) return 'not read';
  return e.status === null ? e.stage : `${e.stage} ${e.status}`;
}

const SEVERITY: Record<FailureClass, number> = { pr: 0, unknown: 1, 'flake-suspect': 2, infra: 3 };

/**
 * Classifies a failed batch from its failed jobs, ignoring aggregate gates when
 * a real job failed too. Any `pr` failure makes the batch `pr`; otherwise
 * `unknown` beats `flake-suspect` beats `infra`, so a batch is only `infra`
 * when every failure is infra.
 */
export function classifyBatch(
  failed: readonly JobState[],
  policy: QueuePolicy,
  siblingsFor?: (job: JobState) => readonly JobState[],
): Classification & { jobs: Classification[] } {
  if (failed.length === 0) throw new Error('classifyBatch: no failed jobs');
  // An aggregate gate carries no cause of its own; judge the jobs behind it. If it is
  // all that failed, use its sibling jobs to identify a cancellation-only failure.
  const real = failed.filter((j) => !isAggregate(j));
  const jobs = (real.length > 0 ? real : failed).map((j) => classifyJob(j, policy, siblingsFor?.(j)));
  const worst = jobs.reduce((a, b) => (SEVERITY[b.class] < SEVERITY[a.class] ? b : a));
  return { ...worst, jobs };
}
