/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Private-permission atomic disk storage and lock-protected helpers for `scripts/gh-cache.mjs`
 * and `scripts/lib/cloud-run-state.mjs`.
 */

import { randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const LOCK_STALE_MS = 5000;
const LOCK_MAX_WAIT_MS = 1000;

/** Scrub known token values, Bearer headers, and GitHub token prefixes before logging or throwing. */
export function redactSecrets(text, token) {
  let out = String(text ?? '');
  if (token && token.length >= 4) out = out.split(token).join('[REDACTED]');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  return out.replace(/\b(gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g, '[REDACTED]');
}

/** Resolve the persistent disk cache directory. */
export function resolveCacheDir(explicitDir, env = process.env) {
  if (explicitDir) return explicitDir;
  if (env.IFC_GH_CACHE_DIR) return env.IFC_GH_CACHE_DIR;
  if (env.XDG_CACHE_HOME) return join(env.XDG_CACHE_HOME, 'ifc-gh-cache');
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  return join(process.platform === 'win32' ? tmpdir() : '/tmp', `ifc-gh-cache-${uid}`);
}

/** Ensure a directory exists with explicit 0700 private permissions on POSIX. */
export function ensurePrivateDir(dirPath) {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(dirPath, 0o700);
}

/** Write a file atomically via unique temp file + rename (0600); cleans up temp file on error. */
export function atomicWriteFile(filePath, content) {
  ensurePrivateDir(dirname(filePath));
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch (cleanupErr) {
      if (cleanupErr?.code !== 'ENOENT') {
        console.error(`gh-cache: failed to remove temp file: ${redactSecrets(cleanupErr.message)}`);
      }
    }
    throw err;
  }
}

const emptyStats = () => ({ hits: 0, revalidated304: 0, fetched200: 0, rateLimited403: 0, errors: 0 });
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Acquire an exclusive lock file for a read-modify-write section.
 * Never executes `fn` without owning the lock: on timeout, either throws or returns `undefined`
 * when `skipOnTimeout: true`.
 */
export function withFileLock(lockPath, fn, { maxWaitMs = LOCK_MAX_WAIT_MS, staleMs = LOCK_STALE_MS, skipOnTimeout = false } = {}) {
  ensurePrivateDir(dirname(lockPath));
  const deadline = Date.now() + maxWaitMs;
  let acquired = false;
  while (!acquired) {
    try {
      closeSync(openSync(lockPath, 'wx', 0o600));
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch (statErr) {
        if (statErr?.code === 'ENOENT') continue;
      }
      if (Date.now() >= deadline) {
        if (skipOnTimeout) return undefined;
        throw new Error(`Timed out after ${maxWaitMs}ms waiting for lock ${lockPath}`);
      }
      sleepSync(5);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') console.error(`gh-cache: failed to release lock: ${redactSecrets(err.message)}`);
    }
  }
}

/** Read persistent cache stats (`hits`, `revalidated304`, `fetched200`, `rateLimited403`, `errors`). */
export function readStats(cacheDir = resolveCacheDir()) {
  const statsPath = join(cacheDir, 'stats.json');
  if (!existsSync(statsPath)) return emptyStats();
  try {
    return { ...emptyStats(), ...JSON.parse(readFileSync(statsPath, 'utf8')) };
  } catch (err) {
    console.error(`gh-cache: ignoring unreadable stats file (${redactSecrets(err.message)})`);
    return emptyStats();
  }
}

/** Atomically increment a single stats counter (skips cleanly if lock times out, never runs unlocked). */
export function recordStat(cacheDir, field) {
  withFileLock(join(cacheDir, 'stats.lock'), () => {
    const stats = readStats(cacheDir);
    stats[field] = (stats[field] || 0) + 1;
    atomicWriteFile(join(cacheDir, 'stats.json'), JSON.stringify(stats, null, 2) + '\n');
  }, { skipOnTimeout: true });
}

/** Clear all cached entries and reset stats in `cacheDir`. */
export function clearCache(cacheDir = resolveCacheDir()) {
  if (existsSync(cacheDir)) rmSync(cacheDir, { recursive: true, force: true });
}

/** Read and validate a cached entry JSON from disk. */
export function readEntry(entryPath) {
  if (!existsSync(entryPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(entryPath, 'utf8'));
    return parsed && typeof parsed.body === 'string' && typeof parsed.verifiedAt === 'number' ? parsed : null;
  } catch (err) {
    if (err?.code !== 'ENOENT') console.error(`gh-cache: treating unreadable entry as miss (${redactSecrets(err.message)})`);
    return null;
  }
}
