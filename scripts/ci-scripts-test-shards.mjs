#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs one `Node scripts tests` shard: test.yml's scripts-tests job hands it
 * the whole deduplicated catch-all list, it keeps this shard's part and runs
 * `node --test` on it with the reporter flags it was given.
 *
 *   node scripts/ci-scripts-test-shards.mjs --shard=<1|2> --of=<2> [--test-reporter[-destination]=...] <files...>
 *
 * Shard 1 is a PINNED list by measured time (runs 50662748968, 50671048486,
 * 50682205371, 50733248532, 50747980692): `check-ci-path-coverage.test.mjs`
 * (the single dominant file, ~490s uncontended / ~672s under shard-2
 * contention) plus the two `DIST_WRITERS` (~59s + ~11s, parallel in CI via
 * `IFCLITE_USE_PREBUILT_DIST=1`). Shard 2 is EVERYTHING ELSE, so a test file
 * added tomorrow runs on shard 2 without anyone editing this file, and every
 * file in the list runs on exactly one shard. A pinned list rather than a
 * duration manifest such as viewer-test-shards.mjs's: at two shards the pins
 * are the whole plan.
 *
 * Refuses a shard count other than SHARD_COUNT (the matrix changed without
 * this file), a shard that would run nothing, duplicates, and any flag that
 * could make node run less. A pin naming no listed file (renamed or deleted)
 * only warns, from shard 1: its file is unpinned and the balance, not
 * coverage, suffers. If no pin is left, the shards split by position. Each
 * shard writes its duration to the step summary; test-red-on-main.yml warns
 * on main when the two drift apart.
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { isCI } from './lib/host-preconditions.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';

export const SHARD_COUNT = 2;
const DIST_WRITERS = Object.freeze([
  'scripts/docs/build-api-reference.test.mjs',
  'scripts/check-codegen-sync.test.mjs',
]);

/** Shard 1's files. Re-measure and re-pin when shard 1 stops being the heavier half. */
export const PINNED = Object.freeze([
  'scripts/check-ci-path-coverage.test.mjs',
  'scripts/docs/build-api-reference.test.mjs',
  'scripts/check-codegen-sync.test.mjs',
]);

export class ShardError extends Error {}

/**
 * This shard's files, in the order given, and the pins that no longer name a
 * listed file.
 * @param {string[]} files the full list, every shard sees the same one
 * @param {number} shard 1-based
 * @param {number} total the number of shards the matrix expanded
 * @returns {{ files: string[], stale: string[] }}
 */
export function filesForShard(files, shard, total) {
  if (total !== SHARD_COUNT) {
    throw new ShardError(`the matrix runs ${total} shard(s) but this file splits for ${SHARD_COUNT}; change both together`);
  }
  if (!Number.isInteger(shard) || shard < 1 || shard > SHARD_COUNT) {
    throw new ShardError(`shard ${shard} is not between 1 and ${SHARD_COUNT}`);
  }
  const listed = new Set(files);
  if (listed.size !== files.length) throw new ShardError('the file list contains duplicates');
  const stale = PINNED.filter((f) => !listed.has(f));
  const pinned = new Set(PINNED.filter((f) => listed.has(f)));
  // No pin left (every pinned file renamed or moved): split by position, so
  // every file still runs exactly once, rather than leaving shard 1 empty.
  const mine = pinned.size === 0
    ? files.filter((_, i) => i % SHARD_COUNT === shard - 1)
    : files.filter((f) => pinned.has(f) === (shard === 1));
  if (mine.length === 0) throw new ShardError(`shard ${shard} of ${total} would run no test file`);
  return { files: mine, stale };
}

/** `--shard=N --of=M`, pass-through `--test-reporter*` flags, then files. */
export function parseArgs(argv) {
  let shard;
  let total;
  const flags = [];
  const files = [];
  for (const arg of argv) {
    if (arg.startsWith('--shard=')) shard = Number(arg.slice('--shard='.length));
    else if (arg.startsWith('--of=')) total = Number(arg.slice('--of='.length));
    // Reporter flags only: --test-shard, --test-name-pattern, --test-only and
    // the like would let node run less than this shard's files.
    else if (/^--test-reporter(?:-destination)?=/.test(arg)) flags.push(arg);
    else if (arg.startsWith('-')) throw new ShardError(`unknown option ${arg}`);
    else files.push(arg);
  }
  if (shard === undefined || total === undefined) throw new ShardError('--shard=N and --of=M are both required');
  return { shard, total, flags, files };
}

function main() {
  let plan;
  try {
    const { shard, total, flags, files } = parseArgs(process.argv.slice(2));
    plan = { flags, ...filesForShard(files, shard, total), shard, total, of: files.length };
  } catch (err) {
    console.error(`::error title=scripts-tests shard::${err.message}`);
    process.exit(2);
  }
  if (plan.stale.length > 0 && plan.shard === 1) {
    console.error(
      `::warning title=scripts-tests pins::pinned file(s) not in the list, now unpinned: ${plan.stale.join(', ')}. ` +
        'Re-pin PINNED in scripts/ci-scripts-test-shards.mjs from the latest shard times.'
    );
  }
  console.error(`ci-scripts-test-shards: shard ${plan.shard}/${plan.total} runs ${plan.files.length} of ${plan.of} test files`);
  const started = Date.now();
  const hasDistWriter = plan.files.some((f) => DIST_WRITERS.includes(f));
  const usePrebuilt = hasDistWriter && plan.files.length > 1 && isCI() && process.env.IFCLITE_USE_PREBUILT_DIST !== '0';
  const serialize = hasDistWriter && plan.files.length > 1 && !usePrebuilt;
  const nodeArgs = ['--test', ...(serialize ? ['--test-concurrency=1'] : []), ...plan.flags, ...plan.files];
  const childEnv = usePrebuilt ? { ...process.env, IFCLITE_USE_PREBUILT_DIST: '1' } : process.env;
  const run = spawnSync(process.execPath, nodeArgs, { stdio: 'inherit', env: childEnv });
  if (run.error) {
    console.error(`::error title=scripts-tests shard::could not start node --test: ${run.error.message}`);
    process.exit(2);
  }
  if (run.signal) {
    console.error(`::error title=scripts-tests shard::node --test was killed by ${run.signal}`);
    process.exit(1);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `scripts-tests shard ${plan.shard}/${plan.total}: ${plan.files.length} files, ${Math.round((Date.now() - started) / 1000)} s\n`
      );
    } catch (err) {
      console.error(`::warning title=scripts-tests shard::could not write the step summary: ${err.message}`);
    }
  }
  process.exit(run.status);
}

if (isMainEntry(import.meta.url)) main();
