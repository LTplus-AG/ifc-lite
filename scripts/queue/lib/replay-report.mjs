/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Markdown report for the queue replay (build plan C-10): headline table,
 * per-PR merge-time comparison and every divergence class with its cause.
 */

import { iso } from './history-normalize.mjs';
import { headAt, headNeedsLeniency } from './replay-world.mjs';
import { botMetrics, fmtH, fmtMin, mergifyMetrics, pct, percentile } from './queue-metrics.mjs';

const SAME_MS = 15 * 60_000;

/**
 * Sorts each PR merged by either side into one divergence class. The first
 * matching cause wins, so a PR is counted once.
 */
export function divergences(timeline, result, mergify) {
  const prs = new Map(timeline.prs.map((p) => [p.number, p]));
  const mMerge = new Map(timeline.mergifyMerges.filter((m) => m.t >= timeline.window.from).map((m) => [m.pr, m.t]));
  const bMerge = new Map(result.merges.map((m) => [m.pr, m.t]));
  const fpPrs = new Set(mergify.attempts.filter((a) => a.cls === 'late-changeset-fp').map((a) => a.pr));
  const aheadPrs = new Set(mergify.attempts.filter((a) => a.cls === 'ahead-collateral').map((a) => a.pr));
  // Queue entry: Mergify's first draft for the PR vs the bot's first build, both before the merge.
  const firstDraft = new Map();
  for (const d of timeline.queueDrafts) {
    if (d.prUnderTest === null) continue;
    const t = firstDraft.get(d.prUnderTest);
    if (t === undefined || d.createdAt < t) firstDraft.set(d.prUnderTest, d.createdAt);
  }
  const firstBuild = new Map();
  for (const r of result.runs) if (!firstBuild.has(r.pr) || r.startedAt < firstBuild.get(r.pr)) firstBuild.set(r.pr, r.startedAt);
  const botEjected = new Map();
  for (const e of result.ejections) botEjected.set(e.pr, e);

  const rows = [];
  for (const n of new Set([...mMerge.keys(), ...bMerge.keys()])) {
    const p = prs.get(n);
    const m = mMerge.get(n) ?? null;
    const b = bMerge.get(n) ?? null;
    const delta = m !== null && b !== null ? b - m : null;
    const entryDelta = firstDraft.has(n) && firstBuild.has(n) ? firstBuild.get(n) - firstDraft.get(n) : null;
    const admitDelta = firstDraft.has(n) && result.admittedAt.has(n) ? result.admittedAt.get(n) - firstDraft.get(n) : null;
    let cls;
    const flake = botEjected.get(n)?.retriedGreen === true;
    const FLAKE = 'the bot ejected a head that Mergify later retried green at the same head (a flake; C-5 `rerun_flake_once` is not in plan yet)';
    if (m !== null && b === null && flake) {
      cls = `bot did not merge in window: ${FLAKE}`;
    } else if (m !== null && b === null) {
      const title = result.lastTitle.get(n);
      cls = title ? `bot did not merge in window: ${title.replace(/\d+[a-f0-9]{6}\b/g, '…')}` : 'bot did not merge in window';
    } else if (m === null) {
      cls = 'bot merged, Mergify did not merge in window';
    } else if (Math.abs(delta) <= SAME_MS) {
      cls = 'same (within 15 min)';
    } else if (p?.headRef?.startsWith('changeset-release/')) {
      cls = delta < 0 ? 'earlier: Version Packages' : 'later: Version Packages (Mergify interrupts running checks for it; the bot ranks it first but never interrupts)';
    } else if (p?.files?.some((f) => f.startsWith('tests/perf-ratchets/'))) {
      cls = delta < 0 ? 'earlier: ceilings singleton' : 'later: ceilings singleton (Mergify runs a separate ceilings queue beside the default one; the bot runs it alone)';
    } else if (delta < 0 && fpPrs.has(n)) {
      cls = 'earlier: Mergify ejected it on a late-changeset false positive';
    } else if (delta < 0 && aheadPrs.has(n)) {
      cls = 'earlier: Mergify lost its run when a PR ahead failed';
    } else if (delta > 0 && flake) {
      cls = `later: ${FLAKE}`;
    } else if (delta > 0 && botEjected.has(n)) {
      cls = `later: the bot ejected it (${botEjected.get(n).cls})`;
    } else if (delta > 0 && admitDelta !== null && admitDelta > SAME_MS) {
      cls = 'later: readiness (the bot admitted it only after Mergify had started testing it)';
    } else if (delta > 0 && entryDelta !== null && entryDelta > SAME_MS) {
      cls = 'later: waited in line (first tested more than 15 min after Mergify)';
    } else if (delta < 0 && entryDelta !== null && entryDelta < -SAME_MS) {
      cls = 'earlier: started testing sooner (shorter line ahead of it)';
    } else if (delta < 0) {
      cls = 'earlier: same start, verdict sooner (Mergify restarted or re-ran its draft)';
    } else {
      cls = 'later: same start, verdict later';
    }
    rows.push({ pr: n, mergify: m, bot: b, delta, entryDelta, admitDelta, cls });
  }
  rows.sort((a, b) => (a.mergify ?? a.bot) - (b.mergify ?? b.bot));
  return rows;
}

function table(headers, rows) {
  return [`| ${headers.join(' | ')} |`, `|${headers.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

function classCounts(rows) {
  const m = new Map();
  for (const r of rows) m.set(r.cls, (m.get(r.cls) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

const fmtDelta = (d) => (d === null ? '' : `${d > 0 ? '+' : ''}${Math.round(d / 60_000)} min`);
const fmtT = (t) => (t === null ? '—' : iso(t).slice(5, 16).replace('T', ' '));

export function renderReport(timeline, result, { classify } = {}) {
  const prs = new Map(timeline.prs.map((p) => [p.number, p]));
  const mergify = mergifyMetrics(timeline, { classify });
  const bot = botMetrics(result);
  const rows = divergences(timeline, result, mergify);
  const both = rows.filter((r) => r.delta !== null);
  const fpRuns = mergify.lateChangesetFp;
  const fpPrs = new Set(fpRuns.map((a) => a.pr));
  const fpRunIds = new Set(fpRuns.map((a) => a.runId));
  const botFpEjections = result.ejections.filter((e) => e.sourceRunId !== null && fpRunIds.has(e.sourceRunId)).length;
  const out = [];
  out.push(`# Queue replay: ${iso(timeline.window.from).slice(0, 10)} .. ${iso(timeline.window.to).slice(0, 16)}Z`);
  out.push('');
  out.push(`Recorded ${timeline.prs.length} queue-labelled PRs, ${timeline.queueDrafts.length} Mergify queue drafts, ${mergify.runs} queue \`Test\` run attempts. Replay: batch size 1, parallel ${result.parallel}, tick ${result.tickMs / 1000} s.`);
  const mergedHeads = timeline.mergifyMerges.map((m) => prs.get(m.pr)).filter(Boolean).map((p) => headAt(p, p.mergedAt));
  const lenientHeads = mergedHeads.filter((h) => h && headNeedsLeniency(h)).length;
  out.push('');
  out.push(
    result.lenientChecks
      ? `PR checks: lenient (as Mergify judged them). ${lenientHeads} of ${mergedHeads.length} heads Mergify merged have \`CLA\` or \`PR review signal\` only \`skipped\` or not recorded; the replay counts those as green. \`--strict-checks\` applies the core's readiness to the record as it is.`
      : `PR checks: strict (the core's readiness on the record as it is). ${lenientHeads} of ${mergedHeads.length} heads Mergify merged have \`CLA\` or \`PR review signal\` only \`skipped\` or not recorded.`,
  );
  out.push('');
  out.push('## Headline');
  out.push('');
  out.push(
    table(
      ['Metric', 'Mergify (recorded)', 'Queue bot (replayed)'],
      [
        ['Merges in window', mergify.merges, bot.merges],
        ['Label → merge p50', fmtH(mergify.p50), fmtH(bot.p50)],
        ['Label → merge p90', fmtH(mergify.p90), fmtH(bot.p90)],
        ['Queue runs started', mergify.runs, bot.runs],
        ['Queue runs that did not merge', `${mergify.runsNotMerged} (${pct(mergify.runsNotMerged, mergify.runs)})`, `${bot.runsNotMerged} (${pct(bot.runsNotMerged, bot.runs)})`],
        ['Runs per merge', mergify.runsPerMerge?.toFixed(2) ?? 'n/a', bot.runsPerMerge?.toFixed(2) ?? 'n/a'],
        ['Queue runs that reached a verdict (required checks settled)', mergify.verdictRuns, bot.verdictRuns],
        ['… of which did not merge', `${mergify.verdictRunsNotMerged} (${pct(mergify.verdictRunsNotMerged, mergify.verdictRuns)})`, `${bot.verdictRunsNotMerged} (${pct(bot.verdictRunsNotMerged, bot.verdictRuns)})`],
        ['Verdict runs per merge', mergify.merges ? (mergify.verdictRuns / mergify.merges).toFixed(2) : 'n/a', bot.merges ? (bot.verdictRuns / bot.merges).toFixed(2) : 'n/a'],
        ['Queue run wall time (sum, until verdict or cancel)', `${Math.round(mergify.runHours)} h`, `${Math.round(bot.runHours)} h`],
      ],
    ),
  );
  out.push('');
  out.push('## Failed queue runs and ejections');
  out.push('');
  out.push(`Mergify attempt classes: ${Object.entries(mergify.attemptClasses).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  out.push(`Mergify draft outcomes: ${Object.entries(mergify.draftOutcomes).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  out.push('');
  out.push(`Bot ejections by class: ${Object.entries(bot.ejectionsByClass).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'} (by reason: ${Object.entries(bot.ejectionsByReason).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}).`);
  out.push(`Bot ejections of a head the record later shows green at the same head (flakes Mergify retried): ${result.ejections.filter((e) => e.retriedGreen).length}.`);
  out.push(`Bot batches dropped for another PR's sake: ${Object.entries(bot.rebuildsByWhy).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}.`);
  out.push(`Bot run outcomes by basis: ${Object.entries(bot.runBasis).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  out.push('');
  out.push('### Late-changeset false positives (PR #12251)');
  out.push('');
  out.push(`${fpRuns.length} recorded attempts on ${new Set(fpRuns.map((a) => a.draft)).size} queue drafts (${fpPrs.size} PRs) failed at \`Detect changes\` → *${'Refuse a release commit that still carries changesets'}*. The replay never returns that failure: a queue-bot ref is one squash commit per entry on the entry ahead, so the gate's \`HEAD~1\` is the entry ahead and it sees only the PR's own changesets. Bot ejections replayed from one of those runs: ${botFpEjections}.`);
  out.push('');
  out.push(`"PR ahead failed" collateral: Mergify ${mergify.attemptClasses['ahead-collateral'] ?? 0} failed attempts and ${(mergify.draftOutcomes['ahead-left'] ?? 0)} drafts closed because a PR ahead left; bot ${bot.rebuildsByWhy['ahead-ejected'] ?? 0} batches rebuilt because a batch below was ejected.`);
  out.push('');
  out.push('## Per-PR merge time');
  out.push('');
  out.push(`${both.length} PRs merged on both sides: bot earlier ${both.filter((r) => r.delta < -SAME_MS).length}, within 15 min ${both.filter((r) => Math.abs(r.delta) <= SAME_MS).length}, later ${both.filter((r) => r.delta > SAME_MS).length}.`);
  out.push('');
  const pctl = (xs) => `p10 ${fmtDelta(percentile(xs, 10))}, p50 ${fmtDelta(percentile(xs, 50))}, p90 ${fmtDelta(percentile(xs, 90))}`;
  const admits = rows.filter((r) => r.admitDelta !== null && r.delta !== null).map((r) => r.admitDelta);
  const entries = rows.filter((r) => r.entryDelta !== null && r.delta !== null).map((r) => r.entryDelta);
  out.push(`PRs merged by both, relative to Mergify's first queue draft (when Mergify started testing; it opens a draft only once a slot is free): bot first build ${pctl(entries)}; bot admission ${pctl(admits)}.`);
  out.push('');
  out.push(table(['Divergence class', 'PRs'], classCounts(rows).map(([k, v]) => [k, v])));
  out.push('');
  out.push('<details><summary>Every PR</summary>');
  out.push('');
  out.push(table(['PR', 'Mergify merge', 'Bot merge', 'Δ', 'Class'], rows.map((r) => [`#${r.pr}`, fmtT(r.mergify), fmtT(r.bot), fmtDelta(r.delta), r.cls])));
  out.push('');
  out.push('</details>');
  return { markdown: out.join('\n'), mergify, bot, rows };
}

export { fmtMin };
