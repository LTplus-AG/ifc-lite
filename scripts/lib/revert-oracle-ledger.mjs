/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ASSERTION_FAILURE, LOAD_FAILURE, PASS } from './revert-oracle-runner-output.mjs';
import {
  BASELINE_BROKEN,
  REVERT_BROKE_BUILD,
  SURGICAL_ADVICE,
  OBSERVED,
  UNOBSERVED,
  INCONCLUSIVE,
} from './revert-oracle.mjs';
import { failingBaseline, ownFailures } from './revert-oracle-failed-tests.mjs';

const completePass = (run) => run?.kind === PASS && run.attributed === true
  && run.exitCode === 0 && run.signal === null && Number.isInteger(run.total) && run.total > 0;
const assertionWitness = (baseline, reverted) =>
  completePass(baseline) &&
  reverted?.kind === ASSERTION_FAILURE &&
  reverted.attributed === true &&
  Number.isInteger(reverted.exitCode) && reverted.exitCode !== 0 && reverted.signal === null &&
  Number.isInteger(reverted.total) &&
  reverted.total >= baseline.total &&
  Number.isInteger(reverted.failed) &&
  reverted.failed > 0;

/** Convert planning failures into ledger gaps without abandoning valid runs. */
export function partitionRunnablePlans(plans, unassigned = []) {
  const gaps = unassigned.map((gap) => typeof gap === 'string'
    ? { file: gap, reason: 'could not find an owning package' }
    : gap);
  for (const plan of plans.filter((candidate) => !candidate.runner)) {
    gaps.push({ file: plan.file, reason: `no runner derived; scripts.test = ${JSON.stringify(plan.script)}` });
  }
  return { runnable: plans.filter((plan) => plan.runner), gaps };
}

/** Join the baseline and reverted measurements to the exact changed file/run. */
export function buildExecutionLedger({ plans, gaps = [], support = [], deferred = [], baselineResults, revertedResults }) {
  const measurement = (run, plan, own = ownFailures(plan, run)) => run ? {
    kind: run.kind,
    passed: run.passed ?? null,
    failed: run.failed ?? null,
    total: run.total ?? null,
    exitCode: run.rawExitCode ?? null,
    signal: run.signal ?? null,
    toolchain: run.toolchain ?? null,
    attributed: run.attributed === true,
    files: run.attributed === true ? [plan.file] : [],
    testIdentities: [...new Set(run.identities ?? [])],
    // The changed file's own failures; another file's never count against it.
    failsOwnFile: own !== null,
    failedTests: own ?? [],
    evidence: run.evidence ?? [],
  } : null;
  const entries = plans.map((plan, index) => ({
    file: plan.file,
    role: 'executable',
    runKey: plan.key,
    adapter: plan.adapter ?? (plan.typecheck ? 'typescript' : null),
    runner: plan.runner ? {
      family: plan.runner.family,
      command: [plan.runner.bin, ...plan.runner.args],
    } : null,
    features: plan.features ?? [],
    attribution: plan.typecheck ? 'compiler-program-membership' : plan.browser ? 'playwright-report-file' : plan.moduleFilter ? 'cargo-module-filter' : plan.crate ? 'cargo-integration-target' : plan.runner?.family === 'python' ? 'pytest-exact-file' : 'runtime-v8-file',
    baseline: measurement(baselineResults[index], plan),
    reverted: measurement(revertedResults[index], plan),
  }));
  for (const gap of gaps) entries.push({ file: gap.file, role: 'capability-gap', reason: gap.reason });
  for (const file of support) entries.push({ file, role: 'support', reason: 'test support/fixture; executed through an entrypoint, not independently attributable' });
  // #6267 / #15376: a browser spec or remaining reverted plan not run because
  // an earlier changed test already observed the revert, or already fails
  // without one, so no further run can change the verdict.
  const settledBy = plans.some((plan, index) => ownFailures(plan, baselineResults[index])) ? 'fails before the revert' : 'observed the revert';
  for (const plan of deferred) entries.push({
    file: plan.file,
    role: 'deferred',
    ...(plan.browser ? {} : { runKey: plan.key, features: plan.features ?? [] }),
    reason: plan.browser
      ? `Playwright spec not run: another changed test already ${settledBy}`
      : `reverted run skipped: another changed test already ${settledBy}`,
  });
  return entries;
}

/**
 * Judge exact-file evidence asymmetrically: one valid witness is sufficient
 * unless a changed test fails an assertion on the unreverted branch, while
 * UNOBSERVED requires complete pass/pass evidence for every executable.
 */
export function ledgerVerdict(ledger) {
  const runs = ledger.filter((entry) => entry.role === 'executable');
  const failing = failingBaseline(runs);
  if (failing) return { verdict: BASELINE_BROKEN, exitCode: 3, ...failing };

  const witness = runs.find((entry) => assertionWitness(entry.baseline, entry.reverted));
  if (witness) {
    return {
      verdict: OBSERVED,
      exitCode: 0,
      reason: `reverting production turned an assertion RED in ${witness.file}; that file has a green, attributable baseline.`,
      witness: { file: witness.file, runKey: witness.runKey },
    };
  }

  const broken = runs.find((entry) => entry.baseline && !completePass(entry.baseline));
  if (broken) {
    return {
      verdict: BASELINE_BROKEN,
      exitCode: 3,
      reason: `${broken.file} has no green attributable baseline (${broken.baseline.kind}${broken.baseline.evidence?.[0] ? `: ${broken.baseline.evidence[0]}` : ''}).`,
    };
  }

  const capabilityGap = ledger.find((entry) => entry.role === 'capability-gap');
  // A green baseline that stops compiling or loading once production is
  // reverted ran no assertion. That is a fact about this branch's revert (a
  // removed fn or changed signature its tests call), not an attribution gap,
  // so it gets its own blocking verdict naming the error (#4700).
  const unbuilt = !capabilityGap && runs.find((entry) => entry.reverted?.kind === LOAD_FAILURE);
  if (unbuilt) {
    return {
      verdict: REVERT_BROKE_BUILD,
      exitCode: 3,
      reason: `reverting production left ${unbuilt.file} unable to compile or load, so no assertion ran (${unbuilt.reverted.evidence?.[0] ?? 'load error'}).`,
      advice: SURGICAL_ADVICE,
    };
  }

  const gap = capabilityGap ??
    runs.find((entry) => !completePass(entry.baseline) || !completePass(entry.reverted));
  if (gap) {
    const detail = gap.reason ?? `${gap.file} produced incomplete reverted evidence (${gap.reverted?.kind ?? 'missing'}).`;
    return { verdict: INCONCLUSIVE, exitCode: 3, reason: `the oracle has an attribution gap: ${detail}` };
  }

  if (runs.length === 0) {
    return { verdict: INCONCLUSIVE, exitCode: 3, reason: 'no changed executable test file was measured.' };
  }
  const changedCollection = runs.find((entry) => entry.baseline.total !== entry.reverted.total
    || (entry.baseline.testIdentities.length > 0 && entry.reverted.testIdentities.length > 0
      && JSON.stringify(entry.baseline.testIdentities) !== JSON.stringify(entry.reverted.testIdentities)));
  if (changedCollection) {
    return {
      verdict: INCONCLUSIVE,
      exitCode: 3,
      reason: `${changedCollection.file} did not execute the same test collection before and after the revert.`,
    };
  }
  return {
    verdict: UNOBSERVED,
    exitCode: 1,
    reason: `all ${new Set(runs.map((entry) => entry.file)).size} changed executable test file(s) passed before and after the revert.`,
  };
}
