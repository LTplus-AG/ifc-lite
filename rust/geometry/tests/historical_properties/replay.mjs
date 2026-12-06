// SPDX-License-Identifier: MPL-2.0
/**
 * Select and score actual reverse patches against a clean control and a disposable checkout.
 *
 * 1. node rust/geometry/tests/historical_properties/inventory.mjs 2026-12-06 > /tmp/inventory.json
 * 2. node rust/geometry/tests/historical_properties/replay.mjs prepare /tmp/inventory.json /tmp/sample
 * 3. node rust/geometry/tests/historical_properties/replay.mjs score /tmp/sample /tmp/results.json
 *
 * For source that has drifted, run `pairs COHORT RESULTS` instead. COHORT
 * contains `control` (main SHA) and ordered `records` with pr, landed and
 * parent. The scratch repository needs those commits locally. Both sides
 * run the same Rust witness files from the branch. Report this score beside
 * current-tip reverts because the source trees and controls differ.
 *
 * Prepare uses GitHub authentication. Score uses the local Rust toolchain and
 * should run within the normal build reservation. Keep the sample directory
 * outside the checkout. Both phases use disposable source checkouts.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const sourcePath = /^rust\/(?:core|geometry)\/src\/[a-zA-Z0-9_/-]+\.rs$/;
const testPath = /(?:^|\/)(?:tests?\.rs|tests?\/|generated\/)|_tests?\.rs$/;
const isProductionPath = (path) => sourcePath.test(path) && !testPath.test(path);
const propertyTarget = 'historical_properties';
const baselineTarget = { core: 'fuzz_regressions', geometry: 'csg_property_test' };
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

function run(command, args, cwd) {
  return spawnSync(command, args, {
    cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 600_000,
    env: {
      ...process.env, IFC_PROPERTIES_DEEP: '0', PROPTEST_RNG_SEED: '332983043',
      PROPTEST_DISABLE_FAILURE_PERSISTENCE: '1',
      CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? '4',
    },
  });
}

function runTests(checkout, targets) {
  const build = run('cargo', [
    'test', '--locked', '--no-run', '--message-format=json',
    '-p', 'ifc-lite-core', '-p', 'ifc-lite-geometry', ...targets.flatMap((target) => ['--test', target]),
  ], checkout);
  if (build.error && build.error.code !== 'ETIMEDOUT') throw build.error;
  const artifacts = (build.stdout ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  if (build.status !== 0) {
    const diagnostics = artifacts.filter((entry) => entry.reason === 'compiler-message')
      .map((entry) => entry.message.rendered).join('');
    return Object.fromEntries(targets.map((target) => [target, {
      verdict: 'inconclusive', output: (diagnostics + '\n' + (build.stderr ?? '')).trim(),
    }]));
  }
  const results = {};
  for (const target of targets) {
    const executable = artifacts.find((entry) => entry.reason === 'compiler-artifact'
      && entry.target.name === target && entry.executable)?.executable;
    if (!executable) throw new Error('Cargo did not build ' + target);
    const test = run(executable, [], checkout);
    const output = ((test.stdout ?? '') + '\n' + (test.stderr ?? '')).trim();
    const summary = /^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed;/m.exec(output);
    const verdict = test.status === 0 && summary?.[1] === 'ok' && Number(summary[2]) > 0
      ? 'passed'
      : summary?.[1] === 'FAILED' && Number(summary[3]) > 0 && /Test failed:|assertion failed|assertion `left == right` failed/.test(output)
        ? 'caught'
        : 'inconclusive';
    const tests = [...output.matchAll(/^test (.+) \.\.\. (ok|FAILED|ignored)$/gm)];
    const failedTests = tests.filter((match) => match[2] === 'FAILED').map((match) => match[1]);
    const testNames = tests.filter((match) => match[2] !== 'ignored').map((match) => match[1]).sort();
    results[target] = { verdict, failedTests, testNames, output };
  }
  return results;
}

function score(sample, destination) {
  const { base, records } = JSON.parse(readFileSync(join(sample, 'sample.json'), 'utf8'));
  const commit = git(root, 'rev-parse', 'HEAD');
  // Two controls share one source tree and one compilation. Verify that the
  // branch still has exactly the base's source and pre-existing witnesses.
  git(root, 'diff', '--exit-code', base, commit, '--', 'Cargo.toml', 'Cargo.lock',
    'rust/core', 'rust/geometry/src', 'rust/geometry/Cargo.toml', 'rust/geometry/tests/csg_property_test.rs');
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
      const baseline = record.paths.some((path) => path.startsWith('rust/core/')) ? baselineTarget.core : baselineTarget.geometry;
      // Keep baseline support code and all branch witnesses intact.
      const applied = spawnSync('git', ['apply', '--reverse', patch], { cwd: checkout, encoding: 'utf8' });
      if (applied.error) throw applied.error;
      let result;
      try {
        result = applied.status === 0
          ? runTests(checkout, [baseline, propertyTarget])
          : { [propertyTarget]: { verdict: 'inconclusive', output: applied.stderr.trim() } };
      } finally {
        git(checkout, 'checkout', 'HEAD', '--', ...record.paths);
        if (git(checkout, 'status', '--porcelain', '--untracked-files=no')) {
          throw new Error('The scratch checkout could not be verified as restored');
        }
      }
      results.results.push({ pr: record.pr, ...result });
      writeFileSync(destination, JSON.stringify(results, null, 2) + '\n');
      console.error('Scored #' + record.pr, result[baseline]?.verdict ?? 'inconclusive', '->', result[propertyTarget].verdict);
    }
  });
}

const witnessDirectory = 'rust/geometry/tests/historical_properties';
const historicalClasses = new Map([
  ['STEP string encoding', 'strings'],
  ['STEP token boundaries', 'tokens'],
  ['Attribute value decoding', 'attributes'],
  ['Schema dispatch and attribute layout', 'schema'],
  ['Project units', 'units'],
  ['Placement composition and coordinate frames', 'mapped'],
  ['Profile and surface tessellation', 'solid'],
  ['Mesh normals and winding', 'solid'],
  ['Mesh indexing and upload', 'solid'],
  ['Representation traversal', 'mapped'],
  ['Boolean topology and openings', 'solid'],
]);

function runHistoricalWitness(checkout, commit, witness) {
  git(checkout, 'checkout', '--quiet', '--detach', commit);
  const entry = join(checkout, witnessDirectory + '.rs');
  const paths = ['common', witness].map((name) => join(witnessDirectory, name + '.rs'));
  const targets = paths.map((path) => join(checkout, path));
  if ([entry, ...targets].some((path) => existsSync(path))) {
    return { verdict: 'inconclusive', output: 'Historical tree already contains a witness path' };
  }
  mkdirSync(join(checkout, witnessDirectory), { recursive: true });
  try {
    for (const [index, path] of paths.entries()) copyFileSync(join(root, path), targets[index]);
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
      const witness = historicalClasses.get(record.classification);
      const row = { ...record, witness, verdict: 'inconclusive' };
      results.results.push(row);
      try {
        if (!witness) {
          row.reason = 'No corresponding property module';
        } else if (git(checkout, 'rev-parse', landed + '^1') !== parent) {
          row.reason = 'Declared parent does not match landed first parent';
        } else {
          git(checkout, 'merge-base', '--is-ancestor', landed, control);
          row.fixed = runHistoricalWitness(checkout, landed, witness);
          if (row.fixed.verdict === 'passed') {
            row.before = runHistoricalWitness(checkout, parent, witness);
            if (row.fixed.testNames.length > 0
              && JSON.stringify(row.before.testNames) === JSON.stringify(row.fixed.testNames)) {
              if (row.before.verdict === 'passed') row.verdict = 'passed';
              if (row.before.verdict === 'caught' && row.before.failedTests.length > 0) row.verdict = 'caught';
            }
          } else {
            row.reason = 'Fixed-side control did not pass';
          }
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

const [command, input, output, ...extra] = process.argv.slice(2);
if (!input || !output || extra.length || !['prepare', 'score', 'pairs'].includes(command)) {
  throw new Error('usage: replay.mjs prepare INVENTORY SAMPLE_DIR | score SAMPLE_DIR RESULTS | pairs COHORT RESULTS');
}
if (command === 'prepare') prepare(resolve(input), resolve(output));
else if (command === 'score') score(resolve(input), resolve(output));
else scorePairs(resolve(input), resolve(output));
