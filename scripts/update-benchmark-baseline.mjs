#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Merge the freshest viewer benchmark results into the committed baseline.
//
// The committed baseline is CI-recorded: numbers come from the Benchmark
// workflow's runner so the CI regression check diffs like-for-like. Local
// (much faster) machines record scratch baselines via BENCHMARK_BASELINE
// and never commit them.
//
// Usage:
//   node scripts/update-benchmark-baseline.mjs \
//     --environment "github-actions ubuntu-latest, headless Chrome + SwiftShader, production build"
//
// Only models present in tests/benchmark/benchmark-results/viewer-*.json are
// touched; other baseline entries are preserved as-is.
//
// BENCHMARK_BASELINE=<path> overrides the baseline file (same override the
// check script honors), e.g. for a local scratch baseline.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { requireTimingUploads } from './lib/benchmark-upload-mode.mjs';
import { firstBatchSource } from './lib/benchmark-first-batch.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = join(__dirname, '..');

const args = process.argv.slice(2);

// Parsed lazily inside main() so a usage error prints the clean top-level
// message instead of a raw stack trace.
function parseEnvironment() {
  const eq = args.find((a) => a.startsWith('--environment='));
  if (eq) return eq.slice('--environment='.length);
  const idx = args.indexOf('--environment');
  if (idx !== -1) {
    const value = args[idx + 1];
    if (!value || value.startsWith('--')) {
      throw new Error('--environment requires a description argument');
    }
    return value;
  }
  return null;
}

const baselinePath = process.env.BENCHMARK_BASELINE
  ? resolve(process.env.BENCHMARK_BASELINE)
  : join(rootDir, 'tests/benchmark/baseline.json');
const resultsDir = process.env.BENCHMARK_RESULTS_DIR
  ? resolve(process.env.BENCHMARK_RESULTS_DIR)
  : join(rootDir, 'tests/benchmark/benchmark-results');

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function main() {
  const environment = parseEnvironment();
  if (!existsSync(resultsDir)) {
    throw new Error('No benchmark results directory found. Run `pnpm test:benchmark:viewer` first.');
  }
  const files = readdirSync(resultsDir).filter((name) => name.startsWith('viewer-') && name.endsWith('.json'));
  if (files.length === 0) {
    throw new Error('No viewer benchmark results found. Run `pnpm test:benchmark:viewer` first.');
  }

  const baseline = existsSync(baselinePath) ? loadJson(baselinePath) : {};

  const updated = [];
  const skipped = [];
  for (const name of files) {
    const payload = loadJson(join(resultsDir, name));
    requireTimingUploads(payload);
    if (!payload.file || !payload.metrics) {
      throw new Error(`Result ${name} is missing "file" or "metrics"; refusing to write a partial baseline.`);
    }
    // #6993: a sample that lost its GPU device re-uploaded onto a replacement
    // and measured a different load; it must never become the reference.
    if (payload.gpuHealth?.contaminated === true) {
      skipped.push(`${payload.file} (${(payload.gpuHealth.reasons ?? ['GPU device lost']).join('; ')})`);
      continue;
    }
    // Keep the entry's provenance note unless a new one is explicitly given.
    const keptEnvironment = environment ?? baseline[payload.file]?.environment ?? null;
    const previous = baseline[payload.file];
    const metrics = { ...payload.metrics };
    const keepPreviousFirstBatch = payload.firstBatchWaitSource === 'not-applicable' &&
      typeof previous?.metrics?.firstBatchWaitMs === 'number';
    // A route with no worker pool cannot replace a previously measured pool
    // timing with null. Keep both the value and its provenance together.
    if (keepPreviousFirstBatch) {
      metrics.firstBatchWaitMs = previous.metrics.firstBatchWaitMs;
    } else if (payload.firstBatchWaitSource === 'not-applicable') {
      delete metrics.firstBatchWaitMs;
    }
    const recordedFirstBatchSource = keepPreviousFirstBatch ? firstBatchSource(previous) : firstBatchSource(payload);
    baseline[payload.file] = {
      timestamp: payload.timestamp,
      ...(keptEnvironment ? { environment: keptEnvironment } : {}),
      ...(recordedFirstBatchSource ? { firstBatchWaitSource: recordedFirstBatchSource } : {}),
      metrics,
    };
    updated.push(payload.file);
  }

  if (skipped.length > 0) {
    console.warn(`Kept the previous entry for ${skipped.length} result(s) that lost their GPU device:`);
    for (const entry of skipped) console.warn(`  - ${entry}`);
  }
  if (updated.length === 0) {
    // Not an error (#6993/#7164): the runner's GPU failed, the baseline did
    // not. Keep every previous entry and leave the file untouched.
    console.warn('No baseline written: every result lost its GPU device mid-sample; all previous entries kept.');
    return;
  }

  writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + '\n');

  console.log(`Baseline written to ${baselinePath}`);
  console.log(`Updated ${updated.length} entr${updated.length === 1 ? 'y' : 'ies'}:`);
  for (const file of updated) {
    console.log(`  - ${file}`);
  }
  const untouched = Object.keys(baseline).filter((k) => !updated.includes(k));
  if (untouched.length > 0) {
    console.log(`Preserved ${untouched.length} existing entr${untouched.length === 1 ? 'y' : 'ies'}: ${untouched.join(', ')}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`❌ ${error.message}`);
  process.exit(1);
}
