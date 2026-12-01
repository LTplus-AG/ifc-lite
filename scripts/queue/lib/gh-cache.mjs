/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Read-only `gh api` wrapper for the queue replay collector (build plan C-10).
 *
 * - GET and GraphQL queries only: the wrapper refuses any other method, so the
 *   collector cannot write to GitHub by accident.
 * - Every response is cached on disk under `cacheDir`, keyed by the request,
 *   so a rerun costs no API calls.
 * - It reads `rate_limit` before a burst and sleeps until the reset when the
 *   remaining budget drops below `reserve`; a 403/429 retries with backoff.
 *
 * `gh` holds the token; this file never reads or prints it.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const execFileP = promisify(execFile);

/** Runs `fn` over `items` with at most `limit` in flight; results keep input order. */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export class GhCache {
  /**
   * @param {{ cacheDir: string, reserve?: number, log?: (s: string) => void, offline?: boolean }} opts
   */
  constructor({ cacheDir, reserve = 200, log = () => {}, offline = false }) {
    this.cacheDir = cacheDir;
    this.reserve = reserve;
    this.log = log;
    this.offline = offline;
    this.calls = 0;
    this.hits = 0;
    this.budget = { core: null, graphql: null };
    mkdirSync(cacheDir, { recursive: true });
  }

  keyFor(kind, payload) {
    return createHash('sha256').update(`${kind}\n${payload}`).digest('hex').slice(0, 32);
  }

  readCache(key) {
    const file = join(this.cacheDir, `${key}.json`);
    if (!existsSync(file)) return undefined;
    this.hits += 1;
    return JSON.parse(readFileSync(file, 'utf8'));
  }

  writeCache(key, value) {
    writeFileSync(join(this.cacheDir, `${key}.json`), JSON.stringify(value));
  }

  async waitForBudget(resource) {
    // GraphQL calls cost several points each, so the local count is only a
    // hint: the real budget is re-read every 50 calls.
    const b = this.budget[resource];
    if (b && b.remaining > this.reserve && b.calls < 50) {
      b.remaining -= 1;
      b.calls += 1;
      return;
    }
    const out = JSON.parse(await this.run(['api', 'rate_limit']));
    const r = out.resources[resource];
    this.budget[resource] = { remaining: r.remaining, reset: r.reset, calls: 0 };
    if (r.remaining <= this.reserve) {
      const waitMs = Math.max(0, r.reset * 1000 - Date.now()) + 5_000;
      this.log(`rate limit: ${resource} has ${r.remaining} left; sleeping ${Math.round(waitMs / 1000)} s until reset`);
      await sleep(waitMs);
      this.budget[resource] = null;
    }
  }

  async run(args, input) {
    const child = execFileP('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (input !== undefined) child.child.stdin.end(input);
    const { stdout } = await child;
    return stdout;
  }

  async withRetry(fn) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await fn();
      } catch (err) {
        const text = String(err?.stderr ?? err?.message ?? err);
        const retryable = /HTTP 403|HTTP 429|HTTP 50[0-9]|rate limit|timeout|stream error|ECONNRESET|EOF|connection reset/i.test(text);
        if (!retryable || attempt >= 5) throw err;
        if (/rate limit/i.test(text) && !/secondary/i.test(text)) {
          await this.sleepUntilReset();
          continue;
        }
        const waitMs = 2 ** attempt * 15_000;
        this.log(`gh api retry ${attempt + 1} in ${waitMs / 1000} s: ${text.split('\n')[0].slice(0, 160)}`);
        await sleep(waitMs);
      }
    }
  }

  /**
   * A rate limit refused the call (the budget is shared with other tools):
   * sleep until the exhausted hourly resource resets, or a minute when the
   * hourly budget is intact (GitHub's per-minute GraphQL point limit).
   */
  async sleepUntilReset() {
    const out = JSON.parse(await this.run(['api', 'rate_limit']));
    const resets = ['core', 'graphql'].map((k) => out.resources[k]).filter((r) => r.remaining < this.reserve).map((r) => r.reset * 1000);
    // Hourly budget intact: it was the per-minute GraphQL point limit, so a minute is enough.
    const waitMs = resets.length ? Math.max(...resets) - Date.now() + 5_000 : 65_000;
    this.log(`rate limit exhausted; sleeping ${Math.round(waitMs / 1000)} s until reset`);
    this.budget = { core: null, graphql: null };
    await sleep(Math.max(waitMs, 5_000));
  }

  /** GET `endpoint` (relative REST path, query string included). */
  async get(endpoint) {
    const key = this.keyFor('GET', endpoint);
    const cached = this.readCache(key);
    if (cached !== undefined) return cached;
    if (this.offline) throw new Error(`offline and not cached: GET ${endpoint}`);
    await this.waitForBudget('core');
    this.calls += 1;
    const text = await this.withRetry(() => this.run(['api', '--method', 'GET', endpoint]));
    const value = JSON.parse(text);
    this.writeCache(key, value);
    return value;
  }

  /** GraphQL query (read-only: a `mutation` is refused). */
  async graphql(query, variables = {}) {
    if (/^\s*mutation\b/.test(query)) throw new Error('GhCache.graphql: mutations are refused');
    const body = JSON.stringify({ query, variables });
    const key = this.keyFor('GRAPHQL', body);
    const cached = this.readCache(key);
    if (cached !== undefined) return cached;
    if (this.offline) throw new Error('offline and not cached: graphql');
    await this.waitForBudget('graphql');
    this.calls += 1;
    const text = await this.withRetry(() => this.run(['api', 'graphql', '--input', '-'], body));
    const value = JSON.parse(text);
    if (value.errors?.length) throw new Error(`graphql: ${JSON.stringify(value.errors).slice(0, 500)}`);
    this.writeCache(key, value);
    return value;
  }
}
