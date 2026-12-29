/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { atomicWriteFile, withFileLock } from './lib/gh-cache-store.mjs';
import {
  assertTrustedAuthOrigin,
  cachedGhApi,
  clearCache,
  isTrustedGitHubApiOrigin,
  readStats,
  redactSecrets,
  resolveCacheDir,
  resolveEndpointUrl,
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

test('authenticated requests are confined strictly to trusted https://api.github.com origin', async () => {
  assert.equal(isTrustedGitHubApiOrigin('https://api.github.com/repos/a/b'), true);
  assert.equal(isTrustedGitHubApiOrigin('http://api.github.com/repos/a/b'), false);
  assert.equal(isTrustedGitHubApiOrigin('https://api.github.com:8443/repos/a/b'), false);
  assert.equal(isTrustedGitHubApiOrigin('https://api.github.com.evil.example/repos/a/b'), false);
  assert.equal(isTrustedGitHubApiOrigin('https://user:pass@api.github.com/repos/a/b'), false);
  assert.equal(isTrustedGitHubApiOrigin('http://127.0.0.1:8080/repos/a/b'), false);

  assert.throws(() => assertTrustedAuthOrigin('http://api.github.com/repos/a/b'), /untrusted origin/i);
  assert.throws(() => assertTrustedAuthOrigin('https://evil.example/repos/a/b'), /untrusted origin/i);
  assert.throws(() => resolveEndpointUrl('https://evil.example/steal', 'https://api.github.com'), /cross-origin/i);
  assert.throws(() => resolveEndpointUrl('https://user:pass@api.github.com/repos/a/b', 'https://api.github.com'), /embedded credentials/i);

  await withTempCache(async (cacheDir) => {
    let sawFetch = false;
    await withMockServer((req, res) => {
      sawFetch = true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    }, async (apiBase) => {
      // Sending a token to non-GitHub http://127.0.0.1 MUST fail before any network call.
      await assert.rejects(
        () => cachedGhApi('repos/acme/private', { cacheDir, apiBase, token: 'ghp_LEAKTEST1234567890' }),
        /Refusing to send GitHub credentials to untrusted origin/i,
      );
      assert.equal(sawFetch, false, 'untrusted origin must be rejected before fetch');

      // Cross-origin full URL passed as endpoint MUST also fail before fetch.
      await assert.rejects(
        () => cachedGhApi('https://evil.example/exfil', { cacheDir, apiBase: 'https://api.github.com', token: 'ghp_LEAKTEST1234567890' }),
        /cross-origin/i,
      );
      assert.equal(sawFetch, false);
    });
  });
});

test('cache entries are isolated by authentication context before TTL lookup (auth A vs auth B vs no-auth)', async () => {
  await withTempCache(async (cacheDir) => {
    let fakeNow = 1_700_000_000_000;
    const seenAuth = [];
    const tokenA = 'ghp_ALICETOKEN111111111111';
    const tokenB = 'ghp_BOBTOKEN22222222222222';

    await withMockServer((req, res) => {
      const auth = req.headers.authorization || 'none';
      seenAuth.push(auth);
      if (auth === `Bearer ${tokenA}`) {
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"etag-a"' });
        res.end(JSON.stringify({ viewer: 'alice', secret: true }));
        return;
      }
      if (auth === `Bearer ${tokenB}`) {
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"etag-b"' });
        res.end(JSON.stringify({ viewer: 'bob', secret: false }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"etag-anon"' });
      res.end(JSON.stringify({ viewer: 'anonymous', secret: false }));
    }, async (apiBase) => {
      const common = { cacheDir, apiBase, ttl: 60, now: () => fakeNow, allowUntrustedAuthOriginForTests: true };

      // Prime cache as Alice (authenticated).
      const alice1 = await cachedGhApi('repos/acme/repo', { ...common, token: tokenA });
      assert.equal(alice1.source, 'network');
      assert.equal(JSON.parse(alice1.body).viewer, 'alice');

      // Unauthenticated caller within Alice's TTL MUST NOT receive Alice's cached private body.
      const anon1 = await cachedGhApi('repos/acme/repo', { ...common, noAuth: true });
      assert.equal(anon1.source, 'network');
      assert.equal(JSON.parse(anon1.body).viewer, 'anonymous');

      // Different authenticated token (Bob) within Alice's TTL MUST NOT receive Alice's body.
      const bob1 = await cachedGhApi('repos/acme/repo', { ...common, token: tokenB });
      assert.equal(bob1.source, 'network');
      assert.equal(JSON.parse(bob1.body).viewer, 'bob');

      // Repeat calls for each context hit ONLY their own isolated TTL cache.
      const alice2 = await cachedGhApi('repos/acme/repo', { ...common, token: tokenA });
      const anon2 = await cachedGhApi('repos/acme/repo', { ...common, noAuth: true });
      assert.equal(alice2.source, 'ttl-hit');
      assert.equal(JSON.parse(alice2.body).viewer, 'alice');
      assert.equal(anon2.source, 'ttl-hit');
      assert.equal(JSON.parse(anon2.body).viewer, 'anonymous');
      assert.equal(seenAuth.length, 3);

      // Verify private permissions and zero token plaintext on disk.
      if (process.platform !== 'win32') {
        assert.equal(statSync(cacheDir).mode & 0o777, 0o700);
        assert.equal(statSync(join(cacheDir, 'entries')).mode & 0o777, 0o700);
      }
      for (const f of readdirSync(join(cacheDir, 'entries'))) {
        const entryPath = join(cacheDir, 'entries', f);
        if (process.platform !== 'win32') {
          assert.equal(statSync(entryPath).mode & 0o777, 0o600);
        }
        const raw = readFileSync(entryPath, 'utf8');
        assert.equal(raw.includes(tokenA), false);
        assert.equal(raw.includes(tokenB), false);
      }
    });
  });
});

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

      fakeNow += 10_000;
      const second = await cachedGhApi('repos/acme/demo/actions/runs', opts);
      assert.equal(second.source, 'ttl-hit');
      assert.equal(JSON.parse(second.body).seq, 1);
      assert.equal(networkCalls, 1);

      fakeNow += 19_000;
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

      fakeNow += 20_000;
      const second = await cachedGhApi('/repos/acme/demo/actions/runs/42', opts);
      assert.equal(second.status, 304);
      assert.equal(second.source, 'not-modified');
      assert.equal(JSON.parse(second.body).runId, 42);
      assert.equal(seenIfNoneMatch[0], null);
      assert.equal(seenIfNoneMatch[1], '"etag-run-42"');
      assert.equal(networkCalls, 2);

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

test('403 rate limit falls back to stale cache for same auth context and redacts tokens on errors', async () => {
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
        res.end(JSON.stringify({ message: `API rate limit exceeded for Bearer ${secretToken}` }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"cached-v1"' });
      res.end(JSON.stringify({ cached: true, runs: [101] }));
    }, async (apiBase) => {
      const opts = {
        cacheDir, apiBase, ttl: 5, token: secretToken,
        now: () => fakeNow, allowUntrustedAuthOriginForTests: true,
      };

      const ok = await cachedGhApi('repos/acme/demo/actions/runs', opts);
      assert.equal(ok.status, 200);

      rateLimited = true;
      fakeNow += 10_000;
      const staleRes = await cachedGhApi('repos/acme/demo/actions/runs', opts);
      assert.equal(staleRes.stale, true);
      assert.equal(staleRes.status, 403);
      assert.equal(staleRes.source, 'stale-on-403');
      assert.deepEqual(JSON.parse(staleRes.body), { cached: true, runs: [101] });

      // Different auth context (noAuth) MUST NOT get stale authenticated body on 403.
      await assert.rejects(
        () => cachedGhApi('repos/acme/demo/actions/runs', { cacheDir, apiBase, ttl: 5, noAuth: true, now: () => fakeNow }),
        (err) => {
          assert.equal(err.status, 403);
          assert.equal(err.message.includes(secretToken), false);
          return true;
        },
      );

      // Uncached authenticated endpoint under 403 -> clear error with redacted token.
      await assert.rejects(
        () => cachedGhApi('repos/acme/demo/actions/runs/uncached', opts),
        (err) => {
          assert.equal(err.status, 403);
          assert.match(err.message, /rate limit \(403\)/i);
          assert.equal(err.message.includes(secretToken), false, 'token must never leak into error message');
          return true;
        },
      );
    });
  });
});

test('CLI supports --stats, --clear, cache directory resolution, lock timeout safety, and token/Bearer redaction', async () => {
  assert.equal(resolveCacheDir(undefined, { XDG_CACHE_HOME: '/custom/xdg' }), join('/custom/xdg', 'ifc-gh-cache'));
  assert.match(resolveCacheDir(undefined, {}), /ifc-gh-cache-/);
  assert.equal(redactSecrets('token ghp_abc123XYZ leaked', 'ghp_abc123XYZ'), 'token [REDACTED] leaked');
  assert.equal(redactSecrets('Authorization: Bearer opaque.secret.value'), 'Authorization: Bearer [REDACTED]');

  await withTempCache(async (cacheDir) => {
    const busyLock = join(cacheDir, 'busy.lock');
    writeFileSync(busyLock, 'own:other:1:deadbeef\n');
    let ranUnlocked = false;
    assert.equal(
      withFileLock(busyLock, () => { ranUnlocked = true; return 1; }, { maxWaitMs: 25, skipOnTimeout: true }),
      undefined,
    );
    assert.equal(ranUnlocked, false, 'withFileLock must never run fn unlocked on timeout');
    assert.throws(
      () => withFileLock(busyLock, () => { ranUnlocked = true; }, { maxWaitMs: 25 }),
      /Timed out/i,
    );
    assert.equal(ranUnlocked, false);

    // Expired/slow holder must NOT delete a successor's lock on release.
    const ownedLock = join(cacheDir, 'owned.lock');
    withFileLock(ownedLock, () => {
      // Simulate another process reaping our expired lock and acquiring its own fresh owner token.
      rmSync(ownedLock);
      writeFileSync(ownedLock, 'own:successor:2:cafebabe\n', { mode: 0o600 });
    });
    assert.equal(existsSync(ownedLock), true, 'expired holder must not unlink successor lock');
    assert.equal(readFileSync(ownedLock, 'utf8').trim(), 'own:successor:2:cafebabe');

    // Stale lock is reaped atomically and leaves no .reap or .claim artifacts.
    const staleLock = join(cacheDir, 'stale.lock');
    writeFileSync(staleLock, 'own:dead:0:00000000\n', { mode: 0o600 });
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(staleLock, oldTime, oldTime);
    let acquiredAfterReap = false;
    withFileLock(staleLock, () => { acquiredAfterReap = true; }, { staleMs: 100 });
    assert.equal(acquiredAfterReap, true);
    assert.equal(existsSync(staleLock), false);
    assert.equal(existsSync(`${staleLock}.reap`), false);

    // atomicWriteFile must enforce 0600 on the written file without chmod'ing a pre-existing arbitrary parent dir.
    const sharedParent = join(cacheDir, 'shared-parent');
    mkdirSync(sharedParent, { mode: 0o755 });
    if (process.platform !== 'win32') chmodSync(sharedParent, 0o755);
    const outFile = join(sharedParent, 'state.json');
    atomicWriteFile(outFile, '{"ok":true}\n');
    if (process.platform !== 'win32') {
      assert.equal(statSync(sharedParent).mode & 0o777, 0o755, 'must not chmod pre-existing arbitrary parent dir');
      assert.equal(statSync(outFile).mode & 0o777, 0o600, 'written file must remain 0600');
    }
  });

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
