#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shadow comparison: Mergify's queue events against the queue bot's
 * report-only decisions, for a time window. Read-only.
 *
 *   node scripts/queue/shadow-compare.mjs --from 2026-12-03T21:48:00Z \
 *     [--to <ISO, default now>] [--split 2026-12-04T03:59:00Z ...] \
 *     [--tolerance-min 15] [--repo LTplus-AG/ifc-lite] \
 *     [--prod-d1 <db name|id> | --prod-d1-json FILE] \
 *     [--foreign-d1 <db name|id> | --foreign-d1-json FILE] \
 *     [--print-sql] [--json OUT] [--cache-dir DIR]
 *
 * Mergify side: every PR that carried a queue label in the window, is open
 * with one now, or was merged in the window; each queue entry is read from
 * the "Mergify Payload" block of Mergify's status comment (queued_at,
 * left_at, state, dequeue_reason).
 *
 * Queue-bot side, in order of preference:
 * - `--prod-d1` / `--prod-d1-json`: the production Worker's D1 `decisions`
 *   rows of kind `queueCheck` (the decision log). `--prod-d1` runs
 *   `npx wrangler d1 execute <db> --remote --json` (Node 22+, Cloudflare
 *   credentials from wrangler's own login or CLOUDFLARE_API_TOKEN; never
 *   printed). `--prod-d1-json` reads that command's saved output; get the
 *   SQL with `--print-sql`.
 * - Otherwise the `Queue` check runs the bot's App posts on PR heads. These
 *   are posted even in report-only mode, every time a PR's display changes.
 *   If a second Worker runs with the same App (see
 *   docs/contributing/queue-shadow-comparison.md), pass its D1 with
 *   `--foreign-d1` / `--foreign-d1-json` so its posts are subtracted.
 *
 * Only `gh api` GET requests (scripts/queue/lib/gh-cache.mjs refuses
 * anything else); D1 access is a single SELECT. No token is read or printed.
 * Exit code: 0 always (a report, not a gate); the mismatch count is printed.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { GhCache, pool } from './lib/gh-cache.mjs';
import { MINUTE, candidateQueries, compare, excludeForeign, mergifyEpisodes, parseDecisionDetail, summarize } from './lib/shadow-compare.mjs';

const { values: args } = parseArgs({
  options: {
    repo: { type: 'string', default: 'LTplus-AG/ifc-lite' },
    from: { type: 'string' },
    to: { type: 'string' },
    split: { type: 'string', multiple: true, default: [] },
    'tolerance-min': { type: 'string', default: '15' },
    'prod-d1': { type: 'string' },
    'prod-d1-json': { type: 'string' },
    'foreign-d1': { type: 'string' },
    'foreign-d1-json': { type: 'string' },
    'app-slug': { type: 'string', default: 'ltplus-queue-bot-prod' },
    'check-name': { type: 'string', default: 'Queue' },
    labels: { type: 'string', default: 'queue,mergify-trial' },
    'print-sql': { type: 'boolean', default: false },
    json: { type: 'string' },
    'cache-dir': { type: 'string' },
  },
});

// Every queueCheck the Worker ever logged: the state at the window start can
// come from a check posted days earlier (the bot posts only on change).
const SQL = "SELECT at, detail FROM decisions WHERE kind = 'queueCheck' AND status IN ('done', 'shadow') ORDER BY at";

if (args['print-sql']) {
  process.stdout.write(`${SQL}\n`);
  process.exit(0);
}
if (!args.from) {
  process.stderr.write('shadow-compare: --from <ISO instant> is required (see the header of this file)\n');
  process.exit(2);
}

const log = (s) => process.stderr.write(`${s}\n`);
const [owner, name] = args.repo.split('/');
const from = Date.parse(args.from);
const to = Math.min(args.to ? Date.parse(args.to) : Date.now(), Date.now());
const splits = args.split.map((s) => Date.parse(s));
const toleranceMs = Number(args['tolerance-min']) * MINUTE;
if (![from, to, toleranceMs, ...splits].every(Number.isFinite)) {
  process.stderr.write('shadow-compare: --from/--to/--split must be ISO instants and --tolerance-min a number\n');
  process.exit(2);
}
// Default: a fresh cache per run, because PR state and Mergify comments change.
const cacheDir = args['cache-dir'] ?? mkdtempSync(join(tmpdir(), 'ifc-lite-shadow-compare-'));
const gh = new GhCache({ cacheDir, log });
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function getAll(endpoint, key) {
  const out = [];
  for (let page = 1; page <= 30; page += 1) {
    const sep = endpoint.includes('?') ? '&' : '?';
    const res = await gh.get(`${endpoint}${sep}per_page=100&page=${page}`);
    const items = key ? res[key] : res;
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

async function search(q) {
  const items = await getAll(`search/issues?q=${encodeURIComponent(q)}`, 'items');
  return items.map((i) => i.number);
}

/** `wrangler d1 execute --json` output (file or live) → `{ pr, at, title }` rows. */
async function d1Rows(db, file) {
  let text;
  if (file) text = readFileSync(file, 'utf8');
  else {
    const run = promisify(execFile);
    ({ stdout: text } = await run('npx', ['-y', 'wrangler@4', 'd1', 'execute', db, '--remote', '--json', '--command', SQL], { maxBuffer: 256 * 1024 * 1024 }));
  }
  const parsed = JSON.parse(text);
  const results = Array.isArray(parsed) ? parsed.flatMap((r) => r.results ?? []) : (parsed.results ?? []);
  return results.flatMap((r) => {
    const d = parseDecisionDetail(r.detail);
    return d ? [{ pr: d.pr, at: Number(r.at), title: d.title }] : [];
  });
}

// ---------------------------------------------------------------------------

const labels = args.labels.split(',').filter(Boolean);
const numbers = new Set();
for (const q of candidateQueries({ repo: args.repo, labels, from, to })) for (const n of await search(q)) numbers.add(n);
log(`shadow-compare: ${args.repo} ${iso(from)} .. ${iso(to)}; ${numbers.size} candidate PRs`);

const prs = new Map();
const episodes = [];
const heads = new Map();
await pool([...numbers].sort((a, b) => a - b), 4, async (n) => {
  const p = await gh.get(`repos/${owner}/${name}/pulls/${n}`);
  const comments = await getAll(`repos/${owner}/${name}/issues/${n}/comments`);
  const mine = mergifyEpisodes(n, comments.filter((c) => c.user?.login === 'mergify[bot]'));
  const closedAt = p.closed_at ? Date.parse(p.closed_at) : null;
  const labelled = p.labels.some((l) => labels.includes(l.name));
  // Keep a PR only if Mergify touched it in or after the window, or it is queue-labelled and open.
  const relevant = mine.some((e) => (e.leftAt ?? Infinity) >= from && e.queuedAt <= to) || (p.state === 'open' && labelled);
  if (!relevant) return;
  prs.set(n, { open: p.state === 'open', labelled, closedAt, mergedAt: p.merged_at ? Date.parse(p.merged_at) : null, mergedBy: p.merged_by?.login ?? null, title: p.title });
  episodes.push(...mine);
  heads.set(n, p.head.sha);
});
log(`relevant PRs: ${prs.size}; Mergify queue entries: ${episodes.length}`);

let bot = new Map();
let source;
let partialNote = null;
const FORCE_PUSHES = `query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $n) {
  timelineItems(itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT], first: 100) { pageInfo { hasNextPage } nodes { ... on HeadRefForcePushedEvent { beforeCommit { oid } afterCommit { oid } } } } } } }`;
const push = (m, d) => {
  if (!m.has(d.pr)) m.set(d.pr, []);
  m.get(d.pr).push(d);
};
if (args['prod-d1'] || args['prod-d1-json']) {
  source = 'prod D1 decisions (queueCheck)';
  for (const d of await d1Rows(args['prod-d1'], args['prod-d1-json'])) if (prs.has(d.pr)) push(bot, d);
} else {
  source = `GitHub "${args['check-name']}" check runs by ${args['app-slug']}`;
  const checks = [];
  const partial = new Set();
  await pool([...prs.keys()], 4, async (n) => {
    const commits = await getAll(`repos/${owner}/${name}/pulls/${n}/commits`);
    const shas = new Set([...commits.map((c) => c.sha), heads.get(n)]);
    // Heads replaced by a force-push are not in the commit list; the timeline keeps both sides.
    const pushes = await gh.graphql(FORCE_PUSHES, { owner, name, n });
    for (const e of pushes.data.repository.pullRequest.timelineItems.nodes) {
      if (e.afterCommit?.oid) shas.add(e.afterCommit.oid);
      if (e.beforeCommit?.oid) shas.add(e.beforeCommit.oid);
      else partial.add(n);
    }
    if (pushes.data.repository.pullRequest.timelineItems.pageInfo.hasNextPage) partial.add(n);
    for (const sha of shas) {
      const runs = await getAll(`repos/${owner}/${name}/commits/${sha}/check-runs?check_name=${encodeURIComponent(args['check-name'])}&filter=all`, 'check_runs');
      for (const r of runs) if (r.app?.slug === args['app-slug']) checks.push({ pr: n, at: Date.parse(r.started_at), title: r.output?.title ?? '', sha });
    }
  });
  let kept = checks;
  if (args['foreign-d1'] || args['foreign-d1-json']) {
    const foreign = await d1Rows(args['foreign-d1'], args['foreign-d1-json']);
    const r = excludeForeign(checks, foreign);
    kept = r.kept;
    source += `, minus ${r.dropped} posted by the foreign Worker (typical post lag ${Math.round(r.typicalLagMs / 1000)} s)`;
  }
  for (const d of kept) push(bot, d);
  if (partial.size) partialNote = `partial: a force-pushed head of ${[...partial].sort((a, b) => a - b).map((n) => `#${n}`).join(', ')} is no longer known to GitHub, so its Queue checks are missing`;
}
log(`queue-bot source: ${source}; gh calls ${gh.calls}`);

// Open/labelled are read now: the end snapshot is only valid for a window that ends now.
// An explicit --to is a historical window: labels and open state at that instant are not reconstructed.
const snapshot = !args.to;
const rows = compare({ episodes, bot, prs, from, to, toleranceMs, snapshot });
const summary = summarize(rows, splits);

const pad = (s, n) => String(s).padEnd(n);
const lines = [];
lines.push(`Shadow comparison ${args.repo} ${iso(from)} .. ${iso(to)} (tolerance ${args['tolerance-min']} min)`);
lines.push(`queue-bot source: ${source}`);
if (partialNote) lines.push(partialNote);
lines.push('');
lines.push(`${pad('time (UTC)', 21)}${pad('kind', 9)}${pad('PR', 7)}${pad('verdict', 13)}${pad('Mergify', 44)}queue bot`);
for (const r of rows) {
  const lag = r.lagMin === null || r.lagMin === undefined ? '' : ` [bot ${r.lagMin >= 0 ? '+' : ''}${r.lagMin} min]`;
  lines.push(`${pad(iso(r.at), 21)}${pad(r.kind, 9)}${pad(`#${r.pr}`, 7)}${pad(r.verdict, 13)}${pad(r.mergify.slice(0, 42), 44)}${r.bot}${lag}`);
}
lines.push('');
for (const c of summary.cohorts) {
  const label = c.from === null && c.to === null ? 'whole window' : `${c.from === null ? iso(from) : iso(c.from)} .. ${c.to === null ? iso(to) : iso(c.to)}`;
  const parts = Object.entries(c.count).map(([k, v]) => `${k} ${v.match}/${v.match + v.mismatch + v['shadow-blind'] + v['no-data']} match${v['shadow-blind'] ? `, ${v['shadow-blind']} shadow-blind` : ''}${v['no-data'] ? `, ${v['no-data']} no bot data` : ''}`);
  lines.push(`${label}: ${parts.join('; ') || 'no events'}; mismatches ${c.mismatches}`);
}
if (!snapshot) lines.push('snapshot: skipped (explicit --to; PR labels are read as of now)');
else lines.push(`snapshot at ${iso(to)}: ${summary.snapshot.total} open labelled PRs, mismatches ${summary.snapshot.mismatches} (${summary.snapshot.noData} no data), shadow-blind ${summary.snapshot.blind}`);
const total = summary.cohorts.reduce((s, c) => s + c.mismatches, 0) + summary.snapshot.mismatches;
lines.push(`TOTAL MISMATCHES: ${total} (no-data rows included)`);
process.stdout.write(`${lines.join('\n')}\n`);

if (args.json) {
  writeFileSync(args.json, JSON.stringify({ repo: args.repo, from, to, splits, toleranceMs, source, prs: Object.fromEntries(prs), episodes, bot: Object.fromEntries(bot), rows, summary }, null, 1));
  log(`wrote ${args.json}`);
}
