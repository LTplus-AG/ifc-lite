/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Select and score actual reverse patches against a clean control and a disposable checkout.
 *
 * 1. node rust/geometry/tests/historical_properties/inventory.mjs 2026-12-06 > /tmp/inventory.json
 * 2. node rust/geometry/tests/historical_properties/replay.mjs prepare /tmp/inventory.json /tmp/sample
 * 3. node rust/geometry/tests/historical_properties/replay.mjs score /tmp/sample /tmp/results.json
 *
 * For source that has drifted, run `pairs COHORT RESULTS` instead. COHORT
 * contains `control` (main SHA) and ordered `records` with pr, landed and
 * parent, plus the inventory class (legacy classification is accepted). The scratch repository needs those commits locally. Both sides
 * run the same Rust witness files from the branch. Report this score beside
 * current-tip reverts because the source trees and controls differ.
 *
 * Prepare uses GitHub authentication. Score uses the local Rust toolchain and
 * should run within the normal build reservation. Keep the sample directory
 * outside the checkout. Both phases use disposable source checkouts.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../../scripts/lib/is-main-entry.mjs';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const sourcePath = /^rust\/(?:core|geometry)\/src\/[a-zA-Z0-9_/-]+\.rs$/;
const testPath = /(?:^|\/)(?:tests?\.rs|tests?\/|generated\/)|_tests?\.rs$/;
const isProductionPath = (path) => sourcePath.test(path) && !testPath.test(path);
const propertyTarget = 'historical_properties';
const baselineTarget = { core: 'fuzz_regressions', geometry: 'csg_property_test' };
const defaultSeed = '532742915'; // 0x1fc_10303, matching historical_properties/common.rs.
const sampleSize = 30;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function withCheckout(commit, run) {
  const temp = mkdtempSync(join(process.env.IFC_HISTORICAL_SCRATCH ?? tmpdir(), 'ifc-reverts-'));
  const checkout = join(temp, 'checkout');
  try {
    git(temp, 'clone', '--quiet', '--shared', '--no-checkout', root, checkout);
    git(checkout, '-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', commit);
    return run(checkout);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function sampleCandidates(fixes) {
  const strata = new Map();
  for (const fix of [...fixes].reverse()) {
    if (!['core', 'parser', 'geometry', 'processing'].includes(fix.area) || fix.class === 'Needs patch review') continue;
    if (!strata.has(fix.class)) strata.set(fix.class, []);
    strata.get(fix.class).push(fix);
  }
  return [...Array(Math.max(0, ...[...strata.values()].map((fixes) => fixes.length))).keys()]
    .flatMap((index) => [...strata.values()].map((fixes) => fixes[index]).filter(Boolean));
}

function getPatch(repository, pr) {
  const raw = execFileSync('gh', [
    'api', '--paginate', '--slurp', '-X', 'GET', 'repos/' + repository + '/pulls/' + pr + '/files',
    '-F', 'per_page=100',
  ], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const paths = JSON.parse(raw).flat().filter((file) => isProductionPath(file.filename));
  if (!paths.length || paths.some((file) => file.status !== 'modified' || !file.patch)) return undefined;
  return {
    paths: paths.map((file) => file.filename),
    patch: paths.map(({ filename, patch }) =>
      'diff --git a/' + filename + ' b/' + filename + '\n--- a/' + filename + '\n+++ b/' + filename + '\n' + patch + '\n'
    ).join(''),
  };
}

function prepare(input, destination) {
  const { repository, through, fixes } = JSON.parse(readFileSync(input, 'utf8'));
  if (repository !== 'LTplus-AG/ifc-lite') throw new Error('Unexpected inventory repository');
  mkdirSync(destination);
  const base = git(root, 'rev-parse', 'origin/main');
  withCheckout(base, (checkout) => {
    const records = [];
    for (const fix of sampleCandidates(fixes)) {
      const selected = getPatch(repository, fix.pr);
      const row = { ...fix, applicable: false };
      records.push(row);
      if (!selected) continue;
      const check = spawnSync('git', ['apply', '--reverse', '--check', '-'], {
        cwd: checkout, input: selected.patch, encoding: 'utf8',
      });
      if (check.error || check.signal) throw check.error ?? new Error('Interrupted while checking patch');
      row.applicable = check.status === 0;
      row.paths = selected.paths;
      if (!row.applicable) continue;
      writeFileSync(join(destination, fix.pr + '.patch'), selected.patch);
      console.error('Selected #' + fix.pr, fix.class);
      if (records.filter((record) => record.applicable).length === sampleSize) break;
    }
    writeFileSync(join(destination, 'sample.json'), JSON.stringify({ base, through, records }, null, 2) + '\n');
  });
}

export function buildRunEnv(baseEnv, target) {
  const env = Object.fromEntries(
    Object.entries(baseEnv).filter(([key]) => !key.startsWith('PROPTEST_')),
  );
  env.IFC_PROPERTIES_DEEP = '0';
  env.PROPTEST_DISABLE_FAILURE_PERSISTENCE = '1';
  env.CARGO_BUILD_JOBS = baseEnv.CARGO_BUILD_JOBS ?? '4';
  if (target && target !== propertyTarget) {
    // Baseline suites do not hardcode an RngSeed; pin them without overriding
    // historical_properties's compiled-in Config seed.
    env.PROPTEST_RNG_SEED = defaultSeed;
  }
  return env;
}

function run(command, args, cwd, target) {
  return spawnSync(command, args, {
    cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 600_000,
    env: buildRunEnv(process.env, target),
  });
}

export function parseCargoMessages(output) {
  const messages = [];
  for (const line of output.split('\n')) {
    if (!line.startsWith('{')) continue;
    try {
      messages.push(JSON.parse(line));
    } catch (error) {
      // A timed-out Cargo process can leave a partial line. Remaining complete
      // messages and stderr still provide build diagnostics.
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return messages;
}

export function classifyLibtest(test) {
  const output = ((test.stdout ?? '') + '\n' + (test.stderr ?? '')).trim();
  const summary = /^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed;/m.exec(output);
  const tests = [...output.matchAll(/^test (.+) \.\.\. (ok|FAILED|ignored)$/gm)];
  const failedTests = tests.filter((match) => match[2] === 'FAILED').map((match) => match[1]);
  const testNames = tests.filter((match) => match[2] !== 'ignored').map((match) => match[1]).sort();
  let verdict = 'inconclusive';
  if (!test.error && !test.signal && summary
    && testNames.length === Number(summary[2]) + Number(summary[3])
    && failedTests.length === Number(summary[3])) {
    if (test.status === 0 && summary[1] === 'ok' && testNames.length > 0) verdict = 'passed';
    if (test.status === 101 && summary[1] === 'FAILED' && failedTests.length > 0) verdict = 'caught';
  }
  return { verdict, failedTests, testNames, output };
}

function runTests(checkout, targets) {
  const build = run('cargo', [
    'test', '--locked', '--no-run', '--message-format=json',
    '-p', 'ifc-lite-core', '-p', 'ifc-lite-geometry', ...targets.flatMap((target) => ['--test', target]),
  ], checkout);
  if (build.error && build.error.code !== 'ETIMEDOUT') throw build.error;
  const artifacts = parseCargoMessages(build.stdout ?? '');
  if (build.status !== 0 || build.error || build.signal) {
    const diagnostics = artifacts.filter((entry) => entry.reason === 'compiler-message')
      .map((entry) => entry.message.rendered).join('');
    const failure = build.error?.message ?? (build.signal ? 'Terminated by signal ' + build.signal : '');
    return Object.fromEntries(targets.map((target) => [target, {
      verdict: 'inconclusive', output: [failure, diagnostics, build.stderr ?? ''].filter(Boolean).join('\n').trim(),
    }]));
  }
  const results = {};
  for (const target of targets) {
    const executable = artifacts.find((entry) => entry.reason === 'compiler-artifact'
      && entry.target.name === target && entry.executable)?.executable;
    if (!executable) throw new Error('Cargo did not build ' + target);
    const test = run(executable, [], checkout, target);
    results[target] = classifyLibtest(test);
  }
  return results;
}

function score(sample, destination) {
  const { base, records } = JSON.parse(readFileSync(join(sample, 'sample.json'), 'utf8'));
  const commit = git(root, 'rev-parse', 'HEAD');
  // Two controls share one source tree and one compilation. Verify that the
  // branch still has exactly the base's source and pre-existing witnesses.
  const controlDiff = spawnSync('git', [
    'diff', '--exit-code', '--stat', base, commit, '--', 'Cargo.toml', 'Cargo.lock',
    'rust/core', 'rust/geometry/src', 'rust/geometry/Cargo.toml', 'rust/geometry/tests/csg_property_test.rs',
  ], { cwd: root, encoding: 'utf8' });
  if (controlDiff.error) throw controlDiff.error;
  if (controlDiff.status !== 0) {
    throw new Error(
      'HEAD differs from sample base ' + base + ' in production or baseline files:\n'
      + (controlDiff.stdout || controlDiff.stderr).trim(),
    );
  }
  const results = { base, commit, results: [] };
  withCheckout(commit, (checkout) => {
    const selected = records.filter((row) => row.applicable);
    if (selected.length === 0) throw new Error('The sample has no applicable reverts');
    const controls = runTests(checkout, [propertyTarget, ...Object.values(baselineTarget)]);
    for (const [target, control] of Object.entries(controls)) {
      if (control.verdict !== 'passed') throw new Error('Unmodified control ' + target + ' failed:\n' + control.output);
    }
    for (const record of selected) {
      if (!Number.isSafeInteger(record.pr) || record.pr <= 0) throw new Error('Invalid pull request number');
      if (!record.paths.every(isProductionPath)) throw new Error('Invalid production path');
      const patch = join(sample, record.pr + '.patch');
      const baselines = Object.entries(baselineTarget)
        .filter(([crate]) => record.paths.some((path) => path.startsWith('rust/' + crate + '/')))
        .map(([, target]) => target);
      // Keep baseline support code and all branch witnesses intact.
      const applied = spawnSync('git', ['apply', '--reverse', patch], { cwd: checkout, encoding: 'utf8' });
      if (applied.error) throw applied.error;
      let result;
      try {
        result = applied.status === 0
          ? runTests(checkout, [...baselines, propertyTarget])
          : { [propertyTarget]: { verdict: 'inconclusive', output: applied.stderr.trim() } };
      } finally {
        git(checkout, 'checkout', 'HEAD', '--', ...record.paths);
        if (git(checkout, 'status', '--porcelain', '--untracked-files=no')) {
          throw new Error('The scratch checkout could not be verified as restored');
        }
      }
      results.results.push({ pr: record.pr, ...result });
      writeFileSync(destination, JSON.stringify(results, null, 2) + '\n');
      console.error('Scored #' + record.pr, baselines.map((target) => target + '=' + (result[target]?.verdict ?? 'inconclusive')).join(', '), '->', result[propertyTarget].verdict);
    }
  });
}

const witnessDirectory = 'rust/geometry/tests/historical_properties';
const historicalClasses = new Map([
  ['STEP string encoding', ['strings', 'cache_and_units']],
  ['STEP token boundaries', ['tokens', 'strings']],
  ['Attribute value decoding', ['attributes', 'cache_and_units']],
  ['Schema dispatch and attribute layout', 'schema'],
  ['Project units', ['units', 'cache_and_units']],
  ['Placement composition and coordinate frames', ['mapped', 'placement', 'crs', 'surfaces']],
  ['Profile and surface tessellation', ['solid', 'surfaces']],
  ['Mesh normals and winding', ['solid', 'surfaces', 'cache_and_units']],
  ['Mesh indexing and upload', 'solid'],
  ['Representation traversal', 'mapped'],
  ['Boolean topology and openings', ['solid', 'voids', 'clipping']],
]);

export function readCommittedWitness(repoRoot, commit, gitPath) {
  return execFileSync('git', ['show', commit + ':' + gitPath], {
    cwd: repoRoot, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runHistoricalWitness(checkout, sourceCommit, targetCommit, witness) {
  git(checkout, 'checkout', '--quiet', '--detach', targetCommit);
  const entry = join(checkout, witnessDirectory + '.rs');
  const gitPaths = ['common', witness].map((name) => witnessDirectory + '/' + name + '.rs');
  const targets = gitPaths.map((path) => join(checkout, path));
  if ([entry, ...targets].some((path) => existsSync(path))) {
    return { verdict: 'inconclusive', output: 'Historical tree already contains a witness path' };
  }
  mkdirSync(join(checkout, witnessDirectory), { recursive: true });
  try {
    for (const [index, gitPath] of gitPaths.entries()) {
      writeFileSync(targets[index], readCommittedWitness(root, sourceCommit, gitPath));
    }
    // The per-class entry and witness bytes are identical on both sides.
    writeFileSync(entry, [
      '#[allow(dead_code)]', '#[path = "historical_properties/common.rs"]', 'mod common;',
      '#[allow(unused_imports)]', 'use common::{config, step_file};',
      '#[path = "historical_properties/' + witness + '.rs"]', 'mod ' + witness + ';',
    ].join('\n'));
    return runTests(checkout, [propertyTarget])[propertyTarget];
  } finally {
    for (const path of [entry, ...targets]) rmSync(path, { force: true });
  }
}

export function witnessesFor(record) {
  return [historicalClasses.get(record.class ?? record.classification)].flat().filter(Boolean);
}

function isValidLibtestRun(run) {
  if (!run || !Array.isArray(run.testNames) || run.testNames.length === 0) return false;
  const names = new Set();
  for (const name of run.testNames) {
    if (typeof name !== 'string' || !name.length || names.has(name)) return false;
    names.add(name);
  }
  if (run.verdict === 'passed') {
    return run.failedTests === undefined
      || (Array.isArray(run.failedTests) && run.failedTests.length === 0);
  }
  if (run.verdict === 'caught') {
    return Array.isArray(run.failedTests)
      && run.failedTests.length > 0
      && new Set(run.failedTests).size === run.failedTests.length
      && run.failedTests.every((name) => typeof name === 'string' && names.has(name));
  }
  return false;
}

export function pairVerdict(fixed, before) {
  if (!isValidLibtestRun(fixed) || !isValidLibtestRun(before)
    || JSON.stringify(before.testNames) !== JSON.stringify(fixed.testNames)) {
    return 'inconclusive';
  }
  const fixedFailed = new Set(fixed.failedTests ?? []);
  const fixedPassed = fixed.testNames.filter((name) => !fixedFailed.has(name));
  if (!fixedPassed.length) return 'inconclusive';
  const beforeFailed = new Set(before.failedTests ?? []);
  return fixedPassed.some((name) => beforeFailed.has(name)) ? 'caught' : 'passed';
}

function scorePairs(input, destination) {
  const { control, records } = JSON.parse(readFileSync(input, 'utf8'));
  const sha = /^[a-f0-9]{40}$/;
  if (!sha.test(control) || !Array.isArray(records)) throw new Error('Invalid historical cohort');
  const commit = git(root, 'rev-parse', 'HEAD');
  const results = { control, commit, results: [] };
  const seen = new Set();
  withCheckout(commit, (checkout) => {
    for (const record of records) {
      const { pr, landed, parent } = record;
      if (!Number.isSafeInteger(pr) || pr <= 0 || seen.has(pr) || !sha.test(landed) || !sha.test(parent)) {
        throw new Error('Invalid or duplicate historical pair');
      }
      seen.add(pr);
      const witnesses = witnessesFor(record);
      const row = { ...record, witnesses: {}, verdict: 'inconclusive' };
      results.results.push(row);
      try {
        if (!witnesses.length) {
          row.reason = 'No corresponding property module';
        } else if (git(checkout, 'rev-parse', landed + '^1') !== parent) {
          row.reason = 'Declared parent does not match landed first parent';
        } else {
          git(checkout, 'merge-base', '--is-ancestor', landed, control);
          for (const witness of witnesses) {
            const fixed = runHistoricalWitness(checkout, commit, landed, witness);
            const hasFixedPass = isValidLibtestRun(fixed)
              && fixed.testNames.length > (fixed.failedTests?.length ?? 0);
            const before = hasFixedPass ? runHistoricalWitness(checkout, commit, parent, witness) : undefined;
            const verdict = pairVerdict(fixed, before);
            const fixedFailed = new Set(fixed.failedTests ?? []);
            const beforeFailed = new Set(before?.failedTests ?? []);
            const caughtTests = verdict === 'caught'
              ? fixed.testNames.filter((name) => !fixedFailed.has(name) && beforeFailed.has(name))
              : [];
            row.witnesses[witness] = { fixed, before, verdict, caughtTests };
          }
          const verdicts = Object.values(row.witnesses).map((entry) => entry.verdict);
          if (verdicts.includes('caught')) row.verdict = 'caught';
          else if (verdicts.every((verdict) => verdict === 'passed')) row.verdict = 'passed';
        }
      } catch (error) {
        row.reason = String(error.message);
      }
      writeFileSync(destination, JSON.stringify(results, null, 2) + '\n');
      console.error('Historical pair #' + pr, row.verdict);
      if (results.results.filter((row) => row.verdict !== 'inconclusive').length === sampleSize) break;
    }
  });
}

if (isMainEntry(import.meta.url)) {
  const [command, input, output, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length || !['prepare', 'score', 'pairs'].includes(command)) {
    throw new Error('usage: replay.mjs prepare INVENTORY SAMPLE_DIR | score SAMPLE_DIR RESULTS | pairs COHORT RESULTS');
  }
  if (command === 'prepare') prepare(resolve(input), resolve(output));
  else if (command === 'score') score(resolve(input), resolve(output));
  else scorePairs(resolve(input), resolve(output));
}
