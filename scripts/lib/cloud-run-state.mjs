/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lane sanitization, GitHub ref helpers, and atomic state tracking for `cloud-run.mjs`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteFile } from '../gh-cache.mjs';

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

/** Build the force-push refspec `<sha>:refs/heads/cloud-run/<lane>` that auto-supersedes prior runs. */
export function buildSupersedeRefspec(sha, lane) {
  if (typeof sha !== 'string' || !/^[0-9a-fA-F]{7,40}$/.test(sha.trim())) {
    throw new Error(`Invalid commit SHA "${sha}": expected 7-40 hex characters`);
  }
  return `${sha.trim()}:${cloudRunRefFor(lane)}`;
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
    if (parsed && typeof parsed === 'object' && parsed.lanes && typeof parsed.lanes === 'object') {
      return { version: 1, lanes: parsed.lanes };
    }
    return emptyState();
  } catch (err) {
    throw new Error(`Failed to parse cloud-run state at ${statePath}: ${err.message}`);
  }
}

/** Persist the cloud-runs state JSON atomically. */
export function saveState(statePath, state) {
  const payload = JSON.stringify({ version: 1, lanes: state.lanes || {} }, null, 2) + '\n';
  atomicWriteFile(statePath, payload);
}

/** Record a newly dispatched/pushed run for a lane and append previous entry to history. */
export function recordLaneRun(statePath, record) {
  const lane = sanitizeLane(record.lane);
  const state = loadState(statePath);
  const prev = state.lanes[lane];
  const history = Array.isArray(prev?.history) ? [...prev.history] : [];
  if (prev?.sha) {
    history.unshift({
      sha: prev.sha,
      preset: prev.preset,
      runId: prev.runId ?? null,
      status: prev.status ?? 'superseded',
      updatedAt: prev.updatedAt,
    });
  }
  const nowIso = new Date().toISOString();
  state.lanes[lane] = {
    ...record,
    lane,
    updatedAt: record.updatedAt || nowIso,
    history: history.slice(0, MAX_HISTORY_PER_LANE),
  };
  saveState(statePath, state);
  return state.lanes[lane];
}

/** Merge status/runId updates onto an existing lane record. */
export function updateLaneRun(statePath, lane, patch) {
  const safeLane = sanitizeLane(lane);
  const state = loadState(statePath);
  const existing = state.lanes[safeLane] || { lane: safeLane, history: [] };
  state.lanes[safeLane] = {
    ...existing,
    ...patch,
    lane: safeLane,
    updatedAt: new Date().toISOString(),
  };
  saveState(statePath, state);
  return state.lanes[safeLane];
}
