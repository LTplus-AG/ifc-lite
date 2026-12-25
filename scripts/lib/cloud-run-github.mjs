/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GitHub Actions backend operations for `scripts/cloud-run.mjs`.
 *
 * Force-pushes commits to `refs/heads/cloud-run/<lane>` (auto-superseding prior runs
 * via `cloud-check.yml` concurrency), dispatches workflow runs, polls via `gh-cache.mjs`
 * (ETag read-through cache), and supports status/cancel/cleanup lifecycle commands.
 */

import { cachedGhApi, redactSecrets, resolveAuthToken, resolveEndpointUrl } from '../gh-cache.mjs';
import {
  buildSupersedeRefspec,
  cloudRunBranchFor,
  cloudRunRefFor,
  loadState,
  parseGitHubRepoFromRemoteUrl,
  recordLaneRun,
  updateLaneRun,
} from './cloud-run-state.mjs';

export const WORKFLOW_FILE = 'cloud-check.yml';

export function resolveCommitSha(rawSha, git) {
  if (/^[0-9a-fA-F]{40}$/.test(rawSha)) return rawSha;
  return git(['rev-parse', '--verify', `${rawSha}^{commit}`]);
}

export function resolveRepo(explicitRepo, remote, git) {
  if (explicitRepo) return explicitRepo;
  try {
    return parseGitHubRepoFromRemoteUrl(git(['remote', 'get-url', remote]));
  } catch (err) {
    return err ? null : null;
  }
}

export function emitResult(opts, payload, textLines, io) {
  io.out.write(opts.json ? JSON.stringify(payload, null, 2) + '\n' : textLines.join('\n') + '\n');
}

async function githubPost(endpoint, body, { apiBase, fetchImpl = globalThis.fetch, token } = {}) {
  const url = resolveEndpointUrl(endpoint, apiBase);
  const resolvedToken = resolveAuthToken({ token });
  const headers = {
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'ifc-lite-cloud-run',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (resolvedToken) headers.Authorization = `Bearer ${resolvedToken}`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const text = redactSecrets(await res.text(), resolvedToken).slice(0, 300);
    throw new Error(`GitHub API POST ${endpoint} failed (${res.status}): ${text}`);
  }
  return res.status;
}

/** Query the latest `cloud-check.yml` run for a lane using ETag-cached `gh-cache.mjs`. */
export async function fetchLatestLaneRun(repo, lane, opts = {}) {
  const branch = cloudRunBranchFor(lane);
  const endpoint = `repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?branch=${encodeURIComponent(branch)}&per_page=5`;
  const res = await cachedGhApi(endpoint, {
    ttl: opts.ttl ?? 10,
    cacheDir: opts.cacheDir,
    apiBase: opts.apiBase,
    fetchImpl: opts.fetchImpl,
    noAuth: opts.noAuth,
  });
  const data = JSON.parse(res.body);
  const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  const match = opts.sha ? runs.find((r) => r.head_sha === opts.sha) || runs[0] : runs[0];
  return { run: match || null, cacheSource: res.source, stale: res.stale, warning: res.warning };
}

async function waitForLaneRun(opts, sha, repo, deps) {
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + opts.timeoutSec * 1000;
  let lastRun = null;
  while (Date.now() < deadline) {
    const { run, cacheSource } = await fetchLatestLaneRun(repo, opts.lane, {
      ttl: opts.pollIntervalSec < 1 ? 0 : Math.min(opts.pollIntervalSec * 0.8, 15),
      cacheDir: opts.cacheDir,
      apiBase: opts.apiBase,
      fetchImpl: deps.fetchImpl,
      noAuth: deps.noAuth,
      sha,
    });
    if (run) {
      lastRun = run;
      updateLaneRun(opts.stateFile, opts.lane, {
        runId: run.id,
        status: run.status,
        conclusion: run.conclusion ?? null,
        htmlUrl: run.html_url ?? null,
      });
      if (!opts.json) {
        deps.io.out.write(
          `[cloud-run] lane=${opts.lane} run=${run.id} status=${run.status} conclusion=${run.conclusion ?? 'pending'} (${cacheSource})\n`,
        );
      }
      if (run.status === 'completed') return run;
    }
    await sleep(opts.pollIntervalSec * 1000);
  }
  throw new Error(
    `Timed out after ${opts.timeoutSec}s waiting for cloud-run/${opts.lane} (last status: ${lastRun?.status ?? 'not-found'})`,
  );
}

export async function handleGithubRun(opts, deps) {
  if (!opts.lane) throw new Error('--lane <name> is required');
  const sha = resolveCommitSha(opts.sha, deps.git);
  const repo = resolveRepo(opts.repo, opts.remote, deps.git);
  const branch = cloudRunBranchFor(opts.lane);
  const ref = cloudRunRefFor(opts.lane);
  const refspec = buildSupersedeRefspec(sha, opts.lane);

  const plan = {
    action: 'run',
    backend: 'github',
    mode: opts.mode,
    lane: opts.lane,
    branch,
    ref,
    sha,
    preset: opts.preset,
    crates: opts.crates,
    filter: opts.filter,
    baseSha: opts.baseSha,
    repo,
    dryRun: opts.dryRun,
    commands: opts.mode === 'push'
      ? [`git push --force ${opts.remote} ${refspec}`]
      : [`POST repos/${repo || '<owner/repo>'}/actions/workflows/${WORKFLOW_FILE}/dispatches`],
  };

  if (opts.dryRun) {
    emitResult(opts, plan, [
      `[dry-run] backend=github mode=${opts.mode} lane=${opts.lane}`,
      `  ref: ${ref} (auto-supersedes prior run on this lane)`,
      `  sha: ${sha} preset=${opts.preset} crates="${opts.crates}"`,
      `  command: ${plan.commands[0]}`,
    ], deps.io);
    return 0;
  }

  if (opts.mode === 'push') {
    deps.git(['push', '--force', opts.remote, refspec]);
  } else {
    if (!repo) throw new Error('Unable to determine GitHub repo; pass --repo <owner/repo>');
    await githubPost(
      `repos/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
      {
        ref: 'main',
        inputs: {
          ref: sha,
          lane: opts.lane,
          preset: opts.preset,
          crates: opts.crates,
          filter: opts.filter,
          base_sha: opts.baseSha,
        },
      },
      { apiBase: opts.apiBase, fetchImpl: deps.fetchImpl },
    );
  }

  recordLaneRun(opts.stateFile, {
    lane: opts.lane, backend: 'github', mode: opts.mode, branch, ref, sha,
    preset: opts.preset, crates: opts.crates, filter: opts.filter, baseSha: opts.baseSha,
    repo, runId: null, status: 'dispatched', conclusion: null,
  });

  let completedRun = null;
  if (opts.wait) {
    if (!repo) throw new Error('--wait requires a GitHub repo; pass --repo <owner/repo>');
    completedRun = await waitForLaneRun(opts, sha, repo, deps);
    if (opts.cleanup) {
      deps.git(['push', opts.remote, '--delete', branch]);
      updateLaneRun(opts.stateFile, opts.lane, { cleanedUpAt: new Date().toISOString() });
    }
  }

  emitResult(opts, { ...plan, dryRun: false, run: completedRun }, [
    `Dispatched cloud-run/${opts.lane} (${sha.slice(0, 12)}) preset=${opts.preset}`,
    completedRun
      ? `Result: ${completedRun.conclusion} (${completedRun.html_url || completedRun.id})`
      : `State saved to ${opts.stateFile}`,
  ], deps.io);

  return completedRun && completedRun.conclusion !== 'success' ? 1 : 0;
}

export async function handleStatus(opts, deps) {
  const state = loadState(opts.stateFile);
  const entries = opts.lane
    ? (state.lanes[opts.lane] ? [state.lanes[opts.lane]] : [])
    : Object.values(state.lanes);

  if (!opts.offline) {
    for (const entry of entries) {
      if (entry.backend !== 'github' || !entry.repo) continue;
      try {
        const { run } = await fetchLatestLaneRun(entry.repo, entry.lane, {
          cacheDir: opts.cacheDir, apiBase: opts.apiBase,
          fetchImpl: deps.fetchImpl, noAuth: deps.noAuth, sha: entry.sha,
        });
        if (run) {
          Object.assign(entry, {
            runId: run.id, status: run.status,
            conclusion: run.conclusion ?? null, htmlUrl: run.html_url ?? null,
          });
          updateLaneRun(opts.stateFile, entry.lane, {
            runId: run.id, status: run.status,
            conclusion: run.conclusion ?? null, htmlUrl: run.html_url ?? null,
          });
        }
      } catch (err) {
        entry.refreshError = redactSecrets(err.message);
      }
    }
  }

  const lines = entries.length === 0
    ? ['No tracked cloud runs.']
    : entries.map(
      (e) => `${e.lane}\t${e.backend}\t${(e.sha || '').slice(0, 12)}\t${e.preset || '-'}\t${e.status || '-'}\t${e.conclusion || '-'}`,
    );
  emitResult(opts, { stateFile: opts.stateFile, lanes: entries }, lines, deps.io);
  return 0;
}

export async function handleCancel(opts, deps) {
  if (!opts.lane) throw new Error('cancel requires --lane <name>');
  const entry = loadState(opts.stateFile).lanes[opts.lane];
  const repo = opts.repo || entry?.repo || resolveRepo(null, opts.remote, deps.git);
  if (!repo) throw new Error('Unable to determine GitHub repo; pass --repo <owner/repo>');

  let runId = entry?.runId || null;
  if (!runId && !opts.dryRun) {
    const { run } = await fetchLatestLaneRun(repo, opts.lane, {
      ttl: 0, cacheDir: opts.cacheDir, apiBase: opts.apiBase,
      fetchImpl: deps.fetchImpl, noAuth: deps.noAuth,
    });
    runId = run?.id || null;
  }

  const endpoint = `repos/${repo}/actions/runs/${runId || '<latest-run-id>'}/cancel`;
  if (opts.dryRun) {
    emitResult(opts, { action: 'cancel', lane: opts.lane, repo, runId, endpoint, dryRun: true }, [
      `[dry-run] POST ${endpoint}`,
    ], deps.io);
    return 0;
  }
  if (!runId) throw new Error(`No active GitHub Actions run found for cloud-run/${opts.lane}`);
  await githubPost(endpoint, undefined, { apiBase: opts.apiBase, fetchImpl: deps.fetchImpl });
  updateLaneRun(opts.stateFile, opts.lane, { runId, status: 'cancelled' });
  emitResult(opts, { action: 'cancel', lane: opts.lane, repo, runId, status: 'cancelled' }, [
    `Cancelled run ${runId} for cloud-run/${opts.lane}`,
  ], deps.io);
  return 0;
}

export async function handleCleanup(opts, deps) {
  if (!opts.lane) throw new Error('cleanup requires --lane <name>');
  const branch = cloudRunBranchFor(opts.lane);
  const command = `git push ${opts.remote} --delete ${branch}`;
  if (opts.dryRun) {
    emitResult(opts, { action: 'cleanup', lane: opts.lane, branch, command, dryRun: true }, [
      `[dry-run] ${command}`,
    ], deps.io);
    return 0;
  }
  deps.git(['push', opts.remote, '--delete', branch]);
  updateLaneRun(opts.stateFile, opts.lane, { status: 'cleaned', cleanedUpAt: new Date().toISOString() });
  emitResult(opts, { action: 'cleanup', lane: opts.lane, branch, status: 'cleaned' }, [
    `Deleted remote branch ${branch}`,
  ], deps.io);
  return 0;
}
