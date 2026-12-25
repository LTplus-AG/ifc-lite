#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Local ETag read-through GitHub API cache (CLI + library).
 *
 * - Within `--ttl <seconds>` (default 30s): serves from disk with 0 network calls.
 * - After TTL: sends `If-None-Match`; `304 Not Modified` costs 0 rate-limit points,
 *   keeps the cached body, and refreshes `verifiedAt`.
 * - On `200`: atomically replaces the cache entry (unique temp file + rename).
 * - On `403`/`429`: falls back to stale cache if present, else throws/exits cleanly.
 * - Never logs or persists auth tokens.
 */

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from './lib/is-main-entry.mjs';

const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_TTL_SECONDS = 30;
const DEFAULT_ACCEPT = 'application/vnd.github+json';
const LOCK_STALE_MS = 5000;
const LOCK_MAX_WAIT_MS = 1000;

let cachedGhToken;

/** Resolve the persistent disk cache directory. */
export function resolveCacheDir(explicitDir, env = process.env) {
  if (explicitDir) return explicitDir;
  if (env.IFC_GH_CACHE_DIR) return env.IFC_GH_CACHE_DIR;
  if (env.XDG_CACHE_HOME) return join(env.XDG_CACHE_HOME, 'ifc-gh-cache');
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  return join(process.platform === 'win32' ? tmpdir() : '/tmp', `ifc-gh-cache-${uid}`);
}

/** Normalize a GitHub API path or full URL against the configured API base. */
export function resolveEndpointUrl(endpoint, apiBase = DEFAULT_API_BASE) {
  if (!endpoint || typeof endpoint !== 'string') throw new Error('Endpoint must be a non-empty string');
  const trimmed = endpoint.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${apiBase.replace(/\/+$/, '')}/${trimmed.replace(/^\/+/, '')}`;
}

/** Compute a deterministic filesystem-safe cache key. */
export function cacheKeyFor(url, method = 'GET', accept = DEFAULT_ACCEPT) {
  return createHash('sha256').update(`${method.toUpperCase()}\0${url}\0${accept}`).digest('hex');
}

/** Scrub known token values and GitHub token prefixes before logging or throwing. */
export function redactSecrets(text, token) {
  let out = String(text ?? '');
  if (token && token.length >= 4) out = out.split(token).join('[REDACTED]');
  return out.replace(/\b(gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g, '[REDACTED]');
}

/** Resolve GitHub token from option, env, or `gh auth token` (kept in-memory only). */
export function resolveAuthToken({ token, noAuth = false, env = process.env } = {}) {
  if (noAuth) return '';
  if (typeof token === 'string') return token.trim();
  const envToken = (env.GH_TOKEN || env.GITHUB_TOKEN || '').trim();
  if (envToken) return envToken;
  if (cachedGhToken !== undefined) return cachedGhToken;
  try {
    cachedGhToken = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000,
    }).trim();
  } catch (err) {
    // Missing or unauthenticated `gh` CLI: allow unauthenticated requests to proceed.
    cachedGhToken = err ? '' : '';
  }
  return cachedGhToken;
}

/** Write a file atomically via unique temp file + rename (0600 permissions). */
export function atomicWriteFile(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
}

const emptyStats = () => ({ hits: 0, revalidated304: 0, fetched200: 0, rateLimited403: 0, errors: 0 });
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function withStatsLock(cacheDir, fn) {
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const lockPath = join(cacheDir, 'stats.lock');
  const deadline = Date.now() + LOCK_MAX_WAIT_MS;
  let acquired = false;
  while (!acquired) {
    try {
      closeSync(openSync(lockPath, 'wx', 0o600));
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch (statErr) {
        if (statErr?.code === 'ENOENT') continue;
      }
      if (Date.now() >= deadline) break;
      sleepSync(5);
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        unlinkSync(lockPath);
      } catch (err) {
        if (err?.code !== 'ENOENT') console.error(`gh-cache: failed to release lock: ${err.message}`);
      }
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
    console.error(`gh-cache: ignoring unreadable stats file (${err.message})`);
    return emptyStats();
  }
}

function recordStat(cacheDir, field) {
  withStatsLock(cacheDir, () => {
    const stats = readStats(cacheDir);
    stats[field] = (stats[field] || 0) + 1;
    atomicWriteFile(join(cacheDir, 'stats.json'), JSON.stringify(stats, null, 2) + '\n');
  });
}

/** Clear all cached entries and reset stats in `cacheDir`. */
export function clearCache(cacheDir = resolveCacheDir()) {
  if (existsSync(cacheDir)) rmSync(cacheDir, { recursive: true, force: true });
}

function readEntry(entryPath) {
  if (!existsSync(entryPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(entryPath, 'utf8'));
    return parsed && typeof parsed.body === 'string' && typeof parsed.verifiedAt === 'number' ? parsed : null;
  } catch (err) {
    if (err?.code !== 'ENOENT') console.error(`gh-cache: treating unreadable entry as miss (${err.message})`);
    return null;
  }
}

function extractRateLimit(headers) {
  const num = (name) => (headers.get(name) !== null ? Number(headers.get(name)) : null);
  return {
    remaining: num('x-ratelimit-remaining'),
    limit: num('x-ratelimit-limit'),
    reset: num('x-ratelimit-reset'),
    retryAfter: num('retry-after'),
  };
}

/** Perform a cached GitHub API GET request with TTL short-circuiting and ETag revalidation. */
export async function cachedGhApi(endpoint, options = {}) {
  const {
    ttl = DEFAULT_TTL_SECONDS,
    cacheDir = resolveCacheDir(),
    apiBase = process.env.GH_CACHE_API_BASE || DEFAULT_API_BASE,
    accept = DEFAULT_ACCEPT,
    token: explicitToken,
    noAuth = false,
    allowStaleOnRateLimit = true,
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
  } = options;

  if (!Number.isFinite(ttl) || ttl < 0) {
    throw new Error(`Invalid TTL "${ttl}": expected a non-negative number of seconds`);
  }

  const url = resolveEndpointUrl(endpoint, apiBase);
  const key = cacheKeyFor(url, 'GET', accept);
  const entryPath = join(cacheDir, 'entries', `${key}.json`);
  const cached = readEntry(entryPath);

  if (cached && ttl > 0 && now() - cached.verifiedAt < ttl * 1000) {
    recordStat(cacheDir, 'hits');
    return {
      status: cached.status ?? 200, body: cached.body, etag: cached.etag ?? null,
      source: 'ttl-hit', stale: false, rateLimit: null, cacheKey: key,
    };
  }

  const resolvedToken = resolveAuthToken({ token: explicitToken, noAuth });
  const headers = { Accept: accept, 'User-Agent': 'ifc-lite-gh-cache', 'X-GitHub-Api-Version': '2022-11-28' };
  if (resolvedToken) headers.Authorization = `Bearer ${resolvedToken}`;
  if (cached?.etag) headers['If-None-Match'] = cached.etag;
  else if (cached?.lastModified) headers['If-Modified-Since'] = cached.lastModified;

  let res;
  try {
    res = await fetchImpl(url, { method: 'GET', headers });
  } catch (err) {
    recordStat(cacheDir, 'errors');
    throw new Error(`GitHub API request failed for ${url}: ${redactSecrets(err.message, resolvedToken)}`);
  }

  const rateLimit = extractRateLimit(res.headers);

  if (res.status === 304 && cached) {
    const refreshed = {
      ...cached,
      etag: res.headers.get('etag') || cached.etag || null,
      lastModified: res.headers.get('last-modified') || cached.lastModified || null,
      verifiedAt: now(),
    };
    atomicWriteFile(entryPath, JSON.stringify(refreshed));
    recordStat(cacheDir, 'revalidated304');
    return {
      status: 304, body: refreshed.body, etag: refreshed.etag,
      source: 'not-modified', stale: false, rateLimit, cacheKey: key,
    };
  }

  if (res.status === 403 || res.status === 429) {
    recordStat(cacheDir, 'rateLimited403');
    const resetIso = rateLimit.reset ? new Date(rateLimit.reset * 1000).toISOString() : 'unknown';
    const warning = `GitHub API rate limit (${res.status}) for ${url} (remaining=${rateLimit.remaining ?? 'unknown'}, reset=${resetIso})`;
    if (cached && allowStaleOnRateLimit) {
      return {
        status: res.status, body: cached.body, etag: cached.etag ?? null,
        source: 'stale-on-403', stale: true, warning, rateLimit, cacheKey: key,
      };
    }
    const errBody = redactSecrets(await res.text(), resolvedToken).slice(0, 300);
    const error = new Error(`${warning}${errBody ? `: ${errBody}` : ''}`);
    error.status = res.status;
    error.rateLimit = rateLimit;
    throw error;
  }

  const body = await res.text();
  if (!res.ok) {
    recordStat(cacheDir, 'errors');
    const safeSnippet = redactSecrets(body, resolvedToken).slice(0, 300);
    const error = new Error(`GitHub API HTTP ${res.status} for ${url}${safeSnippet ? `: ${safeSnippet}` : ''}`);
    error.status = res.status;
    error.rateLimit = rateLimit;
    throw error;
  }

  const etag = res.headers.get('etag') || null;
  const lastModified = res.headers.get('last-modified') || null;
  const stamp = now();
  atomicWriteFile(entryPath, JSON.stringify({
    url, status: res.status, etag, lastModified,
    contentType: res.headers.get('content-type') || 'application/json',
    body, storedAt: stamp, verifiedAt: stamp,
  }));
  recordStat(cacheDir, 'fetched200');
  return { status: res.status, body, etag, source: 'network', stale: false, rateLimit, cacheKey: key };
}

function usage() {
  return [
    'Usage:',
    '  node scripts/gh-cache.mjs <endpoint> [--ttl <sec>] [--cache-dir <dir>] [--api-base <url>] [--no-auth] [--no-stale] [--meta]',
    '  node scripts/gh-cache.mjs --stats [--cache-dir <dir>] [--json]',
    '  node scripts/gh-cache.mjs --clear [--cache-dir <dir>]',
  ].join('\n');
}

export async function runCli(argv = process.argv.slice(2), io = { out: process.stdout, err: process.stderr }) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ttl: { type: 'string', default: String(DEFAULT_TTL_SECONDS) },
      'cache-dir': { type: 'string' }, 'api-base': { type: 'string' },
      stats: { type: 'boolean', default: false }, clear: { type: 'boolean', default: false },
      'no-auth': { type: 'boolean', default: false }, 'no-stale': { type: 'boolean', default: false },
      meta: { type: 'boolean', default: false }, json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    io.out.write(usage() + '\n');
    return 0;
  }

  const cacheDir = resolveCacheDir(values['cache-dir']);
  if (values.clear) {
    clearCache(cacheDir);
    io.out.write(`Cleared cache at ${cacheDir}\n`);
    return 0;
  }
  if (values.stats) {
    const s = readStats(cacheDir);
    io.out.write(values.json
      ? JSON.stringify({ cacheDir, ...s }, null, 2) + '\n'
      : `cacheDir=${cacheDir} hits=${s.hits} 304=${s.revalidated304} 200=${s.fetched200} 403=${s.rateLimited403} errors=${s.errors}\n`);
    return 0;
  }

  const endpoint = positionals[0];
  if (!endpoint) {
    io.err.write(usage() + '\n');
    return 2;
  }

  const result = await cachedGhApi(endpoint, {
    ttl: Number(values.ttl),
    cacheDir,
    apiBase: values['api-base'] || process.env.GH_CACHE_API_BASE || DEFAULT_API_BASE,
    noAuth: values['no-auth'],
    allowStaleOnRateLimit: !values['no-stale'],
  });
  if (result.warning) io.err.write(`WARNING: ${result.warning}\n`);
  if (values.meta) {
    io.out.write(JSON.stringify({
      status: result.status, source: result.source, stale: result.stale, etag: result.etag, body: result.body,
    }) + '\n');
  } else {
    io.out.write(result.body.endsWith('\n') ? result.body : `${result.body}\n`);
  }
  return 0;
}

if (isMainEntry(import.meta.url)) {
  runCli().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    console.error(redactSecrets(err.message));
    process.exitCode = 1;
  });
}
