#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Headline merge-queue numbers from a recorded timeline (build plan C-10):
 * label → merge p50/p90, queue runs that did not merge, runs per merge, and
 * the failure classes behind the runs that did not merge.
 *
 *   node scripts/queue/metrics.mjs [--timeline apps/queue-bot/test/replay/week-2026-11-24.json] [--json]
 *
 * Failed runs are classified with the queue-bot core's `classifyBatch` (via
 * tsx). D-8 points this at the D1 export once the Worker records the same shape.
 */

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { iso } from './lib/history-normalize.mjs';
import { classifierFor, loadCoreAndPolicy } from './lib/load-core.mjs';
import { fmtH, mergifyMetrics, pct } from './lib/queue-metrics.mjs';

const { values: args } = parseArgs({
  options: {
    timeline: { type: 'string', default: 'apps/queue-bot/test/replay/week-2026-11-24.json' },
    json: { type: 'boolean', default: false },
  },
});

const timeline = JSON.parse(readFileSync(args.timeline, 'utf8'));
const { core, policy } = await loadCoreAndPolicy();
const m = mergifyMetrics(timeline, { classify: classifierFor(core, policy) });

if (args.json) {
  const { attempts: _a, labelToMerge: _l, lateChangesetFp, ...rest } = m;
  process.stdout.write(`${JSON.stringify({ ...rest, lateChangesetFp: lateChangesetFp.length }, null, 1)}\n`);
} else {
  const lines = [
    `# Merge queue metrics: ${iso(timeline.window.from).slice(0, 10)} .. ${iso(timeline.window.to).slice(0, 16)}Z`,
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Merges | ${m.merges} |`,
    `| Label → merge p50 | ${fmtH(m.p50)} |`,
    `| Label → merge p90 | ${fmtH(m.p90)} |`,
    `| Queue runs | ${m.runs} |`,
    `| Queue runs that did not merge | ${m.runsNotMerged} (${pct(m.runsNotMerged, m.runs)}) |`,
    `| Runs per merge | ${m.runsPerMerge?.toFixed(2) ?? 'n/a'} |`,
    `| Queue runs that reached a verdict | ${m.verdictRuns}, of which did not merge ${m.verdictRunsNotMerged} (${pct(m.verdictRunsNotMerged, m.verdictRuns)}) |`,
    `| Verdict runs per merge | ${m.merges ? (m.verdictRuns / m.merges).toFixed(2) : 'n/a'} |`,
    `| Queue run wall time (sum) | ${Math.round(m.runHours)} h |`,
    `| Failed runs | ${m.failedAttempts}, of which late-changeset false positives ${m.lateChangesetFp.length} |`,
    '',
    `Run classes: ${Object.entries(m.attemptClasses).map(([k, v]) => `${k} ${v}`).join(', ')}.`,
    `Draft outcomes: ${Object.entries(m.draftOutcomes).map(([k, v]) => `${k} ${v}`).join(', ')}.`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}
