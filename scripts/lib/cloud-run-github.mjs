/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GitHub Actions lifecycle operations for `scripts/cloud-run.mjs`:
 * run (`push` / `dispatch`), status, cancel, and lease-protected cleanup.
 */

import {
  assertTrustedAuthOrigin,
  redactSecrets,
  resolveAuthToken,
  resolveEndpointUrl,
} from '../gh-cache.mjs';
import {
  buildDispatchRunMarker,
  fetchLatestLaneRun,
  matchInvocationRun,
  snapshotPriorRunIds,
  waitForLaneRun,
  WORKFLOW_FILE,
} from './cloud-run-correlate.mjs';
import {
  buildLeaseArg,
  buildSupersedeRefspec,
  cloudRunBranchFor,
  cloudRunRefFor,
  loadState,
  newInvocationId,
  parseGitHubRepoFromRemoteUrl,
  recordLaneRun,
  updateLaneRun,
} from './cloud-run-state.mjs';

export { buildDispatchRunMarker, fetchLatestLaneRun, matchInvocationRun, WORKFLOW_FILE };

const PUSH_UNSUPPORTED_OPTIONS = ['preset', 'crates', 'filter', 'base'];

export function resolveCommitSha(rawSha, git) {
  if (/^[0-9a-fA-F]{40}$/.test(rawSha)) return rawSha.toLowerCase();
  const resolved = git(['rev-parse', '--verify', `${rawSha}^{commit}`]);
  if (!/^[0-9a-fA-F]{40}$/.test(resolved)) {
    throw new Error(`Unable to resolve "${rawSha}" to a 40-character commit SHA (got "${resolved}")`);
  }
  return resolved.toLowerCase();
}

export function resolveRepo(explicitRepo, remote, git) {
  if (explicitRepo) return explicitRepo;
  try {
    return parseGitHubRepoFromRemoteUrl(git(['remote', 'get-url', remote]));
  } catch (err) {
    return err ? null : null;
  }
}

export function readRemoteRefSha(remote, lane, git) {
  const ref = cloudRunRefFor(lane);
  const out = git(['ls-remote', '--heads', remote, ref]);
  const firstLine = (out || '').split('\n').map((l) => l.trim()).find(Boolean);
  if (!firstLine) return '';
  const sha = firstLine.split(/\s+/)[0] || '';
  if (!/^[0-9a-fA-F]{40}$/.test(sha)) {
    throw new Error(`Unexpected ls-remote output for ${ref}: "${firstLine}"`);
  }
  return sha.toLowerCase();
}

export function emitResult(opts, payload, textLines, io) {
  io.out.write(opts.json ? JSON.stringify(payload, null, 2) + '\n' : textLines.join('\n') + '\n');
}

async function githubPost(
  endpoint,
  body,
  { apiBase, fetchImpl = globalThis.fetch, token, noAuth = false, allowUntrustedAuthOriginForTests = false } = {},
) {
  const url = resolveEndpointUrl(endpoint, apiBase);
  const resolvedToken = resolveAuthToken({ token, noAuth });
  if (resolvedToken) {
    assertTrustedAuthOrigin(url, { allowUntrustedAuthOriginForTests });
  }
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

function deleteOwnedRemoteBranch(opts, deps, { expectedInvocationId, expectedGeneration } = {}) {
  const state = loadState(opts.stateFile);
  const entry = state.lanes[opts.lane];
  const branch = cloudRunBranchFor(opts.lane);
  const owned = entry?.ownedBranch || (entry?.ownsRemoteBranch
    ? { branch, sha: entry.sha, invocationId: entry.invocationId, generation: entry.generation }
    : null);

  if (!owned) {
    throw new Error(
      `Refusing to delete ${branch}: lane "${opts.lane}" has no owned push branch in ${opts.stateFile}`,
    );
  }
  if (expectedInvocationId && (owned.invocationId !== expectedInvocationId || owned.generation !== expectedGeneration)) {
    return {
      skipped: true,
      reason: `superseded by generation ${owned.generation} (${owned.invocationId})`,
      branch,
    };
  }

  const remoteSha = readRemoteRefSha(opts.remote, opts.lane, deps.git);
  if (!remoteSha) {
    updateLaneRun(opts.stateFile, opts.lane, {
      ownsRemoteBranch: false, ownedBranch: null, status: 'cleaned', cleanedUpAt: new Date().toISOString(),
    }, { expectedInvocationId: entry.invocationId });
    return { skipped: false, alreadyAbsent: true, branch };
  }
  if (remoteSha !== owned.sha) {
    throw new Error(
      `Refusing to delete ${branch}: remote SHA ${remoteSha} does not match owned SHA ${owned.sha}`,
    );
  }

  const leaseArg = buildLeaseArg(opts.lane, owned.sha);
  const deleteArgs = ['push', leaseArg, opts.remote, `:${cloudRunRefFor(opts.lane)}`];
  if (opts.dryRun) {
    return { skipped: false, dryRun: true, branch, command: `git ${deleteArgs.join(' ')}` };
  }
  deps.git(deleteArgs);
  updateLaneRun(opts.stateFile, opts.lane, {
    ownsRemoteBranch: false, ownedBranch: null, status: 'cleaned', cleanedUpAt: new Date().toISOString(),
  }, { expectedInvocationId: entry.invocationId });
  return { skipped: false, deleted: true, branch, leasedSha: owned.sha };
}

/** Validate that a workflow_dispatch ref is strictly a non-main `cloud-run/<lane>` branch. */
export function resolveDispatchWorkflowRef(rawRef, lane) {
  const candidate = (rawRef || cloudRunBranchFor(lane)).trim().replace(/^refs\/heads\//, '');
  if (!/^cloud-run\/[a-z0-9][a-z0-9._-]{0,62}$/.test(candidate) || candidate.endsWith('.') || candidate.endsWith('.lock')) {
    throw new Error(
      `Refusing workflow_dispatch on "${rawRef || candidate}": --workflow-ref must be a non-main cloud-run/<lane> branch to isolate Actions caches from main`,
    );
  }
  return candidate;
}

export async function handleGithubRun(opts, deps) {
  if (!opts.lane) throw new Error('--lane <name> is required');
  if (opts.cleanup && !opts.wait) {
    throw new Error('--cleanup on run requires --wait (or use the standalone "cleanup --lane <name>" subcommand)');
  }
  if (opts.mode === 'dispatch' && opts.cleanup) {
    throw new Error('--cleanup is only supported with --mode push (dispatch does not own a cloud-run/<lane> branch)');
  }
  if (opts.mode === 'push') {
    const unsupported = PUSH_UNSUPPORTED_OPTIONS.filter((k) => opts.explicitOptions?.has(k));
    if (unsupported.length > 0) {
      throw new Error(
        `--mode push does not accept runtime overrides (${unsupported.map((k) => `--${k}`).join(', ')}); push runs committed .cloud-run.json / commit trailers or diff inference. Use --mode dispatch instead.`,
      );
    }
  }

  const sha = resolveCommitSha(opts.sha, deps.git);
  const baseSha = opts.baseSha ? resolveCommitSha(opts.baseSha, deps.git) : '';
  const repo = resolveRepo(opts.repo, opts.remote, deps.git);
  const branch = cloudRunBranchFor(opts.lane);
  const ref = cloudRunRefFor(opts.lane);
  const refspec = buildSupersedeRefspec(sha, opts.lane);
  const workflowRef = opts.mode === 'dispatch' ? resolveDispatchWorkflowRef(opts.workflowRef, opts.lane) : '';
  const effectivePreset = opts.mode === 'push' ? 'auto' : opts.preset;
  const effectiveCrates = opts.mode === 'push' ? '' : opts.crates;
  const effectiveFilter = opts.mode === 'push' ? '' : opts.filter;
  const invocationId = newInvocationId(
    opts.mode === 'dispatch'
      ? { preset: effectivePreset, crates: effectiveCrates, filter: effectiveFilter, baseSha }
      : null,
  );

  let pushLeaseArg = null;
  if (opts.mode === 'push') {
    const remoteSha = readRemoteRefSha(opts.remote, opts.lane, deps.git);
    if (remoteSha === sha) {
      throw new Error(
        `Remote ${branch} already points to ${sha}; a no-op push will not trigger cloud-check.yml. Use --mode dispatch to re-run the same SHA.`,
      );
    }
    const existing = loadState(opts.stateFile).lanes[opts.lane];
    const ownedSha = existing?.ownedBranch?.sha || (existing?.ownsRemoteBranch ? existing.sha : null);
    const ownedByUs = Boolean(ownedSha && ownedSha === remoteSha);
    if (remoteSha && !ownedByUs && !opts.takeover) {
      throw new Error(
        `Refusing to overwrite unowned remote ${branch} at ${remoteSha} (pass --takeover to claim with lease)`,
      );
    }
    pushLeaseArg = buildLeaseArg(opts.lane, remoteSha);
  }

  const plan = {
    action: 'run', backend: 'github', mode: opts.mode, lane: opts.lane, invocationId,
    branch, ref, sha, preset: effectivePreset, crates: effectiveCrates, filter: effectiveFilter,
    baseSha, workflowRef, repo, dryRun: opts.dryRun,
    commands: opts.mode === 'push'
      ? [`git push ${pushLeaseArg} ${opts.remote} ${refspec}`]
      : [`POST repos/${repo || '<owner/repo>'}/actions/workflows/${WORKFLOW_FILE}/dispatches (ref=${workflowRef}, inputs.ref=${sha}, inputs.invocation_id=${invocationId})`],
  };

  if (opts.dryRun) {
    emitResult(opts, plan, [
      `[dry-run] backend=github mode=${opts.mode} lane=${opts.lane} id=${invocationId}`,
      `  sha: ${sha} preset=${effectivePreset}`,
      `  command: ${plan.commands[0]}`,
    ], deps.io);
    return 0;
  }

  const priorRunIds = await snapshotPriorRunIds(repo, opts.mode, opts.lane, opts, deps);
  const dispatchedAt = new Date().toISOString();

  if (opts.mode === 'push') {
    deps.git(['push', pushLeaseArg, opts.remote, refspec]);
  } else {
    if (!repo) throw new Error('Unable to determine GitHub repo; pass --repo <owner/repo>');
    await githubPost(
      `repos/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
      {
        ref: workflowRef,
        inputs: {
          ref: sha, lane: opts.lane, invocation_id: invocationId,
          preset: effectivePreset, crates: effectiveCrates, filter: effectiveFilter, base_sha: baseSha,
        },
      },
      {
        apiBase: opts.apiBase, fetchImpl: deps.fetchImpl, noAuth: deps.noAuth,
        allowUntrustedAuthOriginForTests: deps.allowUntrustedAuthOriginForTests,
      },
    );
  }

  const saved = recordLaneRun(opts.stateFile, {
    lane: opts.lane, backend: 'github', mode: opts.mode, invocationId,
    ownsRemoteBranch: opts.mode === 'push', branch, ref, sha,
    preset: effectivePreset, crates: effectiveCrates, filter: effectiveFilter, baseSha,
    workflowRef, repo, runId: null, priorRunIds, dispatchedAt,
    status: 'dispatched', conclusion: null,
  });

  let completedRun = null;
  let cleanupResult = null;
  if (opts.wait) {
    if (!repo) throw new Error('--wait requires a GitHub repo; pass --repo <owner/repo>');
    completedRun = await waitForLaneRun(opts, saved, repo, deps);
    if (opts.cleanup) {
      cleanupResult = deleteOwnedRemoteBranch(opts, deps, {
        expectedInvocationId: saved.invocationId, expectedGeneration: saved.generation,
      });
    }
  }

  emitResult(opts, { ...plan, dryRun: false, generation: saved.generation, run: completedRun, cleanup: cleanupResult }, [
    `Dispatched ${opts.mode} lane=${opts.lane} id=${invocationId} (${sha.slice(0, 12)}) preset=${effectivePreset}`,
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
          mode: entry.mode || 'push', runId: entry.runId || null, sha: entry.sha,
          preset: entry.preset, invocationId: entry.invocationId,
          dispatchedAt: entry.dispatchedAt, priorRunIds: entry.priorRunIds,
          ttl: 10, allowStaleOnRateLimit: true,
          cacheDir: opts.cacheDir, apiBase: opts.apiBase,
          fetchImpl: deps.fetchImpl, noAuth: deps.noAuth,
          allowUntrustedAuthOriginForTests: deps.allowUntrustedAuthOriginForTests,
        });
        if (run) {
          Object.assign(entry, {
            runId: run.id, status: run.status,
            conclusion: run.conclusion ?? null, htmlUrl: run.html_url ?? null,
          });
          updateLaneRun(opts.stateFile, entry.lane, {
            runId: run.id, status: run.status,
            conclusion: run.conclusion ?? null, htmlUrl: run.html_url ?? null,
          }, { expectedInvocationId: entry.invocationId });
        }
      } catch (err) {
        entry.refreshError = redactSecrets(err.message);
      }
    }
  }

  const lines = entries.length === 0
    ? ['No tracked cloud runs.']
    : entries.map(
      (e) => `${e.lane}\t${e.mode || '-'}\t${(e.sha || '').slice(0, 12)}\t${e.preset || '-'}\t${e.status || '-'}\t${e.conclusion || '-'}`,
    );
  emitResult(opts, { stateFile: opts.stateFile, lanes: entries }, lines, deps.io);
  return 0;
}

export async function handleCancel(opts, deps) {
  if (!opts.lane) throw new Error('cancel requires --lane <name>');
  const entry = loadState(opts.stateFile).lanes[opts.lane];
  if (!entry) throw new Error(`No tracked invocation found for lane "${opts.lane}" in ${opts.stateFile}`);
  const repo = opts.repo || entry.repo || resolveRepo(null, opts.remote, deps.git);
  if (!repo) throw new Error('Unable to determine GitHub repo; pass --repo <owner/repo>');

  let runId = entry.runId || null;
  if (!runId && !opts.dryRun) {
    const { run } = await fetchLatestLaneRun(repo, opts.lane, {
      mode: entry.mode || 'push', sha: entry.sha, preset: entry.preset,
      invocationId: entry.invocationId, dispatchedAt: entry.dispatchedAt,
      priorRunIds: entry.priorRunIds, ttl: 0, allowStaleOnRateLimit: false,
      cacheDir: opts.cacheDir, apiBase: opts.apiBase,
      fetchImpl: deps.fetchImpl, noAuth: deps.noAuth,
      allowUntrustedAuthOriginForTests: deps.allowUntrustedAuthOriginForTests,
    });
    runId = run?.id || null;
  }

  const endpoint = `repos/${repo}/actions/runs/${runId || '<tracked-run-id>'}/cancel`;
  if (opts.dryRun) {
    emitResult(opts, { action: 'cancel', lane: opts.lane, invocationId: entry.invocationId, repo, runId, endpoint, dryRun: true }, [
      `[dry-run] POST ${endpoint}`,
    ], deps.io);
    return 0;
  }
  if (!runId) {
    throw new Error(`No correlated GitHub Actions run found for lane "${opts.lane}" invocation ${entry.invocationId}`);
  }
  await githubPost(endpoint, undefined, {
    apiBase: opts.apiBase, fetchImpl: deps.fetchImpl, noAuth: deps.noAuth,
    allowUntrustedAuthOriginForTests: deps.allowUntrustedAuthOriginForTests,
  });
  updateLaneRun(opts.stateFile, opts.lane, { runId, status: 'cancelled' }, { expectedInvocationId: entry.invocationId });
  emitResult(opts, { action: 'cancel', lane: opts.lane, invocationId: entry.invocationId, repo, runId, status: 'cancelled' }, [
    `Cancelled run ${runId} for lane ${opts.lane} (${entry.invocationId})`,
  ], deps.io);
  return 0;
}

export async function handleCleanup(opts, deps) {
  if (!opts.lane) throw new Error('cleanup requires --lane <name>');
  const res = deleteOwnedRemoteBranch(opts, deps);
  emitResult(opts, { action: 'cleanup', lane: opts.lane, ...res }, [
    res.dryRun
      ? `[dry-run] ${res.command}`
      : res.alreadyAbsent
        ? `Remote branch ${res.branch} already absent`
        : `Deleted owned remote branch ${res.branch} (lease=${res.leasedSha})`,
  ], deps.io);
  return 0;
}
