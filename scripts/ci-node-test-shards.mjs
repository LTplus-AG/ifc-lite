#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which workspace packages' `test` task each `Node tests (shard n/4)` job runs.
 *
 *   node scripts/ci-node-test-shards.mjs --shard <1-4>
 *
 * prints the `turbo --filter=...` arguments for that shard, one per line.
 *
 * Shards 1-3 are PINNED lists, bin-packed from a measured run (mcp 210 s,
 * cli 193 s, create 110 s were 45% of the 1,142 s single lane). Shard 4 is
 * EVERYTHING ELSE, expressed as an exclusion of the pinned lists, so a package
 * added tomorrow runs on shard 4 without anyone editing this file.
 *
 * The failure this guards against is a suite that silently never runs. A
 * pinned name that stops matching a workspace package (renamed, removed)
 * would drop out of its pinned shard AND stay excluded from shard 4, so the
 * CLI refuses to print filters until every pinned name resolves.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listWorkspacePackages } from './lib/list-workspace-packages.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { NAMES_OUTSIDE, classifyPaths, executionTiers, globalDependency, namedPaths, readerDistancesOf, withinBudget } from './lib/node-select-scope.mjs';
import { isQueueRef } from './lib/queue-ref.mjs';

/** Packages whose suites run in their own jobs (viewer-tests, provenance-tests). */
export const OWN_JOB = Object.freeze(['@ifc-lite/viewer', '@ifc-lite/provenance']);

export const PINNED = Object.freeze({
  1: Object.freeze(['@ifc-lite/mcp', '@ifc-lite/parser', '@ifc-lite/sandbox']),
  2: Object.freeze(['@ifc-lite/cli', '@ifc-lite/flow-nodes', '@ifc-lite/renderer', '@ifc-lite/rules']),
  3: Object.freeze(['@ifc-lite/create', '@ifc-lite/export', '@ifc-lite/ids', '@ifc-lite/collab-server']),
});

export const CATCH_ALL = 4;
export const SHARD_COUNT = 4;

// Same parents as pnpm-workspace.yaml.
const WORKSPACE_PARENTS = ['packages', 'apps', 'examples'];

export class ShardError extends Error {}

function fail(message) {
  throw new ShardError(message);
}

/**
 * Every pinned or own-job name must be a workspace package.
 * @param {Iterable<string>} workspaceNames
 */
export function assertNamesResolve(workspaceNames) {
  const names = new Set(workspaceNames);
  const missing = [...Object.values(PINNED).flat(), ...OWN_JOB].filter((n) => !names.has(n));
  if (missing.length > 0) {
    fail(
      `shard list names ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not ` +
        'a workspace package. Fix PINNED/OWN_JOB in scripts/ci-node-test-shards.mjs; a stale ' +
        'name would leave that suite in no shard at all.',
    );
  }
}

/**
 * The turbo filter arguments for one shard.
 * @param {number} shard
 * @returns {string[]}
 */
export function shardFilters(shard) {
  if (PINNED[shard]) return PINNED[shard].map((p) => `--filter=${p}`);
  if (shard === CATCH_ALL) {
    return [...OWN_JOB, ...Object.values(PINNED).flat()].map((p) => `--filter=!${p}`);
  }
  return fail(`unknown shard ${JSON.stringify(shard)}; expected 1-${SHARD_COUNT}.`);
}

/**
 * The shard each package lands in, by the same rules turbo applies to the
 * filters above: a pinned shard takes its listed names, the catch-all takes
 * every name none of its negative filters remove. Own-job packages land in
 * no shard. Used by the test to prove the shards PARTITION the workspace.
 * @param {Iterable<string>} workspaceNames
 * @returns {Map<string, number[]>} package -> shards that would run it.
 */
export function assignment(workspaceNames) {
  const out = new Map();
  for (const name of workspaceNames) {
    const shards = [];
    for (let s = 1; s <= SHARD_COUNT; s++) {
      const filters = shardFilters(s);
      const positive = filters.filter((f) => !f.startsWith('--filter=!')).map((f) => f.slice(9));
      const negative = filters.filter((f) => f.startsWith('--filter=!')).map((f) => f.slice(10));
      const selected = positive.length > 0 ? positive.includes(name) : !negative.includes(name);
      if (selected) shards.push(s);
    }
    out.set(name, shards);
  }
  return out;
}

/** @param {string} root */
export function workspacePackageNames(root) {
  const { packages } = listWorkspacePackages(root, fail, WORKSPACE_PARENTS);
  return packages.map(({ pkgJson }) => pkgJson?.name).filter((n) => typeof n === 'string');
}

// The full lane stays authoritative. What each changed path means for this
// sample is in lib/node-select-scope.mjs.
/**
 * Seconds of recorded test time (node-test-durations.json, medians from green
 * CI runs) the sample may spend. Fitted to the four PRs of #14587: 420 s
 * missed #13912, which needs about 525 s; the rest is room for slower suites.
 */
const SHADOW_BUDGET_SECONDS = 600;
/**
 * Direct dependents of a changed package may take the total this far.
 * The job times out at 25 min (1,500 s) with ~70-90 s of setup overhead,
 * leaving ~1,400 s for tests; across 82 green ubuntu-latest shadow runs
 * (>= 100 s) slow hosts ran up to 1.36x the recorded medians (1.37x on
 * cancelled #16253). Capping median test time at 950 s keeps even a 1.40x
 * host + 100 s setup (~1,430 s) inside the 25-minute limit while keeping
 * all 12 direct dependents of #15995 (`ifcx`, ~924 s) within budget.
 */
const SHADOW_DIRECT_BUDGET_SECONDS = 950;
/** Uploaded with Turbo's timings, to check a later queue failure against. */
const SHADOW_RECORD = '.turbo/runs/node-selection.json';
const SHADOW_DURATIONS = new URL('./node-test-durations.json', import.meta.url);
const PACKAGE_NAME = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_][a-z0-9_.-]*$/;
const TURBO_TEST = ['exec', 'turbo', 'test', '--only', '--concurrency=1'];

/** The scope of the changed paths, or the reason to decline. */
function shadowScope(paths) {
  if (!paths.length) return { reason: 'empty diff' };
  const turbo = JSON.parse(readFileSync('turbo.json', 'utf8'));
  // Package-scoped $TURBO_ROOT$/ task inputs (e.g. scripts/build-wasm.sh) remain
  // repo-root build inputs that must still fall back to the full test lane.
  const taskRootInputs = Object.values(turbo.tasks ?? {}).flatMap((task) =>
    (task?.inputs ?? [])
      .filter((input) => typeof input === 'string' && input.startsWith('$TURBO_ROOT$/'))
      .map((input) => input.slice('$TURBO_ROOT$/'.length)),
  );
  const scope = classifyPaths(paths, globalDependency([...(turbo.globalDependencies ?? []), ...taskRootInputs]));
  if (scope.unmapped.length) return { reason: 'unmapped paths: ' + JSON.stringify(scope.unmapped) };
  if (!scope.packageDirs.length) return { reason: 'no mapped package paths' };

  const outside = new Map();
  const readerDistances = new Map([...scope.readers].map((dir) => [dir, 1]));
  if (scope.outside.length) {
    // Exit 1 is "no match"; anything else is a real failure.
    const found = spawnSync('git', ['grep', '-I', '-z', '-E', NAMES_OUTSIDE, '--', 'packages', 'examples', 'apps', ':!apps/viewer', ':!*.md'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (found.error || found.status > 1) throw found.error ?? new Error('git grep failed: ' + found.stderr);
    const lines = found.stdout.split('\n').filter(Boolean).map((line) => {
      const cut = line.indexOf('\0');
      return { file: line.slice(0, cut), text: line.slice(cut + 1) };
    });
    const files = new Set(capture('git', ['ls-files', '-z']).split('\0'));
    // A Rust crate such as apps/server names files too, but has no Node tests.
    const packages = new Set(listWorkspacePackages('.', fail, WORKSPACE_PARENTS).packages.map(({ rel }) => rel));
    for (const [path, distances] of readerDistancesOf({ outside: scope.outside, named: namedPaths(lines), files, read: (path) => readFileSync(path, 'utf8') })) {
      const dirs = [];
      for (const [dir, hops] of distances) {
        if (!packages.has(dir)) continue;
        dirs.push(dir);
        scope.readers.add(dir);
        const prev = readerDistances.get(dir);
        if (prev === undefined || hops < prev) readerDistances.set(dir, hops);
      }
      outside.set(path, dirs.sort());
    }
  }
  const readers = [...scope.readers].filter((dir) => !scope.changed.has(dir));
  const filteredDistances = new Map(readers.map((dir) => [dir, readerDistances.get(dir) ?? 1]));
  return { changed: [...scope.changed], always: scope.packageDirs, readers, readerDistances: filteredDistances, outside };
}

function capture(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function summary(lines) {
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  }
}

/**
 * What the time budget left untested, where a reviewer sees it: annotations on
 * the check run, and the top of the job summary. Direct dependents of a changed
 * package are an error, and `runShadow` then exits non-zero.
 */
function reportLeftOut({ leftOut, directLeftOut }) {
  if (!leftOut.length) return [];
  const indirect = leftOut.filter((name) => !directLeftOut.includes(name));
  const lines = ['#### NOT TESTED: ' + leftOut.length + ' affected package(s) did not fit the time budget', ''];
  if (directLeftOut.length) {
    const text = 'Direct dependents of a changed package were NOT tested (' + SHADOW_DIRECT_BUDGET_SECONDS + ' s budget): ' + directLeftOut.join(', ');
    console.log('::error title=Direct dependents not tested::' + text + '. This check fails for that reason even if every selected test passes.');
    lines.push('**' + text + '**', '', 'This check fails for that reason even if every selected test passes.', '');
  }
  if (indirect.length) {
    const text = 'Other affected packages not tested (' + SHADOW_BUDGET_SECONDS + ' s budget): ' + indirect.join(', ');
    console.log('::warning title=Affected packages not tested::' + text);
    lines.push(text, '');
  }
  return [...lines, 'The merge queue runs every package. To run them all on this PR, add the `ci:full` label before the next push.', ''];
}

function inputs() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') return { reason: 'expected a pull_request event' };
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const prHead = event.pull_request?.head;
  if (isQueueRef(prHead?.ref)) return { reason: 'merge-queue head' };
  const parents = capture('git', ['show', '-s', '--format=%P', 'HEAD']).trim().split(' ');
  if (parents.length !== 2 || !parents.every((sha) => /^[a-f0-9]{40}$/.test(sha))) {
    return { reason: 'checkout does not have exactly two parents' };
  }
  const [base, head] = parents;
  if (head !== prHead?.sha) return { reason: 'checkout second parent does not match the PR head SHA' };

  const paths = capture('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--'])
    .split('\0').slice(0, -1);
  return { base, ...shadowScope(paths) };
}

function packageTests(plan) {
  if (!Array.isArray(plan.tasks)) throw new Error('Turbo dry run did not report tasks');
  return plan.tasks.filter(({ command }) => command !== '<NONEXISTENT>').map(({ task, package: name, command }) => {
    if (task !== 'test' || !PACKAGE_NAME.test(name) || typeof command !== 'string' || !command) {
      throw new Error('Unexpected Turbo test task in dry run');
    }
    return name;
  }).sort();
}

function runShadow() {
  const input = inputs();
  if (input.reason) throw new Error('Package source eligibility changed since preflight: ' + input.reason);
  const started = performance.now();
  const graph = (filters) => JSON.parse(capture('pnpm', [...TURBO_TEST, ...filters, '--dry=json']));
  const full = graph(['--filter=!@ifc-lite/viewer']);
  const nameOf = (dir) => JSON.parse(readFileSync(dir + '/package.json', 'utf8')).name;
  // By name, not `...[base]`: any Rust file is a Turbo global dependency and
  // would select every package.
  const affected = graph([
    ...input.changed.map((dir) => '--filter=...' + nameOf(dir)),
    ...input.readers.map((dir) => '--filter=' + nameOf(dir)),
  ]);
  const known = new Set(full.packages.concat(OWN_JOB));
  for (const dir of [...input.changed, ...input.readers]) {
    if (!known.has(nameOf(dir)) || !affected.packages.includes(nameOf(dir))) {
      throw new Error('Turbo did not resolve a changed workspace package: ' + dir);
    }
  }
  const affectedTests = new Set(packageTests(affected));
  const allTests = packageTests(full);
  const { packages } = listWorkspacePackages(process.cwd(), fail, WORKSPACE_PARENTS);
  const alwaysNames = new Set(input.always.map(nameOf));
  const readerDistances = new Map([...input.readerDistances].map(([dir, hops]) => [nameOf(dir), hops]));
  const dependencies = new Map(packages.map(({ pkgJson: p }) => [p.name, Object.keys({ ...p.dependencies, ...p.devDependencies, ...p.peerDependencies, ...p.optionalDependencies })]));
  const plan = withinBudget({
    affected: allTests.filter((name) => affectedTests.has(name)),
    changed: input.changed.map(nameOf),
    always: alwaysNames,
    dependencies,
    readerDistances,
    seconds: JSON.parse(readFileSync(SHADOW_DURATIONS, 'utf8')),
    budget: SHADOW_BUDGET_SECONDS,
    directBudget: SHADOW_DIRECT_BUDGET_SECONDS,
  });
  const tiers = executionTiers({ ran: plan.ran, always: alwaysNames, dependencies, readerDistances });
  const ordered = tiers.flatMap((tier) => tier.packages);
  const selected = [...ordered].sort();
  const filters = selected.map((name) => '--filter=' + name);
  if (filters.length && JSON.stringify(packageTests(graph(filters))) !== JSON.stringify(selected)) {
    throw new Error('Exact Turbo filters did not reproduce the selected test plan');
  }

  const coverageGaps = [
    'Viewer tests are outside this sample. See viewer-tests-selected when that separate job is enabled and applicable.',
    'Queue coverage also includes the standalone integration and oracle checks.',
  ];
  if (selected.includes('@ifc-lite/wasm') && !process.env.IFC_LITE_CURRENT_MAIN_DIFF_ORACLE) {
    coverageGaps.push('Not covered: @ifc-lite/wasm diff parity against the independent TS oracle (oracle not staged in this shadow run).');
  }
  summary([
    '### Package Node tests (shadow)',
    '',
    ...reportLeftOut(plan),
    'Base parent: `' + input.base + '`',
    'Selected: ' + ordered.length + '/' + allTests.length + ' package test tasks, about ' + plan.estimatedSeconds + ' s (budget ' + SHADOW_BUDGET_SECONDS + ' s, direct dependents ' + SHADOW_DIRECT_BUDGET_SECONDS + ' s)',
    ...(tiers.length ? ['Execution order: ' + tiers.map((tier) => tier.name + ' (' + tier.packages.length + ')').join(' -> ')] : []),
    'Affected but left out by the budget: ' + (plan.leftOut.join(', ') || 'none'),
    ...(plan.untimed.length ? ['No recorded time, counted with the median: ' + plan.untimed.join(', ')] : []),
    ...coverageGaps,
    'Planning: ' + Math.round(performance.now() - started) + ' ms',
    ...ordered.map((name) => '- `' + name + '`'),
    ...(input.outside.size ? ['', 'Changed files outside package code, and the packages that name them:'] : []),
    ...[...input.outside].map(([path, dirs]) => '- `' + path + '`: ' + (dirs.join(', ') || 'none')),
  ]);
  mkdirSync(dirname(SHADOW_RECORD), { recursive: true });
  writeFileSync(SHADOW_RECORD, JSON.stringify({
    base: input.base, budgetSeconds: SHADOW_BUDGET_SECONDS, directBudgetSeconds: SHADOW_DIRECT_BUDGET_SECONDS, estimatedSeconds: plan.estimatedSeconds,
    changed: input.changed, ran: ordered, tiers, leftOut: plan.leftOut, directLeftOut: plan.directLeftOut, untimed: plan.untimed, outside: Object.fromEntries(input.outside),
  }, null, 2) + '\n');
  if (!tiers.length) {
    summary(['No package test tasks executed.']);
    return plan.directLeftOut.length ? 1 : 0;
  }

  const testStarted = performance.now();
  let finalStatus = 0;
  let finalResult = 'exit 0';
  for (const tier of tiers) {
    const tierFilters = tier.packages.map((name) => '--filter=' + name);
    summary(['', 'Running tier `' + tier.name + '` (' + tier.packages.length + ' package(s)): ' + tier.packages.join(', ')]);
    const child = spawnSync('pnpm', [...TURBO_TEST, ...tierFilters, '--summarize'], { stdio: 'inherit' });
    finalResult = child.error?.message ?? child.signal ?? 'exit ' + child.status;
    if (child.status !== 0) {
      finalStatus = child.status ?? 1;
      break;
    }
  }
  summary(['', 'Turbo test wall time: ' + Math.round(performance.now() - testStarted) + ' ms (' + finalResult + ')']);
  if (finalStatus !== 0) return finalStatus;
  if (plan.directLeftOut.length) {
    summary(['Selected tests passed, but the check FAILS: direct dependents not tested: ' + plan.directLeftOut.join(', ')]);
    return 1;
  }
  return 0;
}

function main(argv) {
  if (argv[0] === '--shadow-preflight') {
    const { reason } = inputs();
    const eligible = !reason;
    if (reason) summary(['Package Node shadow declined: ' + reason]);
    appendFileSync(process.env.GITHUB_OUTPUT, 'eligible=' + eligible + '\n');
    return;
  }
  if (argv[0] === '--shadow-run') {
    process.exitCode = runShadow();
    return;
  }

  const at = argv.indexOf('--shard');
  const shard = at >= 0 ? Number(argv[at + 1]) : NaN;
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  try {
    assertNamesResolve(workspacePackageNames(root));
    for (const f of shardFilters(shard)) console.log(f);
  } catch (err) {
    if (!(err instanceof ShardError)) throw err;
    console.error(`::error::ci-node-test-shards: ${err.message}`);
    process.exit(1);
  }
}

if (isMainEntry(import.meta.url)) main(process.argv.slice(2));
