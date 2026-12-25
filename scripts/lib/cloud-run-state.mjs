/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lane sanitization, GitHub ref/lease helpers, and atomic state tracking for `cloud-run.mjs`.
 */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteFile, withFileLock } from './gh-cache-store.mjs';

export const CLOUD_RUN_BRANCH_PREFIX = 'cloud-run/';
export const VALID_PRESETS = new Set(['ts', 'rust', 'wasm', 'full']);
export const DEFAULT_CRATES = 'ifc-lite-geometry ifc-lite-processing';
const MAX_HISTORY_PER_LANE = 10;

/**
 * Sanitize and validate a lane identifier so it maps safely to `refs/heads/cloud-run/<lane>`.
 * Rejects path traversal, slashes, leading punctuation, and `cloud/` carrier prefixes.
 */
export function sanitizeLane(raw) {
  if (typeof raw !== 'string') {
    throw new Error('Lane name is required (use --lane <name>)');
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Lane name must not be empty');
  }
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || /\s/.test(trimmed)) {
    throw new Error(
      `Invalid lane "${raw}": must be a single path segment without slashes, spaces, or ".."`,
    );
  }
  const normalized = trimmed.toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(normalized)) {
    throw new Error(
      `Invalid lane "${raw}": must start with [a-z0-9] and contain only [a-z0-9._-] (max 63 chars)`,
    );
  }
  if (normalized.endsWith('.lock') || normalized.endsWith('.')) {
    throw new Error(`Invalid lane "${raw}": cannot end with "." or ".lock"`);
  }
  return normalized;
}

/** Return the remote branch name (`cloud-run/<lane>`, never `cloud/*`). */
export function cloudRunBranchFor(lane) {
  return `${CLOUD_RUN_BRANCH_PREFIX}${sanitizeLane(lane)}`;
}

/** Return the fully qualified push refspec destination (`refs/heads/cloud-run/<lane>`). */
export function cloudRunRefFor(lane) {
  return `refs/heads/${cloudRunBranchFor(lane)}`;
}

/** Build the push refspec `<sha>:refs/heads/cloud-run/<lane>` for a strict 7-40 hex commit SHA. */
export function buildSupersedeRefspec(sha, lane) {
  if (typeof sha !== 'string' || !/^[0-9a-fA-F]{7,40}$/.test(sha.trim())) {
    throw new Error(`Invalid commit SHA "${sha}": expected 7-40 hex characters`);
  }
  return `${sha.trim()}:${cloudRunRefFor(lane)}`;
}

/** Build a git `--force-with-lease=<ref>:<expectedSha>` argument (empty expectedSha asserts ref is absent). */
export function buildLeaseArg(lane, expectedRemoteSha = '') {
  const ref = cloudRunRefFor(lane);
  if (expectedRemoteSha && !/^[0-9a-fA-F]{40}$/.test(expectedRemoteSha)) {
    throw new Error(`Invalid lease SHA "${expectedRemoteSha}": expected 40 hex characters or empty string`);
  }
  return `--force-with-lease=${ref}:${expectedRemoteSha || ''}`;
}

/** Compute an 8-hex digest of the requested dispatch configuration so workflow `plan` can verify it. */
export function computeConfigDigest({ preset, crates = '', filter = '', baseSha = '' }) {
  return createHash('sha256')
    .update(`${preset}\0${crates}\0${filter}\0${baseSha}`)
    .digest('hex')
    .slice(0, 8);
}

/** Generate a unique invocation ID embedding the configuration digest (`cr-<8hex>-<cfg8>`). */
export function newInvocationId(config) {
  const nonce = randomBytes(4).toString('hex');
  return config ? `cr-${nonce}-${computeConfigDigest(config)}` : `cr-${nonce}`;
}

/** Extract `owner/repo` from a GitHub HTTPS or SSH git remote URL. */
export function parseGitHubRepoFromRemoteUrl(remoteUrl) {
  if (typeof remoteUrl !== 'string') return null;
  const trimmed = remoteUrl.trim();
  const httpsMatch = /^https?:\/\/(?:[^@]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (httpsMatch) return `${httpsMatch[1]}/${httpsMatch[2]}`;
  const sshMatch = /^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshMatch) return `${sshMatch[1]}/${sshMatch[2]}`;
  return null;
}

/** Resolve the default persistent state path (`~/.t3/cloud-runs/state.json`). */
export function defaultStatePath(env = process.env) {
  if (env.IFC_CLOUD_STATE_FILE) return env.IFC_CLOUD_STATE_FILE;
  const home = env.HOME || env.USERPROFILE || homedir();
  return join(home, '.t3', 'cloud-runs', 'state.json');
}

function emptyState() {
  return { version: 1, lanes: {} };
}

/** Load the cloud-runs state JSON from disk, returning an empty state when absent. */
export function loadState(statePath = defaultStatePath()) {
  if (!existsSync(statePath)) return emptyState();
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
    if (
      parsed && typeof parsed === 'object'
      && parsed.lanes && typeof parsed.lanes === 'object' && !Array.isArray(parsed.lanes)
    ) {
      return { version: 1, lanes: parsed.lanes };
    }
    throw new Error('expected top-level object with plain object "lanes" map');
  } catch (err) {
    throw new Error(`Failed to parse cloud-run state at ${statePath}: ${err.message}`);
  }
}

/** Persist the cloud-runs state JSON atomically. */
export function saveState(statePath, state) {
  const payload = JSON.stringify({ version: 1, lanes: state.lanes || {} }, null, 2) + '\n';
  atomicWriteFile(statePath, payload);
}

/** Record a newly dispatched/pushed run for a lane under an exclusive file lock. */
export function recordLaneRun(statePath, record) {
  const lane = sanitizeLane(record.lane);
  return withFileLock(`${statePath}.lock`, () => {
    const state = loadState(statePath);
    const prev = state.lanes[lane];
    const history = Array.isArray(prev?.history) ? [...prev.history] : [];
    if (prev?.sha) {
      history.unshift({
        generation: prev.generation ?? 1,
        invocationId: prev.invocationId ?? null,
        mode: prev.mode ?? null,
        sha: prev.sha,
        preset: prev.preset,
        runId: prev.runId ?? null,
        status: prev.status ?? 'superseded',
        updatedAt: prev.updatedAt,
      });
    }
    const nowIso = new Date().toISOString();
    const generation = (typeof prev?.generation === 'number' ? prev.generation : 0) + 1;
    const invocationId = record.invocationId || newInvocationId();
    // Preserve an existing owned push branch when a dispatch runs on the same lane so cleanup is not orphaned.
    const ownedBranch = record.ownedBranch !== undefined
      ? record.ownedBranch
      : record.ownsRemoteBranch
        ? { branch: record.branch || cloudRunBranchFor(lane), sha: record.sha, invocationId, generation }
        : (prev?.ownedBranch ?? null);
    state.lanes[lane] = {
      ...record,
      lane,
      generation,
      invocationId,
      ownsRemoteBranch: Boolean(ownedBranch),
      ownedBranch,
      updatedAt: record.updatedAt || nowIso,
      history: history.slice(0, MAX_HISTORY_PER_LANE),
    };
    saveState(statePath, state);
    return state.lanes[lane];
  });
}

/**
 * Merge status/runId updates onto an existing lane record under an exclusive file lock.
 * When `expectedInvocationId` is provided, skips writing if a newer invocation owns the lane.
 */
export function updateLaneRun(statePath, lane, patch, { expectedInvocationId } = {}) {
  const safeLane = sanitizeLane(lane);
  return withFileLock(`${statePath}.lock`, () => {
    const state = loadState(statePath);
    const existing = state.lanes[safeLane];
    if (expectedInvocationId && existing && existing.invocationId !== expectedInvocationId) {
      return existing;
    }
    const base = existing || { lane: safeLane, generation: 1, history: [] };
    state.lanes[safeLane] = {
      ...base,
      ...patch,
      lane: safeLane,
      updatedAt: new Date().toISOString(),
    };
    saveState(statePath, state);
    return state.lanes[safeLane];
  });
}
