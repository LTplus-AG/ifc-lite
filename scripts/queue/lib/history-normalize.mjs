/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure helpers that turn raw GitHub responses into the compact replay
 * timeline (build plan C-10). No I/O here, so the shapes are unit-tested
 * with small fixtures (scripts/queue/history-normalize.test.mjs).
 */

/** Labels the replay cares about; every other label event is dropped. */
export const QUEUE_LABELS = ['mergify-trial', 'queue'];
export const KEEP_LABELS = new Set([...QUEUE_LABELS, 'queue:hold', 'queue:hotfix', 'risk:high', 'grok-bot:halt']);

/** PR-head checks that readiness reads (`.github/queue-bot.yml` readiness + `Review posted`). */
export const PR_CHECKS = ['CLA', 'PR review signal', 'PR viewer selection', 'Review posted'];

/**
 * Queue-ref required checks: Mergify's `merge_conditions` and
 * `queue_ref.required_checks` in `.github/queue-bot.yml` (a test pins the two).
 */
export const REQUIRED_JOBS = ['Build + WASM + Rust + Node', 'Viewer tests (shard 0)', 'Rust tests (feature builds)'];

export const QUEUE_DRAFT_PREFIX = 'mergify/merge-queue/';

/** The step `check-release-late-changesets.mjs` runs in; PR #12251's 51 false positives all failed here. */
export const LATE_CHANGESET_STEP = 'Refuse a release commit that still carries changesets';

export const ms = (iso) => (iso ? Date.parse(iso) : null);
export const iso = (t) => (t === null || t === undefined ? null : new Date(t).toISOString());

/**
 * Parses a Mergify queue draft's title and body: the PR under test, the PRs
 * stacked ahead and the queue name. Titles are rewritten after a merge
 * (`merge queue: merged #N: ...`), so the stack also comes from the body.
 */
export function parseQueueDraft(title, body) {
  const m = /#(\d+)/.exec(title ?? '');
  const prUnderTest = m ? Number(m[1]) : null;
  const stacked = new Set();
  const st = /stacked on (.*)$/.exec(title ?? '');
  if (st) for (const x of st[1].matchAll(/#(\d+)/g)) stacked.add(Number(x[1]));
  const ahead = /### Queued ahead of this batch([\s\S]*?)(?:\n#{2,3} |<details>|$)/.exec(body ?? '');
  if (ahead) for (const x of ahead[1].matchAll(/^\s*- \[#(\d+)\]/gm)) stacked.add(Number(x[1]));
  const q = /of the `([^`]+)` queue/.exec(body ?? '');
  stacked.delete(prUnderTest);
  return { prUnderTest, stackedOn: [...stacked].sort((a, b) => a - b), queue: q ? q[1] : null };
}

/**
 * Initial draft state from the current state and the toggle events: the first
 * toggle tells what the PR was before it.
 */
export function draftHistory(createdAt, isDraftNow, toggles) {
  const sorted = [...toggles].sort((a, b) => a.t - b.t);
  const initial = sorted.length === 0 ? isDraftNow : sorted[0].draft === false;
  return [{ t: createdAt, draft: initial }, ...sorted];
}

/**
 * Head commits with their push time. A commit counts as a head only if CI saw
 * it (it has a check suite or a status); its push time is the earliest of
 * those, which is when GitHub reacted to the push. Commits pushed together
 * have checks only on the last one, so intermediate commits drop out.
 */
export function headsFromCommits(commits) {
  const heads = [];
  for (const c of commits) {
    const times = [c.firstSuiteAt, c.firstStatusAt].filter((x) => x !== null && x !== undefined);
    if (times.length === 0) continue;
    heads.push({ sha: c.oid, t: Math.min(...times), checks: c.checks });
  }
  heads.sort((a, b) => a.t - b.t || (a.sha < b.sha ? -1 : 1));
  // A sha can appear twice (force-push back to an older head): keep the first push.
  const seen = new Set();
  return heads.filter((h) => (seen.has(h.sha) ? false : (seen.add(h.sha), true)));
}

/**
 * Reduces one check's runs (or statuses) on a commit to the latest one:
 * `{ startedAt, completedAt, conclusion }` with conclusion one of
 * success / failure / skipped / pending.
 */
export function latestCheck(runs) {
  if (!runs.length) return null;
  const sorted = [...runs].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const r = sorted[sorted.length - 1];
  return { startedAt: r.startedAt, completedAt: r.completedAt, conclusion: r.conclusion };
}

export function foldConclusion(status, conclusion) {
  if (status && status !== 'COMPLETED' && status !== 'completed') return 'pending';
  const c = String(conclusion ?? '').toLowerCase();
  if (c === 'success' || c === 'neutral') return 'success';
  if (c === 'skipped') return 'skipped';
  if (c === 'failure' || c === 'timed_out' || c === 'cancelled' || c === 'action_required' || c === 'startup_failure' || c === 'error') return 'failure';
  if (c === 'pending' || c === 'expected' || c === '') return 'pending';
  return 'failure';
}

/** Status context (`state`) to the same fold. */
export function foldStatus(state) {
  const s = String(state ?? '').toLowerCase();
  if (s === 'success') return 'success';
  if (s === 'failure' || s === 'error') return 'failure';
  return 'pending';
}

/**
 * One workflow run's jobs (all attempts) to the compact record the replay
 * needs: per attempt, the required jobs' result and every failed job with its
 * first failed step.
 */
export function compactRun(run, jobs) {
  const attempts = new Map();
  for (const j of jobs) {
    const a = j.run_attempt ?? 1;
    if (!attempts.has(a)) attempts.set(a, []);
    attempts.get(a).push(j);
  }
  const out = [];
  for (const [attempt, js] of [...attempts.entries()].sort((a, b) => a[0] - b[0])) {
    const started = Math.min(...js.map((j) => ms(j.started_at) ?? Infinity));
    const required = {};
    for (const name of REQUIRED_JOBS) {
      const j = js.find((x) => x.name === name);
      required[name] = j
        ? { conclusion: j.status === 'completed' ? j.conclusion : null, completedAt: ms(j.completed_at) }
        : null;
    }
    const failed = js
      .filter((j) => j.status === 'completed' && ['failure', 'timed_out', 'cancelled'].includes(j.conclusion))
      .map((j) => ({
        name: j.name,
        conclusion: j.conclusion,
        failedStep: (j.steps ?? []).find((s) => s.conclusion === 'failure' || s.conclusion === 'timed_out')?.name ?? null,
        completedAt: ms(j.completed_at),
      }))
      .sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0) || (a.name < b.name ? -1 : 1));
    const completed = js.every((j) => j.status === 'completed');
    const ends = js.map((j) => ms(j.completed_at)).filter((x) => x !== null);
    out.push({
      runId: run.id,
      attempt,
      headSha: run.head_sha,
      startedAt: Number.isFinite(started) ? started : ms(run.run_started_at),
      completedAt: completed && ends.length ? Math.max(...ends) : null,
      conclusion: attempt === (run.run_attempt ?? 1) ? run.conclusion : null,
      required,
      failed,
    });
  }
  return out;
}

/** Run-level record for a cancelled run: no required verdict (`incomplete`). */
export function cancelledAttempt(run) {
  return {
    runId: run.id,
    attempt: run.run_attempt ?? 1,
    headSha: run.head_sha,
    startedAt: ms(run.run_started_at),
    completedAt: ms(run.updated_at),
    conclusion: 'cancelled',
    required: Object.fromEntries(REQUIRED_JOBS.map((n) => [n, null])),
    failed: [],
  };
}

/** True when this attempt failed only because of the late-changeset gate (PR #12251). */
export function isLateChangesetFalsePositive(attempt) {
  return attempt.failed.some((f) => f.name === 'Detect changes' && f.failedStep === LATE_CHANGESET_STEP);
}

/**
 * Required-job verdict of one attempt: `success` (all three green),
 * `failure` (one went red: failure, timed_out or cancelled), or `incomplete`
 * (never finished, or a required job is missing/skipped).
 */
export function requiredVerdict(attempt) {
  const rs = REQUIRED_JOBS.map((n) => attempt.required[n]);
  if (rs.some((r) => r && ['failure', 'timed_out', 'cancelled'].includes(r.conclusion))) return 'failure';
  if (rs.every((r) => r && r.conclusion === 'success')) return 'success';
  return 'incomplete';
}

/** Time the required checks settled: the first red required job, or the last green one. */
export function requiredSettledAt(attempt) {
  const v = requiredVerdict(attempt);
  const rs = REQUIRED_JOBS.map((n) => attempt.required[n]).filter(Boolean);
  if (v === 'failure') {
    return Math.min(...rs.filter((r) => ['failure', 'timed_out', 'cancelled'].includes(r.conclusion)).map((r) => r.completedAt ?? Infinity));
  }
  if (v === 'success') return Math.max(...rs.map((r) => r.completedAt ?? 0));
  return attempt.completedAt;
}
