/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Report math for the queue replay (build plan C-10): percentiles, Mergify's
 * headline numbers from the timeline, and the same numbers for a replay
 * result. Pure; unit-tested in scripts/queue/queue-metrics.test.mjs.
 */

import { headAt, queueLabelTime } from './replay-world.mjs';
import { recordedAttempts, rootCauseJobs } from './sim-ci.mjs';

/** Nearest-rank percentile (p in 0..100) of a numeric list; null when empty. */
export function percentile(xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * s.length));
  return s[rank - 1];
}

export const MIN = 60_000;
export const fmtMin = (msv) => (msv === null || msv === undefined ? 'n/a' : `${Math.round(msv / MIN)} min`);
export const fmtH = (msv) => (msv === null || msv === undefined ? 'n/a' : `${(msv / 3_600_000).toFixed(1)} h`);
export const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');

const GRACE = 5 * MIN;

/** True when the draft's PR merged while the draft was open (or within a grace period of its close). */
export function draftMerged(draft, prsByNumber) {
  const pr = prsByNumber.get(draft.prUnderTest);
  if (!pr || pr.mergedAt === null || pr.mergedBy !== 'mergify') return false;
  const end = (draft.closedAt ?? Infinity) + GRACE;
  return pr.mergedAt >= draft.createdAt && pr.mergedAt <= end;
}

/**
 * Why an unmerged draft closed. Its own attempts decide first (a recorded
 * failure class); otherwise the PR changed under it (`superseded`), a PR
 * ahead left the queue (`ahead-left`), or a Version Packages draft took over
 * (`vp-interruption`). Still open drafts are `open`.
 */
export function draftOutcome(draft, ctx) {
  const { prsByNumber, attemptsByDraft, drafts } = ctx;
  if (draftMerged(draft, prsByNumber)) return 'merged';
  if (draft.closedAt === null) return 'open';
  const atts = attemptsByDraft.get(draft.number) ?? [];
  const failed = atts.filter((a) => a.verdict === 'failure');
  if (failed.length) return failed[failed.length - 1].cls;
  const pr = prsByNumber.get(draft.prUnderTest);
  const end = draft.closedAt + 2 * MIN;
  if (pr) {
    const changed =
      headAt(pr, draft.createdAt)?.sha !== headAt(pr, end)?.sha ||
      queueLabelTime(pr, end) === null ||
      ((pr.closedAt ?? Infinity) <= end && pr.mergedAt === null);
    if (changed) return 'superseded';
  }
  const aheadLeft = drafts.some(
    (o) =>
      draft.stackedOn.includes(o.prUnderTest) &&
      o.closedAt !== null &&
      o.closedAt >= draft.createdAt &&
      o.closedAt <= end &&
      !draftMerged(o, prsByNumber),
  );
  if (aheadLeft) return 'ahead-left';
  const vp = drafts.some((o) => o.queue === 'release' && o.createdAt >= draft.closedAt - 5 * MIN && o.createdAt <= end);
  if (vp) return 'vp-interruption';
  return 'requeued-other';
}

function countBy(xs, f) {
  const m = {};
  for (const x of xs) m[f(x)] = (m[f(x)] ?? 0) + 1;
  return m;
}

/**
 * Mergify's numbers for the window, from the recorded timeline. With
 * `classify` (failed jobs → `pr` / `infra` / `flake-suspect` / `unknown`, the
 * core's `classifyBatch`), own failures are split by class.
 */
export function mergifyMetrics(timeline, { classify } = {}) {
  const { from, to } = timeline.window;
  const prsByNumber = new Map(timeline.prs.map((p) => [p.number, p]));
  const attempts = recordedAttempts(timeline).filter((a) => a.startedAt >= from && a.startedAt <= to);
  if (classify) {
    for (const a of attempts) if (a.cls === 'own-failure') a.cls = `own-failure (${classify(rootCauseJobs(a.failed))})`;
  }
  const attemptsByDraft = new Map();
  for (const a of attempts) {
    if (!attemptsByDraft.has(a.draft)) attemptsByDraft.set(a.draft, []);
    attemptsByDraft.get(a.draft).push(a);
  }
  const drafts = timeline.queueDrafts;
  const ctx = { prsByNumber, attemptsByDraft, drafts };
  const outcomes = drafts.filter((d) => d.createdAt >= from && d.createdAt <= to).map((d) => ({ d, outcome: draftOutcome(d, ctx) }));
  const merges = timeline.mergifyMerges.filter((m) => m.t >= from && m.t <= to);
  const labelToMerge = merges
    .map((m) => {
      const at = queueLabelTime(prsByNumber.get(m.pr), m.t);
      return at === null ? null : m.t - at;
    })
    .filter((x) => x !== null);
  const mergingRuns = outcomes.filter((o) => o.outcome === 'merged' && (attemptsByDraft.get(o.d.number) ?? []).length).length;
  const verdictRuns = attempts.filter((a) => a.verdict !== 'incomplete').length;
  const runMs = attempts.reduce((acc, a) => acc + Math.max(0, (a.settledAt ?? a.completedAt ?? to) - a.startedAt), 0);
  return {
    merges: merges.length,
    labelToMerge,
    p50: percentile(labelToMerge, 50),
    p90: percentile(labelToMerge, 90),
    runs: attempts.length,
    verdictRuns,
    runHours: runMs / 3_600_000,
    runsNotMerged: attempts.length - mergingRuns,
    verdictRunsNotMerged: verdictRuns - mergingRuns,
    runsPerMerge: merges.length ? attempts.length / merges.length : null,
    attemptClasses: countBy(attempts, (a) => a.cls),
    failedAttempts: attempts.filter((a) => a.verdict === 'failure').length,
    lateChangesetFp: attempts.filter((a) => a.cls === 'late-changeset-fp'),
    drafts: outcomes.length,
    draftOutcomes: countBy(outcomes, (o) => o.outcome),
    attempts,
  };
}

/** The bot's numbers for the same window, from a `replay()` result. */
export function botMetrics(result) {
  const labelToMerge = result.merges.filter((m) => m.labelAt !== null).map((m) => m.t - m.labelAt);
  const runsMerged = result.runs.filter((r) => r.mergedAt !== null).length;
  const attempts = result.runs.flatMap((run) => run.attempts.map(({ startedAt, outcome }) => ({
    startedAt,
    settledAt: startedAt + outcome.durationMs,
    end: Math.min(run.discardedAt ?? Infinity, result.window.to),
    basis: outcome.basis,
  }))).filter(({ startedAt, end }) => startedAt >= result.window.from && startedAt <= end);
  // At a tied tick the required jobs settled before the core discarded the ref.
  const verdictRuns = attempts.filter(({ settledAt, end }) => settledAt <= end).length;
  const runMs = attempts.reduce((sum, { startedAt, settledAt, end }) => sum + Math.min(settledAt, end) - startedAt, 0);
  return {
    verdictRuns,
    verdictRunsNotMerged: verdictRuns - runsMerged,
    runHours: runMs / 3_600_000,
    merges: result.merges.length,
    labelToMerge,
    p50: percentile(labelToMerge, 50),
    p90: percentile(labelToMerge, 90),
    runs: attempts.length,
    runsNotMerged: attempts.length - runsMerged,
    runsPerMerge: result.merges.length ? attempts.length / result.merges.length : null,
    ejectionsByClass: countBy(result.ejections, (e) => e.cls),
    ejectionsByReason: countBy(result.ejections, (e) => e.reason),
    rebuildsByWhy: countBy(result.rebuilds, (r) => r.why),
    runBasis: countBy(attempts, (attempt) => attempt.basis),
  };
}
