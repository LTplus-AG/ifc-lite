/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Select and score TypeScript reverse patches in a disposable scratch checkout.
 *
 * 1. node scripts/test/historical-properties-ts-replay.mjs prepare /tmp/ts-sample [limit]
 * 2. node scripts/test/historical-properties-ts-replay.mjs score /tmp/ts-sample /tmp/ts-results.json
 *
 * Uses local git history on origin/main and inventory.mjs classification.
 * Never mutates the active worktree or runs git stash; copies package
 * node_modules with verbatim symlinks and builds dependency dist/ artifacts
 * from the scored revision inside a disposable shared clone.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify } from '../../rust/geometry/tests/historical_properties/inventory.mjs';
import { isMainEntry } from '../lib/is-main-entry.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const tsSourcePath = /^packages\/(encoding|parser|data|export|ifcx)\/src\/[a-zA-Z0-9_./-]+\.ts$/;
const tsTestOrGen = /(?:^|\/)(?:__fixtures__|generated)\/|\.(?:test|spec)\.ts$/;
export const isTsProductionPath = (path) =>
  tsSourcePath.test(path) && !path.includes('..') && !tsTestOrGen.test(path);

const tsAreas = new Set(['parser', 'export', 'ifcx']);
const defaultLimit = 40;
const vitestPackages = new Set(['encoding', 'parser', 'export']);
// Topological order for runtime dependencies of encoding, ifcx, parser, and export.
const buildDepOrder = [
  'timing-ladder', 'wasm-lifecycle', 'regex-guard', 'load-trace',
  'encoding', 'data', 'geo', 'mutations', 'codegen', 'pointcloud', 'ifcx', 'parser', 'geometry',
];
const rebuildableDeps = new Set(['encoding', 'data', 'ifcx', 'parser']);
const safeRecordId = /^[0-9a-zA-Z_-]+$/;
const tapFileFailureName = /\.(?:[cm]?[jt]s)$/i;

const gitRaw = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
});
const git = (cwd, ...args) => gitRaw(cwd, ...args).trim();
const inconclusiveResult = (passed = 0, failed = 0, failedTests = [], testNames = []) => ({
  verdict: 'inconclusive', passed, failed, failedTests, testNames,
});
const tailOutput = (res) => ((res.stdout ?? '') + '\n' + (res.stderr ?? '')).slice(-2000).trim();

export function extractPrNumber(title) {
  const matches = [...title.matchAll(/\(#(\d+)\)/g)];
  return matches.length ? Number(matches[matches.length - 1][1]) : 0;
}

export function targetPackagesForPaths(paths) {
  const pkgs = new Set();
  for (const path of paths) {
    const pkg = /^packages\/([^/]+)\//.exec(path)?.[1];
    if (pkg === 'data') { pkgs.add('parser'); pkgs.add('export'); }
    else if (pkg && ['encoding', 'parser', 'export', 'ifcx'].includes(pkg)) pkgs.add(pkg);
  }
  return [...pkgs].sort();
}

export function stratifyRecords(records) {
  const strata = new Map();
  for (const rec of records) {
    const key = rec.pkgs.join('+') + '::' + rec.class;
    if (!strata.has(key)) strata.set(key, []);
    strata.get(key).push(rec);
  }
  const maxLen = Math.max(0, ...[...strata.values()].map((list) => list.length));
  const ordered = [];
  for (let i = 0; i < maxLen; i++) {
    for (const list of strata.values()) if (list[i]) ordered.push(list[i]);
  }
  return ordered;
}

export const buildTsRunEnv = (baseEnv) => ({
  ...baseEnv, IFC_PROPERTIES_DEEP: '0', CI: 'true', NODE_ENV: 'test',
});

export function classifyVitestJson(run, jsonText) {
  if (run.error || run.signal) return inconclusiveResult();
  let report;
  try { report = JSON.parse(jsonText); } catch { return inconclusiveResult(); }
  const results = Array.isArray(report?.testResults) ? report.testResults : [];
  const testNames = [];
  const failedTests = [];
  let passed = 0;
  let failed = 0;
  for (const file of results) {
    const assertions = Array.isArray(file.assertionResults) ? file.assertionResults : [];
    if (file.status === 'failed' && assertions.length === 0) return inconclusiveResult();
    for (const item of assertions) {
      const name = item.fullName ?? item.title ?? '';
      if (item.status === 'passed') { passed++; testNames.push(name); }
      else if (item.status === 'failed') { failed++; testNames.push(name); failedTests.push(name); }
    }
  }
  if (testNames.length === 0) return inconclusiveResult();
  if (run.status === 0 && failed === 0) {
    return { verdict: 'passed', passed, failed, failedTests, testNames: testNames.sort() };
  }
  if (run.status !== 0 && failed > 0) {
    return { verdict: 'caught', passed, failed, failedTests, testNames: testNames.sort() };
  }
  return inconclusiveResult(passed, failed, failedTests, testNames.sort());
}

export function classifyNodeTestTap(run) {
  if (run.error || run.signal) return inconclusiveResult();
  const output = (run.stdout ?? '') + '\n' + (run.stderr ?? '');
  const passMatch = /^# pass (\d+)$/m.exec(output);
  const failMatch = /^# fail (\d+)$/m.exec(output);
  const testsMatch = /^# tests (\d+)$/m.exec(output);
  const cancelledMatch = /^# cancelled (\d+)$/m.exec(output);
  if (!passMatch || !failMatch || !testsMatch) return inconclusiveResult();
  const passed = Number(passMatch[1]);
  const failed = Number(failMatch[1]);
  const total = Number(testsMatch[1]);
  const cancelled = cancelledMatch ? Number(cancelledMatch[1]) : 0;
  const failedTests = [...output.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
  const okTests = [...output.matchAll(/^ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
  // File-level import/bootstrap failure emits `not ok 1 - <file.test.ts>` with
  // subprocess exitCode and `error: 'test failed'` before any test runs.
  const isFileBootstrapFail = failedTests.some((name) => tapFileFailureName.test(name))
    || (/^\s*exitCode:\s*[1-9]\d*\s*$/m.test(output) && /^\s*error:\s*'test failed'\s*$/m.test(output));
  if (total === 0 || passed + failed === 0 || cancelled > 0 || isFileBootstrapFail) {
    return inconclusiveResult(passed, failed, failedTests);
  }
  if (run.status === 0 && failed === 0 && passed > 0) {
    return { verdict: 'passed', passed, failed, failedTests: [], testNames: okTests.sort() };
  }
  if (run.status !== 0 && failed > 0 && failedTests.length > 0) {
    return { verdict: 'caught', passed, failed, failedTests, testNames: [...okTests, ...failedTests].sort() };
  }
  return inconclusiveResult(passed, failed, failedTests);
}

export function alignWithControl(run, controlTestNames) {
  if (!run || run.verdict === 'inconclusive') return run;
  if (JSON.stringify(run.testNames) !== JSON.stringify(controlTestNames)) {
    return { ...inconclusiveResult(run.passed, run.failed, run.failedTests, run.testNames), output: run.output };
  }
  return run;
}

function withCheckout(commit, run) {
  const temp = mkdtempSync(join(process.env.IFC_HISTORICAL_SCRATCH ?? tmpdir(), 'ifc-ts-reverts-'));
  const checkout = join(temp, 'checkout');
  try {
    git(temp, 'clone', '--quiet', '--shared', '--no-checkout', root, checkout);
    git(checkout, '-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', commit);
    return run(checkout, temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function rebuildDep(checkout, pkg) {
  const res = spawnSync('pnpm', ['run', 'build'], {
    cwd: join(checkout, 'packages', pkg),
    env: buildTsRunEnv(process.env),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 60_000,
  });
  return res.status === 0 && !res.error && !res.signal;
}

function hydrateCheckout(checkout, temp) {
  const rootNm = join(root, 'node_modules');
  if (!existsSync(rootNm)) throw new Error('Missing node_modules; run pnpm install first');
  symlinkSync(rootNm, join(checkout, 'node_modules'), 'dir');
  for (const pkg of readdirSync(join(root, 'packages'))) {
    const srcNm = join(root, 'packages', pkg, 'node_modules');
    const dstNm = join(checkout, 'packages', pkg, 'node_modules');
    if (existsSync(srcNm) && !existsSync(dstNm)) {
      cpSync(srcNm, dstNm, { recursive: true, verbatimSymlinks: true });
    }
  }
  const wasmPkg = join(root, 'packages', 'wasm', 'pkg');
  if (existsSync(wasmPkg)) cpSync(wasmPkg, join(checkout, 'packages', 'wasm', 'pkg'), { recursive: true });
  // Build every workspace runtime dependency inside the scratch checkout at the
  // scored revision so dist/ provenance comes strictly from HEAD, never stale worktree dist/.
  const backups = join(temp, 'dist-backups');
  mkdirSync(backups, { recursive: true });
  for (const pkg of buildDepOrder) {
    if (!rebuildDep(checkout, pkg)) throw new Error(`Failed to build dependency ${pkg} at scored revision`);
    if (rebuildableDeps.has(pkg)) {
      cpSync(join(checkout, 'packages', pkg, 'dist'), join(backups, pkg), { recursive: true });
    }
  }
  return backups;
}

function findPropertyFiles(checkout, pkg) {
  const dir = join(checkout, 'packages', pkg, 'src');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^historical-properties(?:-[a-z0-9-]+)?\.test\.ts$/.test(name))
    .sort()
    .map((name) => join('src', name));
}

function runPackageProperties(checkout, pkg, temp) {
  const files = findPropertyFiles(checkout, pkg);
  if (files.length === 0) {
    return { ...inconclusiveResult(), output: `No historical-properties test files found for ${pkg}` };
  }
  const cwd = join(checkout, 'packages', pkg);
  const env = buildTsRunEnv(process.env);
  if (vitestPackages.has(pkg)) {
    const reportPath = join(temp, `vitest-${pkg}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
    const vitestBin = join(cwd, 'node_modules', '.bin', 'vitest');
    const res = spawnSync(vitestBin, [
      'run', '--maxWorkers=2', '--no-file-parallelism',
      '--reporter=json', `--outputFile=${reportPath}`, ...files,
    ], { cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120_000 });
    const jsonText = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';
    rmSync(reportPath, { force: true });
    const parsed = classifyVitestJson(res, jsonText);
    const detail = parsed.verdict === 'inconclusive' && jsonText ? '\n' + jsonText.slice(0, 1500) : '';
    return { ...parsed, output: (tailOutput(res) + detail).trim() };
  }
  const tsxBin = existsSync(join(cwd, 'node_modules', '.bin', 'tsx'))
    ? join(cwd, 'node_modules', '.bin', 'tsx')
    : join(checkout, 'node_modules', '.bin', 'tsx');
  const res = spawnSync(tsxBin, ['--test', '--test-reporter=tap', ...files], {
    cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120_000,
  });
  return { ...classifyNodeTestTap(res), output: tailOutput(res) };
}

function prepare(destination, limit = defaultLimit) {
  mkdirSync(destination, { recursive: true });
  const base = git(root, 'rev-parse', 'origin/main');
  const candidates = [];
  for (const line of git(root, 'log', base, '--format=%H\t%s').split('\n')) {
    if (!line) continue;
    const [sha, ...rest] = line.split('\t');
    const title = rest.join('\t');
    const classified = classify(title);
    if (!classified || !tsAreas.has(classified.area)) continue;
    const files = git(root, 'show', '--name-status', '--format=', sha)
      .split('\n').filter(Boolean).map((row) => row.split('\t'));
    const prod = files.filter(([, file]) => isTsProductionPath(file));
    if (!prod.length || prod.some(([status]) => status !== 'M')) continue;
    const paths = prod.map(([, file]) => file);
    const pkgs = [...new Set(paths.map((p) => p.split('/')[1]))].sort();
    candidates.push({ sha, pr: extractPrNumber(title), ...classified, pkgs, paths, title });
  }
  const selected = [];
  const seenIds = new Set();
  withCheckout(base, (checkout) => {
    for (const candidate of stratifyRecords(candidates)) {
      const patch = gitRaw(
        root, 'diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/',
        candidate.sha + '^1', candidate.sha, '--', ...candidate.paths,
      );
      if (!patch.trim()) continue;
      const check = spawnSync('git', ['apply', '--reverse', '--check', '-'], {
        cwd: checkout, input: patch, encoding: 'utf8',
      });
      if (check.error || check.signal) throw check.error ?? new Error('Interrupted checking patch');
      if (check.status !== 0) continue;
      const baseId = candidate.pr > 0 ? String(candidate.pr) : candidate.sha.slice(0, 10);
      const id = seenIds.has(baseId) ? `${baseId}-${candidate.sha.slice(0, 7)}` : baseId;
      seenIds.add(id);
      writeFileSync(join(destination, id + '.patch'), patch);
      selected.push({ id, ...candidate });
      console.error('Selected', id, '[' + candidate.pkgs.join('+') + ' | ' + candidate.class + ']', candidate.title);
      if (selected.length >= limit) break;
    }
  });
  if (selected.length === 0) throw new Error('No reversible TS fixes found against ' + base);
  writeFileSync(join(destination, 'sample.json'), JSON.stringify({ base, records: selected }, null, 2) + '\n');
  console.error('Prepared', selected.length, 'reversible TS fixes in', destination);
}

function score(sampleDir, destination) {
  const { base, records } = JSON.parse(readFileSync(join(sampleDir, 'sample.json'), 'utf8'));
  if (!Array.isArray(records) || records.length === 0) throw new Error('Sample contains zero records');
  const commit = git(root, 'rev-parse', 'HEAD');
  const prodDiff = spawnSync('git', [
    'diff', '--exit-code', '--stat', base, commit, '--',
    'packages/encoding/src', 'packages/parser/src', 'packages/data/src',
    'packages/export/src', 'packages/ifcx/src', ':(exclude)**/*.test.ts', ':(exclude)**/*.spec.ts',
  ], { cwd: root, encoding: 'utf8' });
  if (prodDiff.error) throw prodDiff.error;
  if (prodDiff.status !== 0) {
    throw new Error('HEAD differs from base in TS production files:\n' + (prodDiff.stdout || prodDiff.stderr).trim());
  }
  const results = { base, commit, controls: {}, results: [] };
  withCheckout(commit, (checkout, temp) => {
    const backups = hydrateCheckout(checkout, temp);
    const controlNames = {};
    for (const pkg of ['encoding', 'parser', 'export', 'ifcx']) {
      const control = runPackageProperties(checkout, pkg, temp);
      if (control.verdict !== 'passed') {
        throw new Error(`Unmodified control ${pkg} failed:\n${control.output}`);
      }
      controlNames[pkg] = control.testNames;
      results.controls[pkg] = { passed: control.passed };
    }
    for (const record of records) {
      if (!safeRecordId.test(String(record.id ?? ''))) throw new Error('Invalid record id: ' + record.id);
      if (!record.paths.every(isTsProductionPath)) throw new Error('Invalid TS production path');
      const patch = join(sampleDir, record.id + '.patch');
      const applied = spawnSync('git', ['apply', '--reverse', patch], { cwd: checkout, encoding: 'utf8' });
      if (applied.error) throw applied.error;
      const targets = targetPackagesForPaths(record.paths);
      const touchedDeps = record.pkgs.filter(
        (pkg) => rebuildableDeps.has(pkg) && targets.some((target) => target !== pkg),
      );
      const runs = {};
      let verdict = 'inconclusive';
      try {
        if (applied.status === 0 && targets.length > 0 && touchedDeps.every((dep) => rebuildDep(checkout, dep))) {
          for (const pkg of targets) {
            runs[pkg] = alignWithControl(runPackageProperties(checkout, pkg, temp), controlNames[pkg]);
          }
          const verdicts = Object.values(runs).map((r) => r.verdict);
          verdict = verdicts.includes('caught') ? 'caught'
            : verdicts.every((v) => v === 'passed') ? 'passed' : 'inconclusive';
        }
      } finally {
        git(checkout, 'checkout', 'HEAD', '--', ...record.paths);
        for (const dep of touchedDeps) {
          const backup = join(backups, dep);
          const dst = join(checkout, 'packages', dep, 'dist');
          if (existsSync(backup)) {
            rmSync(dst, { recursive: true, force: true });
            cpSync(backup, dst, { recursive: true });
          }
        }
      }
      const caughtTests = Object.entries(runs).flatMap(([pkg, r]) =>
        (r.failedTests ?? []).map((name) => `${pkg} :: ${name}`),
      );
      results.results.push({
        id: record.id, pr: record.pr, sha: record.sha, area: record.area,
        class: record.class, pkgs: record.pkgs, title: record.title, verdict, caughtTests,
      });
      writeFileSync(destination, JSON.stringify(results, null, 2) + '\n');
      console.error(`Scored ${record.id} [${record.pkgs.join('+')}] -> ${verdict}${caughtTests.length ? ' (' + caughtTests[0] + ')' : ''}`);
    }
  });
  const caught = results.results.filter((r) => r.verdict === 'caught').length;
  const inconclusive = results.results.filter((r) => r.verdict === 'inconclusive').length;
  console.error(`Summary: ${caught}/${results.results.length} caught (${inconclusive} inconclusive)`);
}

if (isMainEntry(import.meta.url)) {
  const [command, arg1, arg2, ...extra] = process.argv.slice(2);
  if (command === 'prepare' && arg1 && extra.length === 0) {
    const limit = arg2 ? Number(arg2) : defaultLimit;
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error('limit must be a positive integer');
    prepare(resolve(arg1), limit);
  } else if (command === 'score' && arg1 && arg2 && extra.length === 0) {
    score(resolve(arg1), resolve(arg2));
  } else {
    throw new Error('usage: historical-properties-ts-replay.mjs prepare SAMPLE_DIR [LIMIT] | score SAMPLE_DIR RESULTS_JSON');
  }
}
