#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Local ETag read-through GitHub API cache (CLI + library).
 *
 * - Confines authenticated requests to the trusted GitHub HTTPS origin (`https://api.github.com`).
 * - Isolates cached entries by authentication context (including `--no-auth`) before TTL lookup.
 * - Within `--ttl <seconds>` (default 30s): serves from disk with 0 network calls.
 * - After TTL: sends `If-None-Match`; `304 Not Modified` costs 0 rate-limit points.
 * - Enforces private permissions (`0700` dirs, `0600` files) and never logs or persists tokens.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  atomicWriteFile,
  clearCache,
  ensurePrivateDir,
  readEntry,
  readStats,
  recordStat,
  redactSecrets,
  resolveCacheDir,
} from './lib/gh-cache-store.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';

export { atomicWriteFile, clearCache, readStats, redactSecrets, resolveCacheDir };

const DEFAULT_API_BASE = 'https://api.github.com';
const TRUSTED_GITHUB_ORIGIN = 'https://api.github.com';
const DEFAULT_TTL_SECONDS = 30;
const DEFAULT_ACCEPT = 'application/vnd.github+json';

let cachedGhToken;

/** Return true only for the trusted HTTPS GitHub API origin without userinfo or non-default port. */
export function isTrustedGitHubApiOrigin(urlString) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return false;
  }
  return parsed.origin === TRUSTED_GITHUB_ORIGIN
    && parsed.protocol === 'https:'
    && parsed.hostname.toLowerCase() === 'api.github.com'
    && parsed.port === ''
    && !parsed.username
    && !parsed.password;
}

/** Assert that an authenticated request only targets a trusted HTTPS GitHub API origin. */
export function assertTrustedAuthOrigin(urlString, { allowUntrustedAuthOriginForTests = false } = {}) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error(`Invalid GitHub API URL "${redactSecrets(urlString)}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Refusing GitHub API URL containing embedded credentials');
  }
  if (!allowUntrustedAuthOriginForTests && !isTrustedGitHubApiOrigin(parsed.href)) {
    throw new Error(
      `Refusing to send GitHub credentials to untrusted origin "${parsed.origin}" (expected ${TRUSTED_GITHUB_ORIGIN}; use --no-auth for non-GitHub endpoints)`,
    );
  }
}

/** Normalize a GitHub API path or URL and reject cross-origin URL escapes. */
export function resolveEndpointUrl(endpoint, apiBase = DEFAULT_API_BASE) {
  if (!endpoint || typeof endpoint !== 'string') throw new Error('Endpoint must be a non-empty string');
  const trimmed = endpoint.trim();
  const baseUrl = new URL(apiBase);
  if (baseUrl.username || baseUrl.password) {
    throw new Error('Refusing API base URL containing embedded credentials');
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      throw new Error('Refusing endpoint URL containing embedded credentials');
    }
    if (parsed.origin !== baseUrl.origin) {
      throw new Error(`Refusing cross-origin endpoint "${parsed.origin}" (API base is "${baseUrl.origin}")`);
    }
    return parsed.href;
  }
  return `${apiBase.replace(/\/+$/, '')}/${trimmed.replace(/^\/+/, '')}`;
}

/** Derive a non-reversible cache isolation tag for the active auth context (never stores raw tokens). */
export function authContextKeyFor(token, noAuth = false) {
  if (noAuth || !token) return 'no-auth';
  const digest = createHash('sha256').update(`gh-cache-auth-v1\0${token}`).digest('hex').slice(0, 24);
  return `auth:${digest}`;
}

/** Compute a deterministic filesystem-safe cache key isolated by auth context. */
export function cacheKeyFor(url, method = 'GET', accept = DEFAULT_ACCEPT, authContext = 'no-auth') {
  return createHash('sha256')
    .update(`${method.toUpperCase()}\0${authContext}\0${url}\0${accept}`)
    .digest('hex');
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

function extractRateLimit(headers) {
  const num = (name) => (headers.get(name) !== null ? Number(headers.get(name)) : null);
  return {
    remaining: num('x-ratelimit-remaining'),
    limit: num('x-ratelimit-limit'),
    reset: num('x-ratelimit-reset'),
    retryAfter: num('retry-after'),
  };
}

/** Perform a cached GitHub API GET request with auth isolation, origin checks, TTL, and ETag revalidation. */
export async function cachedGhApi(endpoint, options = {}) {
  const {
    ttl = DEFAULT_TTL_SECONDS,
    cacheDir = resolveCacheDir(),
    apiBase = process.env.GH_CACHE_API_BASE || DEFAULT_API_BASE,
    accept = DEFAULT_ACCEPT,
    token: explicitToken,
    noAuth = false,
    allowStaleOnRateLimit = true,
    allowUntrustedAuthOriginForTests = false,
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
  } = options;

  if (!Number.isFinite(ttl) || ttl < 0) {
    throw new Error(`Invalid TTL "${ttl}": expected a non-negative number of seconds`);
  }

  const url = resolveEndpointUrl(endpoint, apiBase);
  const resolvedToken = resolveAuthToken({ token: explicitToken, noAuth });
  if (resolvedToken) {
    assertTrustedAuthOrigin(url, { allowUntrustedAuthOriginForTests });
  }

  const authContext = authContextKeyFor(resolvedToken, noAuth);
  const key = cacheKeyFor(url, 'GET', accept, authContext);
  ensurePrivateDir(cacheDir);
  ensurePrivateDir(join(cacheDir, 'entries'));
  const entryPath = join(cacheDir, 'entries', `${key}.json`);
  const cached = readEntry(entryPath);

  if (cached && cached.authContext === authContext && ttl > 0 && now() - cached.verifiedAt < ttl * 1000) {
    recordStat(cacheDir, 'hits');
    return {
      status: cached.status ?? 200, body: cached.body, etag: cached.etag ?? null,
      source: 'ttl-hit', stale: false, rateLimit: null, cacheKey: key,
    };
  }

  const headers = { Accept: accept, 'User-Agent': 'ifc-lite-gh-cache', 'X-GitHub-Api-Version': '2022-11-28' };
  if (resolvedToken) headers.Authorization = `Bearer ${resolvedToken}`;
  const usableCached = cached && cached.authContext === authContext ? cached : null;
  if (usableCached?.etag) headers['If-None-Match'] = usableCached.etag;
  else if (usableCached?.lastModified) headers['If-Modified-Since'] = usableCached.lastModified;

  let res;
  try {
    res = await fetchImpl(url, { method: 'GET', headers });
  } catch (err) {
    recordStat(cacheDir, 'errors');
    throw new Error(`GitHub API request failed for ${url}: ${redactSecrets(err.message, resolvedToken)}`);
  }

  const rateLimit = extractRateLimit(res.headers);

  if (res.status === 304 && usableCached) {
    const refreshed = {
      ...usableCached,
      etag: res.headers.get('etag') || usableCached.etag || null,
      lastModified: res.headers.get('last-modified') || usableCached.lastModified || null,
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
    if (usableCached && allowStaleOnRateLimit) {
      if (typeof res.body?.cancel === 'function') {
        await res.body.cancel().catch((cancelErr) => {
          // swallow-ok: releasing unused 403/429 body stream before returning stale cache
          void cancelErr;
        });
      }
      return {
        status: res.status, body: usableCached.body, etag: usableCached.etag ?? null,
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
    url, authContext, status: res.status, etag, lastModified,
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
  if (result.warning) io.err.write(`WARNING: ${redactSecrets(result.warning)}\n`);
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
