/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pre-handoff rows for two CI gates that only fire on a PR: the revert oracle
 * in changed-tests mode (test.yml `revert-oracle`) and the UI drift ratchet
 * (test.yml `node-guards`). Whether each runs is read off test.yml itself,
 * through the same filter parser check-ci-path-coverage uses, so this cannot
 * drift from what CI decides.
 */
import { unionFilters } from './changes-filters.mjs';
import { jobBlockers, jobDeclarations } from './workflow-job-condition.mjs';
import { gatingFilters, matchesAny, splitJobs } from './ci-path-coverage.mjs';

/**
 * Why CI's `jobId` would NOT run for these changed paths, or null when it
 * would. Include implicit skips through the full prerequisite chain.
 */
export function ciJobSkipReason(workflowText, jobId, paths) {
  const jobs = splitJobs(workflowText);
  const job = jobs.find((entry) => entry.id === jobId);
  if (!job) throw new Error(`test.yml has no ${jobId} job; update scripts/lib/pre-handoff-ci-mirror.mjs`);
  const globs = unionFilters(workflowText);
  const declarations = jobDeclarations(jobs, jobId);
  const blocked = jobBlockers(jobs, declarations, globs, gatingFilters)(jobId);
  const matches = name => paths.some(path => matchesAny(path, globs.get(name)));
  const reason = blocked?.(matches);
  if (!reason) return null;
  const detail = reason.names?.length && !reason.names.some(matches) ? `no changed path matches its ${reason.names.join('/')} filter` : 'condition is false on this PR';
  return `CI's ${jobId} job would not run: ${reason.id} — ${detail}`;
}

/** test.yml node-guards' drift ratchet; it needs no diff, so it runs even when the oracle row cannot be built. */
export const UI_DRIFT = Object.freeze({ name: 'ui-drift', args: ['scripts/check-ui-drift.mjs'] });

/**
 * Gate rows for runGates. `baseMissing` and `production` come from the
 * caller's diff; `prerequisites()` names unavailable local tooling (or null)
 * and is only consulted when the oracle would otherwise run.
 */
export function ciMirrorGates({ base, baseMissing, workflowText, paths, production, oracleArgs, prerequisites }) {
  // The oracle resolves the repo's typescript only to judge TS production (#4472).
  const deps = production.some(({ path }) => /\.[cm]?tsx?$/.test(path)) ? ['typescript'] : [];
  const oracle = { name: 'revert-oracle (CI changed-tests)', deps, args: [
    'scripts/check-test-revert-oracle.mjs', '--base', base, '--ci', '--json', ...oracleArgs,
  ] };
  const uiDrift = { ...UI_DRIFT };
  if (baseMissing) {
    // Without a base there is no diff to classify; the drift ratchet needs none.
    return [{ ...oracle, unavailable: baseMissing }, uiDrift];
  }
  oracle.unavailable = ciJobSkipReason(workflowText, 'revert-oracle', paths)
    ?? (production.length === 0 ? 'the oracle classifies no changed file as production' : null)
    ?? prerequisites();
  uiDrift.unavailable = ciJobSkipReason(workflowText, 'node-guards', paths);
  return [oracle, uiDrift];
}
