/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Simulated CI for the replay (build plan C-10). A queue-ref run for PR `p`
 * at head `h` returns what Mergify's queue runs recorded for the same
 * `(p, h)`, minus the attempts whose result came from the stack rather than
 * from the PR:
 *
 * - `late-changeset-fp`: failed in `Detect changes` at the late-changeset
 *   step (PR #12251). On a queue-bot ref every entry is one squash commit on
 *   the entry ahead, so `HEAD~1` is that entry and the gate sees only the
 *   PR's own changesets; the failure cannot happen there.
 * - `ahead-collateral`: failed while a PR stacked ahead of it failed in an
 *   overlapping run (the two runs' start..settle intervals intersect). The bot rebuilds stacked batches itself, so the stack is
 *   simulated, not replayed.
 * - `incomplete`: the required checks never settled (Mergify cancelled or
 *   closed the draft first).
 *
 * The bot's k-th test of `(p, h)` gets the k-th remaining recorded outcome,
 * then the last one again. A head with no remaining outcome passes after the
 * median green duration, and is counted as assumed (`basis`).
 */

import {
  REQUIRED_JOBS,
  isLateChangesetFalsePositive,
  requiredSettledAt,
  requiredVerdict,
} from './history-normalize.mjs';
import { headAt } from './replay-world.mjs';

/** Steps that only mirror upstream jobs (`needs:` aggregates); the root cause is elsewhere. */
export const AGGREGATE_STEPS = new Set(['Gate on dependencies']);

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/** Every recorded attempt with its PR, head at draft creation, class and timing. */
export function recordedAttempts(timeline) {
  const prs = new Map(timeline.prs.map((p) => [p.number, p]));
  const out = [];
  for (const d of timeline.queueDrafts) {
    const pr = prs.get(d.prUnderTest);
    const head = pr ? headAt(pr, d.createdAt) : null;
    for (const a of d.runs) {
      const verdict = requiredVerdict(a);
      const settledAt = verdict === 'incomplete' ? a.completedAt : requiredSettledAt(a);
      out.push({
        draft: d.number,
        pr: d.prUnderTest,
        headSha: head?.sha ?? null,
        stackedOn: d.stackedOn,
        queue: d.queue,
        runId: a.runId,
        attempt: a.attempt,
        startedAt: a.startedAt,
        settledAt,
        verdict,
        lateChangesetFp: verdict === 'failure' && isLateChangesetFalsePositive(a),
        failed: a.failed,
        cls: null,
      });
    }
  }
  out.sort((a, b) => a.startedAt - b.startedAt || a.runId - b.runId || a.attempt - b.attempt);
  for (const a of out) a.cls = classifyAttempt(a, out);
  return out;
}

/** `success`, `own-failure`, or a collateral class (see the file comment). */
export function classifyAttempt(a, all) {
  if (a.verdict === 'success') return 'success';
  if (a.verdict === 'incomplete') return 'incomplete';
  if (a.lateChangesetFp) return 'late-changeset-fp';
  if (a.stackedOn.length) {
    const end = a.settledAt ?? a.startedAt;
    const aheadFailed = all.some(
      (b) =>
        b !== a &&
        a.stackedOn.includes(b.pr) &&
        b.verdict === 'failure' &&
        b.startedAt <= end &&
        (b.settledAt ?? b.startedAt) >= a.startedAt,
    );
    if (aheadFailed) return 'ahead-collateral';
  }
  return 'own-failure';
}

/** Failed jobs that carry the root cause (aggregate gates removed). */
export function rootCauseJobs(failed) {
  const roots = failed.filter((f) => !AGGREGATE_STEPS.has(f.failedStep ?? ''));
  return roots.length ? roots : failed;
}

export class SimulatedCi {
  constructor(timeline) {
    this.attempts = recordedAttempts(timeline);
    this.byHead = new Map();
    for (const a of this.attempts) {
      if (a.headSha === null || a.cls === 'late-changeset-fp' || a.cls === 'ahead-collateral' || a.cls === 'incomplete') continue;
      const key = `${a.pr}@${a.headSha}`;
      if (!this.byHead.has(key)) this.byHead.set(key, []);
      this.byHead.get(key).push(a);
    }
    const greens = this.attempts.filter((a) => a.verdict === 'success').map((a) => a.settledAt - a.startedAt);
    this.medianGreenMs = median(greens) ?? 45 * 60_000;
    this.tests = new Map();
    this.collateralHeads = new Set(
      this.attempts.filter((a) => a.cls !== 'success' && a.cls !== 'own-failure' && a.headSha).map((a) => `${a.pr}@${a.headSha}`),
    );
  }

  /**
   * Outcome of the next queue-ref test of `(pr, headSha)`:
   * `{ verdict: 'success' | 'failure', durationMs, failed, basis, runId }`.
   * `basis`: `recorded` (replayed attempt), `repeat` (past the recorded ones,
   * the last again), `collateral-only` (only stack-caused failures were
   * recorded at this head), `no-record` (never tested at this head).
   */
  next(pr, headSha) {
    const key = `${pr}@${headSha}`;
    const k = this.tests.get(key) ?? 0;
    this.tests.set(key, k + 1);
    const recorded = this.byHead.get(key) ?? [];
    if (recorded.length) {
      const a = recorded[Math.min(k, recorded.length - 1)];
      return {
        verdict: a.verdict,
        durationMs: Math.max(60_000, (a.settledAt ?? a.startedAt) - a.startedAt),
        failed: a.verdict === 'failure' ? a.failed : [],
        basis: k < recorded.length ? 'recorded' : 'repeat',
        runId: a.runId,
      };
    }
    return {
      verdict: 'success',
      durationMs: this.medianGreenMs,
      failed: [],
      basis: this.collateralHeads.has(key) ? 'collateral-only' : 'no-record',
      runId: null,
    };
  }
}

/** Required jobs as the core's `JobState[]` for a run at `t`. */
export function jobsAt(outcome, startedAt, t) {
  const done = t >= startedAt + outcome.durationMs;
  const failedNames = new Set(outcome.failed.map((f) => f.name));
  const roots = rootCauseJobs(outcome.failed);
  return REQUIRED_JOBS.map((name) => {
    if (!done) return { name, status: 'in_progress', conclusion: null };
    if (outcome.verdict === 'success') return { name, status: 'completed', conclusion: 'success' };
    if (!failedNames.has(name)) return { name, status: 'completed', conclusion: 'success' };
    const f = outcome.failed.find((x) => x.name === name);
    const root = roots[0];
    return {
      name,
      status: 'completed',
      conclusion: f.conclusion,
      // Keep the exact step name for the core's setup-step matching. The
      // historical record does not include log excerpts.
      failedStep: (root ?? f).failedStep ?? undefined,
    };
  });
}
