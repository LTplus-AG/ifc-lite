#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reconstructs a merge-queue timeline from GitHub, read-only (build plan C-10).
 *
 *   node scripts/queue/collect-history.mjs \
 *     [--repo LTplus-AG/ifc-lite] [--from 2026-11-24] [--to 2026-12-01|2026-12-01T15:21:02Z] \
 *     [--out apps/queue-bot/test/replay/week-2026-11-24.json.gz] [--cache-dir DIR] [--offline]
 *
 * Collects, for the window:
 * - every PR that carried a queue label (`mergify-trial`/`queue`) or that
 *   Mergify merged: label add/remove times, draft toggles, head pushes, the
 *   PR-head checks readiness reads (CLA, PR review signal, PR viewer
 *   selection, Review posted), review threads, changed files, merge;
 * - every Mergify queue draft (`mergify/merge-queue/*`): PR under test, stack,
 *   queue name, created/closed, and each `Test` run attempt on it with the
 *   required jobs and every failed job's first failed step;
 * - the merges Mergify made (PR, time, commit).
 *
 * Only `gh api` GET and GraphQL queries (no mutations); responses are cached
 * under the system temp dir by default. No token is read or printed.
 *
 * Thread resolution time is not in GitHub's API (a review thread has no
 * `resolvedAt`). A resolved thread is closed at the earliest of: the first
 * queue draft for that PR created after the thread opened (Mergify queues
 * only with zero unresolved threads), the PR's next head push, or its last
 * comment. See the replay report's "Approximations" section.
 */

import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { GhCache } from './lib/gh-cache.mjs';
import { collectPrs, collectQueueDrafts, collectQueueRuns } from './lib/history-fetch.mjs';
import { QUEUE_DRAFT_PREFIX, iso, ms } from './lib/history-normalize.mjs';
import { closeThreads, fillMissingHeads } from './lib/history-threads.mjs';
import { DEFAULT_TIMELINE, writeTimeline } from './lib/timeline-io.mjs';

const { values: args } = parseArgs({
  options: {
    repo: { type: 'string', default: 'LTplus-AG/ifc-lite' },
    from: { type: 'string', default: '2026-11-24' },
    to: { type: 'string', default: '2026-12-01' },
    out: { type: 'string', default: DEFAULT_TIMELINE },
    'cache-dir': { type: 'string', default: join(tmpdir(), 'ifc-lite-queue-history-cache') },
    offline: { type: 'boolean', default: false },
  },
});

const log = (s) => process.stderr.write(`${s}\n`);
const [owner, name] = args.repo.split('/');
const from = ms(`${args.from}T00:00:00Z`);
// `--to` is a day (inclusive) or an exact ISO instant; never later than now.
const to = Math.min(args.to.includes('T') ? ms(args.to) : ms(`${args.to}T23:59:59Z`), Date.now());
const gh = new GhCache({ cacheDir: args['cache-dir'], log, offline: args.offline });

log(`collect-history: ${args.repo} ${iso(from)} .. ${iso(to)} (cache ${args['cache-dir']})`);

const drafts = await collectQueueDrafts(gh, { owner, name, from, to, log });
log(`queue drafts: ${drafts.length}`);
const runs = await collectQueueRuns(gh, { owner, name, from, to, log, prefix: QUEUE_DRAFT_PREFIX });
log(`queue Test runs: ${runs.length} run attempts`);

const draftsByBranch = new Map(drafts.map((d) => [d.headRef, d]));
for (const r of runs) {
  const d = draftsByBranch.get(r.headRef);
  if (d) d.runs.push(...r.attempts);
}
for (const d of drafts) d.runs.sort((a, b) => a.startedAt - b.startedAt || a.attempt - b.attempt);

const prs = await collectPrs(gh, { owner, name, from, to, log });
log(`queue-labelled or Mergify-merged PRs: ${prs.length}`);
const synthetic = fillMissingHeads(prs, drafts);
if (synthetic) log(`PRs with no recoverable head (synthetic head at first queue entry): ${synthetic}`);
closeThreads(prs, drafts);

const mergifyMerges = prs
  .filter((p) => p.mergedAt !== null && p.mergedBy === 'mergify' && p.mergedAt >= from && p.mergedAt <= to)
  .map((p) => ({ pr: p.number, t: p.mergedAt, commit: p.mergeCommit }))
  .sort((a, b) => a.t - b.t);

const timeline = {
  version: 1,
  repo: args.repo,
  window: { from, to },
  collectedAt: Date.now(),
  mergify: { batchSize: 1, parallel: 2, note: '.mergify.yml: batch_size 1, max_parallel_checks 2' },
  prs: prs.sort((a, b) => a.number - b.number),
  queueDrafts: drafts.map(({ headRef: _h, ...d }) => d).sort((a, b) => a.number - b.number),
  mergifyMerges,
};

const outPath = resolve(args.out);
mkdirSync(dirname(outPath), { recursive: true });
writeTimeline(outPath, timeline);
log(`wrote ${outPath} (${prs.length} PRs, ${drafts.length} drafts, ${mergifyMerges.length} Mergify merges); gh calls ${gh.calls}, cache hits ${gh.hits}`);
