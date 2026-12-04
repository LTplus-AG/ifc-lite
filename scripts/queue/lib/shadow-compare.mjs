/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure matching logic for the shadow comparison (scripts/queue/shadow-compare.mjs):
 * Mergify's queue episodes against the queue bot's report-only decisions.
 *
 * Inputs, all plain objects (the CLI fetches them):
 * - Mergify episodes, one per queue entry, parsed from the "Mergify Payload"
 *   block Mergify keeps at the top of its status comment
 *   (`queued_at`, `left_at`, `state`, `dequeue_reason`).
 * - Queue-bot decisions, `{ pr, at, title, source }`, from either the `Queue`
 *   check runs the bot posts on PR heads (posted when the display changes;
 *   `at` = check-run start, a few seconds after the world was read) or the
 *   D1 `decisions` rows of kind `queueCheck` (`at` = tick start).
 *
 * The bot posts a check only when its display for a PR changes, so the state
 * at time t is the latest decision at or before t, wherever it was posted,
 * not only the decisions inside the window.
 */

export const MINUTE = 60_000;

/** Display state of one `Queue` check title (apps/queue-bot/src/core/plan.ts). */
export function classifyTitle(title) {
  const t = String(title ?? '').trim();
  if (/^Not queued\b/i.test(t)) return { state: 'out', reason: t.replace(/^Not queued:\s*/i, '') };
  if (/^Queued\b/.test(t)) return { state: 'queued', reason: null };
  if (/^(Testing in|Building) /.test(t)) return { state: 'testing', reason: null };
  if (/^Held:|^Workflow change:/.test(t)) return { state: 'held', reason: t };
  if (/Push a fix to requeue$/.test(t)) return { state: 'ejected', reason: t };
  if (/^Waiting:/.test(t)) return { state: 'waiting', reason: t.replace(/^Waiting:\s*/, '') };
  // A batch note ("Waiting to merge", "Merging ...") is only shown to a PR in a batch.
  if (/^(Waiting to merge|Merging)\b/.test(t)) return { state: 'testing', reason: null };
  return { state: 'other', reason: t };
}

export const IN_QUEUE = new Set(['queued', 'testing']);

/** The check the bot posts once a PR left the queue (plan.ts `postChecks`). */
export const CLOSING_TITLE = 'Not queued: removed from the queue';

/** Mergify dequeue reasons that come from its own queue CI: invisible to a report-only bot. */
export const BLIND = new Set(['CHECKS_FAILED', 'CHECKS_TIMEOUT']);

/** `#12410: Waiting: CLA pending` (D1 decisions.detail of a queueCheck) → `{ pr, title }`. */
export function parseDecisionDetail(detail) {
  const m = /^#(\d+):\s?(.*)$/s.exec(String(detail ?? ''));
  return m ? { pr: Number(m[1]), title: m[2] } : null;
}

/** The JSON object between Mergify's `-*- Mergify Payload -*-` markers, or null. */
export function parseMergifyPayload(body) {
  const m = /-\*- Mergify Payload -\*-\s*([\s\S]*?)\s*-\*- Mergify Payload End -\*-/.exec(String(body ?? ''));
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

const ms = (s) => (s ? Date.parse(s) : null);

/**
 * One episode per Mergify status comment that carries a payload with a
 * `queued_at` (a comment that never entered the queue has none).
 * `state`: merged | dequeued | queued | (anything else Mergify writes).
 */
export function mergifyEpisodes(pr, comments) {
  const out = [];
  for (const c of comments) {
    const p = parseMergifyPayload(c.body);
    if (!p || !p.queued_at) continue;
    out.push({
      pr,
      commentId: c.id ?? null,
      state: p.state,
      queuedAt: ms(p.queued_at),
      leftAt: ms(p.left_at),
      reason: p.dequeue_reason?.code ?? null,
      reasonText: p.dequeue_reason ? [p.dequeue_reason.label, ...(p.dequeue_reason.checks ?? [])].filter(Boolean).join(': ') : null,
    });
  }
  return out.sort((a, b) => a.queuedAt - b.queuedAt);
}

/**
 * Drops check runs that a second Worker posted (same App, same check name).
 * `foreign` are that Worker's D1 queueCheck rows `{ pr, at, title }` (`at` =
 * its tick start). A check run with the same PR and title that started
 * 0..`maxLagMs` after the row is a candidate for that row.
 *
 * Both Workers can post the same title for one PR minutes apart, so a row can
 * have more than one candidate, and the earliest is not necessarily its own.
 * The foreign Worker posts a fixed time after its tick start (about 30 s:
 * world read, then apply), so each row claims the candidate whose lag is
 * closest to that Worker's typical lag: the median lag of the rows that have
 * exactly one candidate, else `expectedLagMs`. Pairs are assigned one to one,
 * closest first, with ties broken by check time then row time, so the result
 * does not depend on input order.
 */
export function excludeForeign(checks, foreign, { maxLagMs = 3 * MINUTE, expectedLagMs = 30_000 } = {}) {
  const pool = [...checks].sort((a, b) => a.at - b.at || String(a.title).localeCompare(String(b.title)));
  const rows = [...foreign].sort((a, b) => a.at - b.at || a.pr - b.pr);
  const pairs = [];
  const perRow = new Map();
  rows.forEach((f, r) => {
    pool.forEach((c, j) => {
      const lag = c.at - f.at;
      if (c.pr === f.pr && c.title === f.title && lag >= 0 && lag <= maxLagMs) {
        pairs.push({ r, j, lag });
        perRow.set(r, (perRow.get(r) ?? 0) + 1);
      }
    });
  });
  const unique = pairs.filter((p) => perRow.get(p.r) === 1).map((p) => p.lag).sort((a, b) => a - b);
  const typical = unique.length ? unique[Math.floor((unique.length - 1) / 2)] : expectedLagMs;
  pairs.sort((a, b) => Math.abs(a.lag - typical) - Math.abs(b.lag - typical) || a.j - b.j || a.r - b.r);
  const takenChecks = new Set();
  const usedRows = new Set();
  for (const p of pairs) {
    if (takenChecks.has(p.j) || usedRows.has(p.r)) continue;
    takenChecks.add(p.j);
    usedRows.add(p.r);
  }
  return { kept: pool.filter((_, j) => !takenChecks.has(j)), dropped: takenChecks.size, typicalLagMs: typical };
}

/** Search queries that find every PR Mergify or the bot may have handled in [from, to]. */
export function candidateQueries({ repo, labels, from, to }) {
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const qs = [];
  for (const l of labels) {
    qs.push(`repo:${repo} is:pr label:${l} updated:>=${day(from)}`);
    qs.push(`repo:${repo} is:pr is:open label:${l}`);
  }
  qs.push(`repo:${repo} is:pr is:merged merged:${day(from)}..${day(to)}`);
  // A PR that lost its queue label in the window (Mergify then removes it)
  // matches neither label query; Mergify commented on every PR it queued.
  qs.push(`repo:${repo} is:pr commenter:app/mergify updated:>=${day(from)}`);
  return qs;
}

/**
 * The bot's decisions for one PR, sorted, with the closing check it posts
 * after the PR left the queue ("Not queued: removed from the queue") removed
 * when it falls within `graceMs` before, or any time after, the PR merged.
 * Those come from a tick that started just before the merge but read the PR
 * after it, so they say nothing about readiness before the merge.
 */
export function botTimeline(decisions, { mergedAt = null, graceMs = 2 * MINUTE } = {}) {
  return [...decisions]
    .sort((a, b) => a.at - b.at)
    .map((d) => ({ ...d, ...classifyTitle(d.title) }))
    // GitHub recomputes mergeability after every push to main; the bot shows
    // "Waiting: GitHub is computing mergeability" for a tick or two. That is
    // not a readiness decision, so the previous state stands.
    .filter((d) => !(d.state === 'waiting' && /computing mergeability/i.test(d.reason ?? '')))
    .filter((d) => !(mergedAt !== null && d.title === CLOSING_TITLE && d.at >= mergedAt - graceMs));
}

/** Latest decision at or before `t`, or null. */
export function stateAt(timeline, t) {
  let last = null;
  for (const d of timeline) {
    if (d.at > t) break;
    last = d;
  }
  return last;
}

/** First time at or after `from` (and at or before `to`) when the bot showed the PR in the queue, or null. */
export function firstInQueue(timeline, from, to) {
  const at = stateAt(timeline, from);
  if (at && IN_QUEUE.has(at.state)) return from;
  for (const d of timeline) if (d.at > from && d.at <= to && IN_QUEUE.has(d.state)) return d.at;
  return null;
}

/** When the PR entered the queue in the bot's view, as of `t` (start of the current in-queue run), or null. */
export function inQueueSince(timeline, t) {
  let since = null;
  for (const d of timeline) {
    if (d.at > t) break;
    if (IN_QUEUE.has(d.state)) since ??= d.at;
    else since = null;
  }
  return since;
}

const describe = (d) => (d ? `${d.state}${d.reason ? ` (${d.reason})` : ''}` : 'no decision');

/**
 * Compares every Mergify event in [from, to] with the bot's view.
 *
 * Rows (`kind`):
 * - `merge`: Mergify merged at T. Match when the bot showed the PR queued or
 *   testing at T (it cannot have merged it itself: report-only).
 * - `enter`: Mergify queued at T. Match when the bot shows it in the queue
 *   at some point in [T - tol, T + tol] (or by the merge, if earlier).
 *   `lagMin` = when the bot's in-queue run started minus T.
 * - `dequeue`: Mergify removed it at T without merging. A CHECKS_FAILED or
 *   CHECKS_TIMEOUT removal comes from Mergify's own queue CI, which the
 *   report-only bot never runs: `shadow-blind`, not a mismatch. Other
 *   reasons match when the bot is out of the queue by T + tol. With no
 *   bot decision for the PR at all the verdict is `no-data` (unexplained,
 *   counted with the mismatches).
 * - `snapshot`: at `to`, each open labelled PR: Mergify has an open episode
 *   vs. the bot shows it in the queue. Disagreement is a mismatch.
 *   `open`/`labelled` are the PRs' state when they were read, so pass
 *   `snapshot: false` when `to` is in the past.
 *
 * `prs` maps PR number → `{ closedAt, mergedAt, labelled, open }`;
 * `bot` maps PR number → decisions `{ at, title }`.
 */
export function compare({ episodes, bot, prs, from, to, toleranceMs = 15 * MINUTE, snapshot = true }) {
  const rows = [];
  const timelineFor = (pr) => botTimeline(bot.get(pr) ?? [], { mergedAt: prs.get(pr)?.mergedAt ?? null });
  for (const e of episodes) {
    const tl = timelineFor(e.pr);
    if (e.queuedAt >= from && e.queuedAt <= to) {
      const until = Math.min(e.queuedAt + toleranceMs, e.leftAt ?? Infinity, to);
      const hit = firstInQueue(tl, e.queuedAt - toleranceMs, until);
      const since = hit === null ? null : inQueueSince(tl, hit);
      const at = stateAt(tl, until);
      rows.push({
        kind: 'enter',
        pr: e.pr,
        at: e.queuedAt,
        mergify: 'entered queue',
        bot: hit === null ? describe(at) : 'in queue',
        lagMin: since === null ? null : Math.round((since - e.queuedAt) / MINUTE),
        verdict: hit === null ? 'mismatch' : 'match',
      });
    }
    if (e.leftAt === null || e.leftAt < from || e.leftAt > to) continue;
    if (e.state === 'merged') {
      const at = stateAt(tl, e.leftAt);
      rows.push({
        kind: 'merge',
        pr: e.pr,
        at: e.leftAt,
        mergify: 'merged',
        bot: describe(at),
        botSince: at ? at.at : null,
        verdict: at && IN_QUEUE.has(at.state) ? 'match' : 'mismatch',
      });
    } else {
      const blind = BLIND.has(e.reason);
      // The removal window ends at T + tol, or earlier when Mergify queued the PR again.
      const next = episodes.find((x) => x.pr === e.pr && x.queuedAt > e.leftAt);
      const end = Math.min(e.leftAt + toleranceMs, next ? next.queuedAt : Infinity, to);
      const atLeft = stateAt(tl, e.leftAt);
      const exit = tl.find((d) => d.at > e.leftAt && d.at <= end && !IN_QUEUE.has(d.state));
      const after = exit ?? stateAt(tl, end);
      // Out at T, or out at any point in the window, matches. No bot decision at all is no evidence.
      const out = (!!atLeft && !IN_QUEUE.has(atLeft.state)) || !!exit;
      rows.push({
        kind: 'dequeue',
        pr: e.pr,
        at: e.leftAt,
        mergify: `removed${e.reasonText ? ` (${e.reasonText})` : e.reason ? ` (${e.reason})` : ''}`,
        bot: describe(after),
        verdict: !after ? 'no-data' : out ? 'match' : blind ? 'shadow-blind' : 'mismatch',
      });
    }
  }
  for (const [pr, info] of snapshot ? prs : []) {
    if (!info.open || !info.labelled) continue;
    const mine = episodes.filter((e) => e.pr === pr && e.queuedAt <= to);
    const inMergify = mine.some((e) => e.leftAt === null || e.leftAt > to);
    const last = mine.at(-1);
    const at = stateAt(timelineFor(pr), to);
    const inBot = !!at && IN_QUEUE.has(at.state);
    // Still out after a removal by Mergify's queue CI, which the report-only bot never ran.
    const blind = !inMergify && inBot && !!last && BLIND.has(last.reason);
    rows.push({
      kind: 'snapshot',
      pr,
      at: to,
      mergify: inMergify ? 'in queue' : last ? `not queued (last left: ${last.reason ?? last.state})` : 'not queued',
      bot: describe(at),
      // Neither side ever handled it: no evidence either way, not a match.
      verdict: !at && mine.length === 0 ? 'no-data' : inMergify === inBot ? 'match' : blind ? 'shadow-blind' : 'mismatch',
    });
  }
  return rows.sort((a, b) => a.at - b.at || a.pr - b.pr);
}

/** Counts per kind and verdict, optionally split into cohorts at the given instants. */
export function summarize(rows, splits = []) {
  const edges = [...splits].sort((a, b) => a - b);
  const cohortOf = (t) => edges.filter((s) => t >= s).length;
  const out = [];
  for (let c = 0; c <= edges.length; c += 1) {
    const mine = rows.filter((r) => r.kind !== 'snapshot' && cohortOf(r.at) === c);
    const count = {};
    for (const r of mine) {
      count[r.kind] ??= { match: 0, mismatch: 0, 'shadow-blind': 0, 'no-data': 0 };
      count[r.kind][r.verdict] += 1;
    }
    out.push({ cohort: c, from: c === 0 ? null : edges[c - 1], to: edges[c] ?? null, count, mismatches: mine.filter((r) => r.verdict === 'mismatch' || r.verdict === 'no-data').length });
  }
  const snap = rows.filter((r) => r.kind === 'snapshot');
  return {
    cohorts: out,
    snapshot: { total: snap.length, mismatches: snap.filter((r) => r.verdict === 'mismatch' || r.verdict === 'no-data').length, noData: snap.filter((r) => r.verdict === 'no-data').length, blind: snap.filter((r) => r.verdict === 'shadow-blind').length },
  };
}
