#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replays a recorded merge-queue week through the queue-bot core and
 * compares it with what Mergify did (build plan C-10).
 *
 *   node scripts/queue/replay.mjs \
 *     [--timeline apps/queue-bot/test/replay/week-2026-11-24.json.gz] \
 *     [--parallel 2] [--tick-s 60] [--strict-checks] [--strict-review-posted] [--out report.md] [--json result.json]
 *
 * The timeline comes from scripts/queue/collect-history.mjs. Every tick
 * builds a `World` from the timeline, calls the core's `step()` and applies
 * the actions as the runtime would; queue-ref CI returns the outcome Mergify's
 * queue recorded for the same PR head (lib/sim-ci.mjs). Writes a markdown
 * report to `--out` (default: stdout).
 */

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { classifierFor, loadCoreAndPolicy } from './lib/load-core.mjs';
import { replay } from './lib/replay-engine.mjs';
import { renderReport } from './lib/replay-report.mjs';
import { DEFAULT_TIMELINE, readTimeline } from './lib/timeline-io.mjs';

const { values: args } = parseArgs({
  options: {
    timeline: { type: 'string', default: DEFAULT_TIMELINE },
    parallel: { type: 'string', default: '2' },
    'tick-s': { type: 'string', default: '60' },
    'strict-review-posted': { type: 'boolean', default: false },
    'strict-checks': { type: 'boolean', default: false },
    out: { type: 'string' },
    json: { type: 'string' },
  },
});

const timeline = readTimeline(args.timeline);
const { core, policy } = await loadCoreAndPolicy();
const started = Date.now();
const result = replay(timeline, core, policy, {
  parallel: Number(args.parallel),
  tickMs: Number(args['tick-s']) * 1000,
  reviewPostedFallback: !args['strict-review-posted'],
  lenientChecks: !args['strict-checks'],
});
const { markdown, mergify, bot, rows } = renderReport(timeline, result, { classify: classifierFor(core, policy) });
process.stderr.write(`replay: ${result.merges.length} bot merges, ${result.runs.length} runs, ${Date.now() - started} ms\n`);

if (args.out) writeFileSync(args.out, `${markdown}\n`);
else process.stdout.write(`${markdown}\n`);
if (args.json) {
  const { ci: _ci, finalMemory: _m, ...rest } = result;
  const { attempts: _a, lateChangesetFp, ...m } = mergify;
  writeFileSync(
    args.json,
    `${JSON.stringify({ result: rest, mergify: { ...m, lateChangesetFpRunIds: lateChangesetFp.map((a) => a.runId) }, bot, rows }, null, 1)}\n`,
  );
}
