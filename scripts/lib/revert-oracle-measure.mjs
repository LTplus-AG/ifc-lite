/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The measurement sequence of the revert oracle: baseline, revert, re-run.
 * Moved out of `check-test-revert-oracle.mjs`, which sits at its module-size
 * budget, when #6267 added the browser observer.
 *
 * Browser plans are the expensive ones (a viewer build and a real browser per
 * side), so they run ONLY when the cheap runners produced no witness and no
 * changed test that already fails unreverted; either one settles the verdict. That
 * decision needs the cheap reverted results, which exist only after the
 * revert, so the browser sequence is: reverted run while production is still
 * reverted, then a verified restore, then the baseline on the restored tree,
 * then a check that the baseline build left the tree clean. Each side builds
 * from the tree it is on, so the order does not change what either measures.
 */

import { existsSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { runPlan } from './revert-oracle-run-plan.mjs';
import { runBrowserPlan } from './revert-oracle-browser-run.mjs';
import { buildExecutionLedger, ledgerVerdict } from './revert-oracle-ledger.mjs';
import { ASSERTION_FAILURE } from './revert-oracle-runner-output.mjs';
import { OBSERVED } from './revert-oracle.mjs';
import { ownFailures } from './revert-oracle-failed-tests.mjs';
import { snapshotWorkspaceGraph, syncRevertedWorkspaceDist } from './revert-oracle-workspace-dist.mjs';

const safeReal = (p) => (existsSync(p) ? realpathSync(p) : resolve(p));

/**
 * A red result when a transitive dependency is stale (`build-failed` or
 * `unassessable`) is sound ONLY if V8 execution coverage proves the run loaded
 * zero files from any stale package (B2/R1). For vitest/browser/typecheck
 * (whose executionFiles do not list loaded dependencies) or any run that
 * touched a stale package, fail safe to the build failure or capability gap.
 */
function provenFreeOfStaleDeps(plan, baseline, reverted, staleDirs) {
  if (plan.runner?.family !== 'node-test') return false;
  if (reverted?.kind !== ASSERTION_FAILURE || reverted.attributed !== true) return false;
  if (!Array.isArray(reverted.executionFiles) || reverted.executionFiles.length === 0) return false;
  for (const file of [...(baseline?.executionFiles ?? []), ...reverted.executionFiles]) {
    const realFile = safeReal(file);
    for (const dir of staleDirs) {
      if (realFile === dir || realFile.startsWith(dir + sep)) return false;
    }
  }
  return true;
}

/**
 * Filter reverted results for plans with stale unbuilt dependencies (B2/R1):
 * trust a red result only when proven free of stale packages; otherwise report
 * the build failure (`REVERT-BROKE-BUILD`) or capability gap (`INCONCLUSIVE`).
 */
function applyStaleDistResults(plans, baselines, revertedRuns, distSync, extraGaps) {
  const keptPlans = [];
  const keptBaselines = [];
  const keptReverted = [];
  for (let i = 0; i < plans.length; i += 1) {
    const plan = plans[i];
    const reverted = revertedRuns[i];
    const buildFail = distSync.buildFailures.get(plan);
    const gap = distSync.unassessableGaps.get(plan);
    if ((buildFail || gap) && baselines[i]?.kind === 'pass') {
      const staleDirs = distSync.staleDirs.get(plan) ?? [];
      if (!provenFreeOfStaleDeps(plan, baselines[i], reverted, staleDirs)) {
        if (buildFail) {
          keptPlans.push(plan);
          keptBaselines.push(baselines[i]);
          keptReverted.push(buildFail);
          continue;
        }
        if (gap) {
          extraGaps.push(gap);
          continue;
        }
      }
    }
    keptPlans.push(plan);
    keptBaselines.push(baselines[i]);
    keptReverted.push(reverted);
  }
  return { plans: keptPlans, baselineResults: keptBaselines, revertedResults: keptReverted };
}

/**
 * @param {{ plans: object[], root: string, revert: () => void, restore: () => void, assertClean: () => void, revertedPaths?: string[], onRestore?: (fn: () => boolean) => void, log?: Function }} args
 *   `revert` reverse-applies production, `restore` forward-applies it and
 *   verifies the tree; both abort the process on failure.
 * @returns {{ plans: object[], baselineResults: object[], revertedResults: object[], deferred: object[], extraGaps: object[] }}
 */
export function measure({ plans, root, revert, restore, assertClean, timeoutMs, verifyRestored = false, revertedPaths = [], onRestore, log = console.log }) {
  const cheap = plans.filter((plan) => !plan.browser);
  const browser = plans.filter((plan) => plan.browser);

  log('\n[1/3] baseline: running the branch\'s own tests, unmodified');
  if (cheap.length === 0) log('  (no node/cargo/pytest/typecheck plan; only the browser observer below can witness)');
  const rawCheapBaseline = cheap.map((plan) => runPlan(plan, root, 'baseline', log, timeoutMs));
  const allBaselinesPassed = rawCheapBaseline.length > 0 && rawCheapBaseline.every(
    (run) => run?.kind === 'pass' && run.attributed === true
      && run.rawExitCode === 0 && run.signal === null
      && Number.isInteger(run.total) && run.total > 0,
  );
  const baselineByPlan = new Map(cheap.map((plan, i) => [plan, rawCheapBaseline[i]]));
  const preSnapshot = revertedPaths.length > 0 ? snapshotWorkspaceGraph(root) : null;
  log('\n[2/3] reverting the production change');
  revert();
  const distSync = syncRevertedWorkspaceDist({ root, plans, revertedPaths, preSnapshot, baselineByPlan, timeoutMs, onRestore, log });
  log('\n[3/3] re-running the same tests with production reverted');
  const ranCheap = [];
  const ranCheapBaseline = [];
  const rawCheapReverted = [];
  let skippedCheap = [];
  for (let i = 0; i < cheap.length; i += 1) {
    const plan = cheap[i];
    const baseline = rawCheapBaseline[i];
    const reverted = runPlan(plan, root, 'reverted', log, timeoutMs);
    ranCheap.push(plan);
    ranCheapBaseline.push(baseline);
    rawCheapReverted.push(reverted);
    if (!verifyRestored && allBaselinesPassed && i + 1 < cheap.length) {
      const candidate = applyStaleDistResults([plan], [baseline], [reverted], distSync, []);
      if (candidate.plans.length > 0 && ledgerVerdict(buildExecutionLedger({
        plans: candidate.plans,
        baselineResults: candidate.baselineResults,
        revertedResults: candidate.revertedResults,
      })).verdict === OBSERVED) {
        skippedCheap = cheap.slice(i + 1);
        log(`\n[3/3] short-circuit: ${plan.file} already observed the revert; skipping ${skippedCheap.length} remaining reverted plan(s) to bound CI time`);
        break;
      }
    }
  }
  const extraGaps = [];
  const filteredCheap = applyStaleDistResults(ranCheap, ranCheapBaseline, rawCheapReverted, distSync, extraGaps);

  function finishRestored(results) {
    restore();
    if (verifyRestored) {
      log('\n[restored] proving witnesses green after mutation');
      const restored = cheap.map((plan) => runPlan(plan, root, 'restored', log, timeoutMs));
      assertClean();
      if (restored.some((run) => run.kind !== 'pass' || !run.attributed || run.rawExitCode !== 0)) {
        throw new Error('restored witness is not green and attributable');
      }
    }
    if (results.some((run) => run.kind === 'timeout')) {
      throw new Error('test hangs under mutation: likely leaked handle/timer');
    }
  }
  const witnessed = filteredCheap.plans.length > 0 && ledgerVerdict(buildExecutionLedger({
    plans: filteredCheap.plans,
    baselineResults: filteredCheap.baselineResults,
    revertedResults: filteredCheap.revertedResults,
  })).verdict === OBSERVED;
  const alreadyRed = cheap.some((plan, i) => ownFailures(plan, rawCheapBaseline[i]));
  if (browser.length === 0 || witnessed || alreadyRed) {
    if (verifyRestored || rawCheapReverted.some((run) => run.kind === 'timeout')) finishRestored(rawCheapReverted);
    if (browser.length) log(`\n[browser] not run: a changed non-browser test already ${alreadyRed ? 'fails before the revert' : 'observed the revert'}; ${browser.length} Playwright spec(s) skipped to bound CI time`);
    return { ...filteredCheap, deferred: [...skippedCheap, ...browser], extraGaps };
  }

  log('\n[browser 1/2] reverted: building the viewer and running the changed Playwright spec(s) with production still reverted');
  const rawBrowserReverted = browser.map((plan) => runBrowserPlan(plan, root, 'reverted', log, timeoutMs));
  log('\n[browser 2/2] baseline: restoring production, rebuilding, and running the same spec(s)');
  restore();
  const rawBrowserBaseline = browser.map((plan) => runBrowserPlan(plan, root, 'baseline', log, timeoutMs));
  assertClean();
  const filteredBrowser = applyStaleDistResults(browser, rawBrowserBaseline, rawBrowserReverted, distSync, extraGaps);
  if (verifyRestored) {
    finishRestored([...rawCheapReverted, ...rawBrowserReverted]);
    if (rawBrowserBaseline.some((run) => run.kind !== 'pass' || !run.attributed || run.rawExitCode !== 0)) {
      throw new Error('restored browser witness is not green and attributable');
    }
  }
  return {
    plans: [...filteredCheap.plans, ...filteredBrowser.plans],
    baselineResults: [...filteredCheap.baselineResults, ...filteredBrowser.baselineResults],
    revertedResults: [...filteredCheap.revertedResults, ...filteredBrowser.revertedResults],
    deferred: [],
    extraGaps,
  };
}
