/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact workflow-run correlation and polling for `scripts/cloud-run.mjs`.
 *
 * Never falls back to unrelated `runs[0]`; handles `workflow_dispatch` on `main`
 * via exact `display_title` markers (`lane`, `preset`, `ref`, `invocation_id`),
 * handles repeated SHAs via `priorRunIds` + `dispatchedAt`, and bypasses stale
 * cache during wait/cancel correlation.
 */

import { cachedGhApi, redactSecrets } from '../gh-cache.mjs';
import { cloudRunBranchFor, updateLaneRun } from './cloud-run-state.mjs';

export const WORKFLOW_FILE = 'cloud-check.yml';
const CLOCK_SKEW_MS = 10_000;

export function buildDispatchRunMarker({ lane, preset, sha, invocationId }) {
  return `[dispatch lane=${lane} preset=${preset} ref=${sha} id=${invocationId}]`;
}

export function runsEndpointFor(repo, mode, lane) {
  if (mode === 'dispatch') {
    return `repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?event=workflow_dispatch&per_page=30`;
  }
  const branch = cloudRunBranchFor(lane);
  return `repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?branch=${encodeURIComponent(branch)}&event=push&per_page=20`;
}

/** Strictly match a GitHub workflow run to a single invocation (never falls back to unrelated runs[0]). */
export function matchInvocationRun(runs, spec) {
  if (!Array.isArray(runs) || runs.length === 0) return null;
  const prior = new Set(Array.isArray(spec.priorRunIds) ? spec.priorRunIds : []);
  const minCreatedMs = spec.dispatchedAt ? Date.parse(spec.dispatchedAt) - CLOCK_SKEW_MS : null;

  if (spec.mode === 'dispatch') {
    if (!spec.invocationId) return null;
    const marker = buildDispatchRunMarker({
      lane: spec.lane, preset: spec.preset, sha: spec.sha, invocationId: spec.invocationId,
    });
    return runs.find((r) => (
      r && !prior.has(r.id)
      && (!r.event || r.event === 'workflow_dispatch')
      && typeof r.display_title === 'string'
      && r.display_title.includes(marker)
    )) || null;
  }

  const expectedBranch = cloudRunBranchFor(spec.lane);
  return runs.find((r) => {
    if (!r || prior.has(r.id)) return false;
    if (r.event && r.event !== 'push') return false;
    if (r.head_branch && r.head_branch !== expectedBranch) return false;
    if (!spec.sha || String(r.head_sha || '').toLowerCase() !== spec.sha.toLowerCase()) return false;
    if (minCreatedMs !== null && r.created_at) {
      const createdMs = Date.parse(r.created_at);
      if (Number.isFinite(createdMs) && createdMs < minCreatedMs) return false;
    }
    return true;
  }) || null;
}

/** Query the exact `cloud-check.yml` run for a tracked invocation using `gh-cache.mjs`. */
export async function fetchLatestLaneRun(repo, lane, opts = {}) {
  const mode = opts.mode || 'push';
  const ttl = opts.ttl ?? 0;
  const allowStaleOnRateLimit = opts.allowStaleOnRateLimit ?? false;

  if (opts.runId) {
    const res = await cachedGhApi(`repos/${repo}/actions/runs/${opts.runId}`, {
      ttl, cacheDir: opts.cacheDir, apiBase: opts.apiBase, fetchImpl: opts.fetchImpl,
      noAuth: opts.noAuth, allowStaleOnRateLimit,
      allowUntrustedAuthOriginForTests: opts.allowUntrustedAuthOriginForTests,
    });
    const run = JSON.parse(res.body);
    return { run: run && run.id === opts.runId ? run : null, cacheSource: res.source, stale: res.stale, warning: res.warning };
  }

  const res = await cachedGhApi(runsEndpointFor(repo, mode, lane), {
    ttl, cacheDir: opts.cacheDir, apiBase: opts.apiBase, fetchImpl: opts.fetchImpl,
    noAuth: opts.noAuth, allowStaleOnRateLimit,
    allowUntrustedAuthOriginForTests: opts.allowUntrustedAuthOriginForTests,
  });
  const data = JSON.parse(res.body);
  const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  const match = matchInvocationRun(runs, {
    mode, lane, sha: opts.sha, preset: opts.preset,
    invocationId: opts.invocationId, dispatchedAt: opts.dispatchedAt, priorRunIds: opts.priorRunIds,
  });
  return { run: match, cacheSource: res.source, stale: res.stale, warning: res.warning };
}

/** Snapshot existing workflow run IDs before push/dispatch so repeated SHAs never match old runs. */
export async function snapshotPriorRunIds(repo, mode, lane, opts, deps) {
  if (!repo) return [];
  try {
    const res = await cachedGhApi(runsEndpointFor(repo, mode, lane), {
      ttl: 0, cacheDir: opts.cacheDir, apiBase: opts.apiBase, fetchImpl: deps.fetchImpl,
      noAuth: deps.noAuth, allowStaleOnRateLimit: false,
      allowUntrustedAuthOriginForTests: deps.allowUntrustedAuthOriginForTests,
    });
    const data = JSON.parse(res.body);
    return Array.isArray(data.workflow_runs) ? data.workflow_runs.map((r) => r.id).filter(Boolean) : [];
  } catch (err) {
    if (opts.wait) throw new Error(`Unable to snapshot prior runs before dispatch: ${redactSecrets(err.message)}`);
    return [];
  }
}

/** Poll GitHub Actions until the exact correlated invocation completes or times out. */
export async function waitForLaneRun(opts, invocation, repo, deps) {
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + opts.timeoutSec * 1000;
  let trackedRunId = null;
  let lastRun = null;

  while (Date.now() < deadline) {
    const { run, cacheSource } = await fetchLatestLaneRun(repo, opts.lane, {
      mode: invocation.mode,
      runId: trackedRunId,
      sha: invocation.sha,
      preset: invocation.preset,
      invocationId: invocation.invocationId,
      dispatchedAt: invocation.dispatchedAt,
      priorRunIds: invocation.priorRunIds,
      ttl: 0,
      allowStaleOnRateLimit: false,
      cacheDir: opts.cacheDir,
      apiBase: opts.apiBase,
      fetchImpl: deps.fetchImpl,
      noAuth: deps.noAuth,
      allowUntrustedAuthOriginForTests: deps.allowUntrustedAuthOriginForTests,
    });
    if (run) {
      trackedRunId = run.id;
      lastRun = run;
      updateLaneRun(opts.stateFile, opts.lane, {
        runId: run.id,
        status: run.status,
        conclusion: run.conclusion ?? null,
        htmlUrl: run.html_url ?? null,
      }, { expectedInvocationId: invocation.invocationId });
      if (!opts.json) {
        deps.io.out.write(
          `[cloud-run] lane=${opts.lane} id=${invocation.invocationId} run=${run.id} status=${run.status} conclusion=${run.conclusion ?? 'pending'} (${cacheSource})\n`,
        );
      }
      if (run.status === 'completed') return run;
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await sleep(Math.min(opts.pollIntervalSec * 1000, remainingMs));
  }
  throw new Error(
    `Timed out after ${opts.timeoutSec}s waiting for ${invocation.mode} lane=${opts.lane} id=${invocation.invocationId} (last status: ${lastRun?.status ?? 'not-found'})`,
  );
}
