/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  cachedGhApi,
  clearCache,
  readStats,
  redactSecrets,
  resolveCacheDir,
  runCli,
} from './gh-cache.mjs';

function withTempCache(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ifclite-gh-cache-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

async function withMockServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('TTL cache hit serves from disk with zero network calls', async () => {
  await withTempCache(async (cacheDir) => {
    let networkCalls = 0;
    let fakeNow = 1_700_000_000_000;

    await withMockServer((req, res) => {
      networkCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"v1"' });
      res.end(JSON.stringify({ ok: true, seq: networkCalls }));
    }, async (apiBase) => {
      const opts = { cacheDir, apiBase, ttl: 30, noAuth: true, now: () => fakeNow };
      const first = await cachedGhApi('repos/acme/demo/actions/runs', opts);
      assert.equal(first.status, 200);
      assert.equal(first.source, 'network');
      assert.equal(JSON.parse(first.body).seq, 1);

      fakeNow += 10_000; // still within 30s TTL
      const second = await cachedGhApi('repos/acme/demo/actions/runs', opts);
      assert.equal(second.source, 'ttl-hit');
      assert.equal(JSON.parse(second.body).seq, 1);
      assert.equal(networkCalls, 1);

      fakeNow += 19_000; // 29s elapsed, still within 30s TTL
      const third = await cachedGhApi('repos/acme/demo/actions/runs', opts);
      assert.equal(third.source, 'ttl-hit');
      assert.equal(networkCalls, 1);

      const stats = readStats(cacheDir);
      assert.equal(stats.fetched200, 1);
      assert.equal(stats.hits, 2);
      assert.equal(stats.revalidated304, 0);
    });
  });
});

test('post-TTL sends If-None-Match, handles 304 Not Modified, keeps body and refreshes TTL', async () => {
  await withTempCache(async (cacheDir) => {
    let networkCalls = 0;
    const seenIfNoneMatch = [];
    let fakeNow = 1_700_000_000_000;

    await withMockServer((req, res) => {
      networkCalls += 1;
      seenIfNoneMatch.push(req.headers['if-none-match'] || null);
      if (req.headers['if-none-match'] === '"etag-run-42"') {
        res.writeHead(304, { ETag: '"etag-run-42"', 'x-ratelimit-remaining': '4999' });
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        ETag: '"etag-run-42"',
        'x-ratelimit-remaining': '4999',
      });
      res.end(JSON.stringify({ runId: 42, status: 'in_progress' }));
    }, async (apiBase) => {
      const opts = { cacheDir, apiBase, ttl: 15, noAuth: true, now: () => fakeNow };

      const first = await cachedGhApi('/repos/acme/demo/actions/runs/42', opts);
      assert.equal(first.status, 200);
      assert.equal(first.etag, '"etag-run-42"');

      // Advance past TTL -> sends If-None-Match -> receives 304.
      fakeNow += 20_000;
      const second = await cachedGhApi('/repos/acme/demo/actions/runs/42', opts);
      assert.equal(second.status, 304);
      assert.equal(second.source, 'not-modified');
      assert.equal(JSON.parse(second.body).runId, 42);
      assert.equal(seenIfNoneMatch[0], null);
      assert.equal(seenIfNoneMatch[1], '"etag-run-42"');
      assert.equal(networkCalls, 2);

      // Refresh timestamp means a call 5s later is a pure disk TTL hit (0 network).
      fakeNow += 5_000;
      const third = await cachedGhApi('/repos/acme/demo/actions/runs/42', opts);
      assert.equal(third.source, 'ttl-hit');
      assert.equal(networkCalls, 2);

      const stats = readStats(cacheDir);
      assert.equal(stats.fetched200, 1);
      assert.equal(stats.revalidated304, 1);
      assert.equal(stats.hits, 1);
    });
  });
});

test('post-TTL 200 response updates cached body and ETag', async () => {
  await withTempCache(async (cacheDir) => {
    let version = 1;
    let fakeNow = 1_700_000_000_000;

    await withMockServer((req, res) => {
      const currentEtag = `"v${version}"`;
      if (req.headers['if-none-match'] === currentEtag) {
        res.writeHead(304, { ETag: currentEtag });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: currentEtag });
      res.end(JSON.stringify({ version, status: version === 1 ? 'queued' : 'completed' }));
    }, async (apiBase) => {
      const opts = { cacheDir, apiBase, ttl: 10, noAuth: true, now: () => fakeNow };

      const r1 = await cachedGhApi('repos/acme/demo/actions/runs/9', opts);
      assert.equal(JSON.parse(r1.body).status, 'queued');
      assert.equal(r1.etag, '"v1"');

      version = 2;
      fakeNow += 15_000;
      const r2 = await cachedGhApi('repos/acme/demo/actions/runs/9', opts);
      assert.equal(r2.status, 200);
      assert.equal(r2.source, 'network');
      assert.equal(r2.etag, '"v2"');
      assert.equal(JSON.parse(r2.body).status, 'completed');

      fakeNow += 15_000;
      const r3 = await cachedGhApi('repos/acme/demo/actions/runs/9', opts);
      assert.equal(r3.status, 304);
      assert.equal(r3.source, 'not-modified');
      assert.equal(JSON.parse(r3.body).version, 2);

      const stats = readStats(cacheDir);
      assert.equal(stats.fetched200, 2);
      assert.equal(stats.revalidated304, 1);
    });
  });
});

test('concurrent requests never corrupt cache files or lose stats', async () => {
  await withTempCache(async (cacheDir) => {
    let seq = 0;

    await withMockServer((req, res) => {
      seq += 1;
      const body = JSON.stringify({ path: req.url, seq, pad: 'x'.repeat(2048) });
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"e-${seq}"` });
        res.end(body);
      }, 5);
    }, async (apiBase) => {
      const calls = [];
      for (let i = 0; i < 16; i += 1) {
        const endpoint = i % 2 === 0 ? 'repos/acme/demo/runs/shared' : `repos/acme/demo/runs/${i}`;
        calls.push(cachedGhApi(endpoint, { cacheDir, apiBase, ttl: 0, noAuth: true }));
      }
      const results = await Promise.all(calls);
      assert.equal(results.length, 16);
      for (const r of results) {
        const parsed = JSON.parse(r.body);
        assert.equal(parsed.pad.length, 2048);
      }

      // Every persisted cache entry on disk must be valid JSON with no lingering .tmp files.
      const files = readdirSync(join(cacheDir, 'entries'));
      assert.ok(files.length > 0);
      for (const f of files) {
        assert.equal(f.endsWith('.json'), true, `unexpected leftover temp file: ${f}`);
        const parsed = JSON.parse(readFileSync(join(cacheDir, 'entries', f), 'utf8'));
        assert.equal(typeof parsed.body, 'string');
        assert.equal(JSON.parse(parsed.body).pad.length, 2048);
      }

      const stats = readStats(cacheDir);
      assert.equal(stats.fetched200 + stats.revalidated304, 16);
    });
  });
});

test('403 rate limit falls back to stale cache when cached, or throws clean error when uncached', async () => {
  await withTempCache(async (cacheDir) => {
    let rateLimited = false;
    let fakeNow = 1_700_000_000_000;
    const secretToken = 'ghp_SUPERSECRETTOKEN1234567890';

    await withMockServer((req, res) => {
      if (rateLimited) {
        res.writeHead(403, {
          'Content-Type': 'application/json',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Math.floor((fakeNow + 600_000) / 1000)),
        });
        res.end(JSON.stringify({ message: `API rate limit exceeded for ${secretToken}` }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"cached-v1"' });
      res.end(JSON.stringify({ cached: true, runs: [101] }));
    }, async (apiBase) => {
      const opts = { cacheDir, apiBase, ttl: 5, token: secretToken, now: () => fakeNow };

      // Prime cache.
      const ok = await cachedGhApi('repos/acme/demo/actions/runs', opts);
      assert.equal(ok.status, 200);

      // Verify token is never persisted on disk.
      const entryFiles = readdirSync(join(cacheDir, 'entries'));
      for (const f of entryFiles) {
        const raw = readFileSync(join(cacheDir, 'entries', f), 'utf8');
        assert.equal(raw.includes(secretToken), false);
      }

      // Now expire TTL and trigger 403 -> clean stale fallback.
      rateLimited = true;
      fakeNow += 10_000;
      const staleRes = await cachedGhApi('repos/acme/demo/actions/runs', opts);
      assert.equal(staleRes.stale, true);
      assert.equal(staleRes.status, 403);
      assert.equal(staleRes.source, 'stale-on-403');
      assert.deepEqual(JSON.parse(staleRes.body), { cached: true, runs: [101] });
      assert.match(staleRes.warning, /rate limit \(403\)/i);

      // Uncached endpoint under 403 -> clear error with redacted token.
      await assert.rejects(
        () => cachedGhApi('repos/acme/demo/actions/runs/uncached', opts),
        (err) => {
          assert.equal(err.status, 403);
          assert.match(err.message, /rate limit \(403\)/i);
          assert.equal(err.message.includes(secretToken), false, 'token must never leak into error message');
          return true;
        },
      );

      const stats = readStats(cacheDir);
      assert.equal(stats.rateLimited403, 2);
    });
  });
});

test('CLI supports --stats, --clear, cache directory resolution, and token redaction', async () => {
  assert.equal(resolveCacheDir(undefined, { XDG_CACHE_HOME: '/custom/xdg' }), '/custom/xdg/ifc-gh-cache');
  assert.match(resolveCacheDir(undefined, {}), /ifc-gh-cache-/);
  assert.equal(redactSecrets('token ghp_abc123XYZ leaked', 'ghp_abc123XYZ'), 'token [REDACTED] leaked');

  await withTempCache(async (cacheDir) => {
    await withMockServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"cli-1"' });
      res.end(JSON.stringify({ ok: true }));
    }, async (apiBase) => {
      let stdout = '';
      let stderr = '';
      const io = {
        out: { write(s) { stdout += s; } },
        err: { write(s) { stderr += s; } },
      };

      const code1 = await runCli(['repos/acme/demo/ping', '--cache-dir', cacheDir, '--api-base', apiBase, '--no-auth'], io);
      assert.equal(code1, 0, stderr);
      assert.deepEqual(JSON.parse(stdout), { ok: true });

      stdout = '';
      const code2 = await runCli(['--stats', '--json', '--cache-dir', cacheDir], io);
      assert.equal(code2, 0);
      const stats = JSON.parse(stdout);
      assert.equal(stats.fetched200, 1);

      stdout = '';
      const code3 = await runCli(['--clear', '--cache-dir', cacheDir], io);
      assert.equal(code3, 0);
      assert.match(stdout, /Cleared cache/);
      assert.equal(readStats(cacheDir).fetched200, 0);

      clearCache(cacheDir);
    });
  });
});
