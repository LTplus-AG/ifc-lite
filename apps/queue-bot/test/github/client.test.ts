/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { pemToPkcs8Der, signAppJwt, importAppPrivateKey } from '../../src/github/app-jwt.js';
import { GitHubClient } from '../../src/github/client.js';
import type { GitHubClientOptions } from '../../src/github/client-types.js';
import { BudgetExceededError, GitHubApiError, GitHubGraphQLError, GitHubTransportError, RateLimitError } from '../../src/github/errors.js';
import { FakeGitHub, TOKEN, harness, type FakeResponse } from './fake-github.js';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PKCS8_PEM = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const PKCS1_PEM = keys.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const PUBLIC_PEM = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

function decodeJwt(jwt: string): { header: unknown; payload: Record<string, number | string>; valid: boolean } {
  const [h, p, s] = jwt.split('.');
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${h}.${p}`);
  return {
    header: JSON.parse(Buffer.from(h, 'base64url').toString()),
    payload: JSON.parse(Buffer.from(p, 'base64url').toString()),
    valid: verifier.verify(PUBLIC_PEM, Buffer.from(s, 'base64url')),
  };
}

describe('App JWT', () => {
  it('signs RS256 with a PKCS#8 key and back-dates iat', async () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const jwt = await signAppJwt(await importAppPrivateKey(PKCS8_PEM), '12345', now);
    const { header, payload, valid } = decodeJwt(jwt);
    expect(valid).toBe(true);
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(payload).toEqual({ iss: '12345', iat: now / 1000 - 60, exp: now / 1000 + 540 });
  });

  it('accepts the PKCS#1 key GitHub hands out, and a single-line secret with literal \\n', async () => {
    const singleLine = PKCS1_PEM.trim().replace(/\n/g, '\\n');
    const jwt = await signAppJwt(await importAppPrivateKey(singleLine), '1', Date.now());
    expect(decodeJwt(jwt).valid).toBe(true);
    expect(Buffer.from(pemToPkcs8Der(PKCS1_PEM))).toEqual(
      Buffer.from(pemToPkcs8Der(PKCS8_PEM)),
    );
  });

  it('rejects non-PEM input without echoing it', () => {
    expect(() => pemToPkcs8Der('not-a-key-secret-material')).toThrow(/not a PEM block/);
    expect(() => pemToPkcs8Der('not-a-key-secret-material')).not.toThrow(/secret-material/);
  });
});

describe('installation token', () => {
  function appHarness(tokenBodies: Array<{ token: string; expires_at: string }>, options: Partial<GitHubClientOptions> = {}) {
    const gh = new FakeGitHub();
    const clock = { now: Date.parse('2026-12-01T12:00:00Z') };
    gh.on('POST', '/app/installations/77/access_tokens', ...tokenBodies.map((body) => ({ status: 201, body })));
    gh.on('GET', '/rate_limit', { status: 200, body: {} });
    const client = new GitHubClient({
      auth: { kind: 'app', appId: '42', privateKeyPem: PKCS8_PEM, installationId: 77 },
      fetch: gh.fetch,
      now: () => clock.now,
      ...options,
    });
    return { gh, clock, client };
  }
  const inOneHour = '2026-12-01T13:00:00Z';

  it('exchanges an App JWT once and reuses the token for under 50 minutes', async () => {
    const { gh, clock, client } = appHarness([
      { token: 'tok-1', expires_at: inOneHour },
      { token: 'tok-2', expires_at: '2026-12-01T14:00:00Z' },
    ]);
    await client.get('/rate_limit', { cache: false });
    clock.now += 49 * 60 * 1000;
    await client.get('/rate_limit', { cache: false });
    expect(gh.calls('POST', /access_tokens$/)).toHaveLength(1);
    const exchange = gh.calls('POST', /access_tokens$/)[0];
    expect(decodeJwt(exchange.headers.authorization.replace('Bearer ', '')).payload.iss).toBe('42');
    expect(gh.apiRequests.map((r) => r.headers.authorization)).toEqual(['Bearer tok-1', 'Bearer tok-1']);

    clock.now += 2 * 60 * 1000; // 51 min after the first exchange
    await client.get('/rate_limit', { cache: false });
    expect(gh.calls('POST', /access_tokens$/)).toHaveLength(2);
    expect(gh.apiRequests.at(-1)?.headers.authorization).toBe('Bearer tok-2');
    expect(client.stats.tokenRequests).toBe(2);
  });

  it('refreshes early when GitHub expires the token sooner', async () => {
    const { gh, clock, client } = appHarness([
      { token: 'tok-1', expires_at: '2026-12-01T12:20:00Z' },
      { token: 'tok-2', expires_at: inOneHour },
    ]);
    await client.get('/rate_limit', { cache: false });
    clock.now += 16 * 60 * 1000; // inside the 5-minute expiry margin
    await client.get('/rate_limit', { cache: false });
    expect(gh.calls('POST', /access_tokens$/)).toHaveLength(2);
  });

  it('shares one in-flight exchange between concurrent requests', async () => {
    const { gh, client } = appHarness([{ token: 'tok-1', expires_at: inOneHour }]);
    await Promise.all([client.get('/rate_limit', { cache: false }), client.get('/rate_limit', { cache: false })]);
    expect(gh.calls('POST', /access_tokens$/)).toHaveLength(1);
  });

  it('drops a rejected token and retries once with a fresh one', async () => {
    const gh = new FakeGitHub();
    gh.on('POST', '/app/installations/77/access_tokens',
      { status: 201, body: { token: 'tok-old', expires_at: inOneHour } },
      { status: 201, body: { token: 'tok-new', expires_at: inOneHour } });
    gh.on('GET', '/repos/a/b', { status: 401, body: { message: 'Bad credentials' } }, { status: 200, body: { ok: true } });
    const client = new GitHubClient({ auth: { kind: 'app', appId: '42', privateKeyPem: PKCS8_PEM, installationId: 77 }, fetch: gh.fetch });
    const res = await client.get<{ ok: boolean }>('/repos/a/b');
    expect(res.data.ok).toBe(true);
    expect(gh.apiRequests.map((r) => r.headers.authorization)).toEqual(['Bearer tok-old', 'Bearer tok-new']);
  });

  // read-runs prices a page at maxSendsPerGet (#13654): it must be the most one GET can spend.
  it.each([undefined, 5])('spends exactly maxSendsPerGet on a GET in the worst case (maxRetries %s)', async (maxRetries) => {
    const tokens = [{ token: 'tok-old', expires_at: inOneHour }, { token: 'tok-new', expires_at: inOneHour }];
    const { gh, client } = appHarness(tokens, { sleep: async () => {}, requestBudget: 100, maxRetries });
    // Every retry on a 502, then a 401 that forces one resend with a fresh token. The `?? 3` is the client default.
    const retries = maxRetries ?? 3;
    const bad = { status: 502, body: { message: 'Bad Gateway' } };
    gh.on('GET', '/repos/a/b', ...Array(retries).fill(bad), { status: 401, body: { message: 'Bad credentials' } }, { status: 200, body: { ok: true } });
    await client.get('/repos/a/b', { cache: false });
    expect(gh.calls('GET', '/repos/a/b')).toHaveLength(client.maxSendsPerGet);
    expect(100 - client.remainingBudget).toBe(client.maxSendsPerGet);
  });

  it('reports a failed exchange without leaking the JWT or key', async () => {
    const gh = new FakeGitHub();
    gh.on('POST', '/app/installations/77/access_tokens', { status: 401, body: { message: 'A JSON web token could not be decoded' } });
    const client = new GitHubClient({ auth: { kind: 'app', appId: '42', privateKeyPem: PKCS8_PEM, installationId: 77 }, fetch: gh.fetch });
    const error = await client.get('/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubApiError);
    const text = String((error as Error).message);
    expect(text).toContain('401');
    expect(text).not.toContain(gh.requests[0].headers.authorization.slice(7, 40));
    expect(text).not.toContain('PRIVATE KEY');
  });
});

describe('conditional GETs', () => {
  it('sends If-None-Match and serves a 304 from the ETag store', async () => {
    const { gh, client } = harness();
    gh.on('GET', '/repos/acme/widgets/pulls',
      { status: 200, body: [{ number: 1 }], headers: { etag: 'W/"abc"' } },
      { status: 304, headers: { etag: 'W/"abc"' } });
    const first = await client.get<Array<{ number: number }>>('/repos/acme/widgets/pulls', { query: { state: 'open' } });
    const second = await client.get<Array<{ number: number }>>('/repos/acme/widgets/pulls', { query: { state: 'open' } });
    expect(first.notModified).toBe(false);
    expect(second.notModified).toBe(true);
    expect(second.data).toEqual([{ number: 1 }]);
    expect(gh.requests[0].headers['if-none-match']).toBeUndefined();
    expect(gh.requests[1].headers['if-none-match']).toBe('W/"abc"');
    expect(client.stats).toMatchObject({ sent: 2, notModified: 1 });
  });

  it('restores the cached Link header on a 304 that omits it (#13196)', async () => {
    const { gh, client } = harness();
    const link = '<https://api.github.com/repos/acme/widgets/pulls?page=2>; rel="next", <https://api.github.com/repos/acme/widgets/pulls?page=2>; rel="last"';
    gh.on('GET', '/repos/acme/widgets/pulls', (req): FakeResponse => {
      if (new URL(req.url).searchParams.get('page') === '2') return { status: 200, body: [{ number: 2 }] };
      return req.headers['if-none-match'] === 'W/"p1"'
        ? { status: 304, headers: { etag: 'W/"p1"' } }
        : { status: 200, body: [{ number: 1 }], headers: { etag: 'W/"p1"', link } };
    });
    // Same URL as paginate()'s page one (`per_page=100`), so paginate() hits this cache entry.
    await client.get('/repos/acme/widgets/pulls', { query: { per_page: 100 } });
    const cached = await client.get('/repos/acme/widgets/pulls', { query: { per_page: 100 } });
    expect(cached.notModified).toBe(true);
    expect(cached.headers.get('link')).toBe(link);
    // paginate() gets a 304 for page one and still follows the restored `next`.
    const before = client.stats.notModified;
    expect(await client.paginate<{ number: number }>('/repos/acme/widgets/pulls')).toEqual([{ number: 1 }, { number: 2 }]);
    expect(client.stats.notModified).toBe(before + 1);
    expect(gh.requests.at(-2)?.headers['if-none-match']).toBe('W/"p1"');
  });

  it('stores a Link header a 304 carries, so a later bare 304 restores the newest one (#13196)', async () => {
    const { gh, client } = harness();
    const link = (n: number) => `<https://api.github.com/x?page=${n}>; rel="next"`;
    gh.on('GET', '/x',
      { status: 200, body: [], headers: { etag: '"e"', link: link(2) } },
      { status: 304, headers: { etag: '"e"', link: link(3) } },
      { status: 304, headers: { etag: '"e"' } });
    expect((await client.get('/x')).headers.get('link')).toBe(link(2));
    expect((await client.get('/x')).headers.get('link')).toBe(link(3));
    const bare = await client.get('/x');
    expect(bare.notModified).toBe(true);
    expect(bare.headers.get('link')).toBe(link(3));
    expect(gh.requests.map((r) => r.headers['if-none-match'])).toEqual([undefined, '"e"', '"e"']);
  });

  it('keeps a Link header the 304 itself carries', async () => {
    const { gh, client } = harness();
    const fresh = '<https://api.github.com/x?page=3>; rel="next"';
    gh.on('GET', '/x',
      { status: 200, body: [], headers: { etag: '"e"', link: '<https://api.github.com/x?page=2>; rel="next"' } },
      { status: 304, headers: { etag: '"e"', link: fresh } });
    await client.get('/x');
    expect((await client.get('/x')).headers.get('link')).toBe(fresh);
  });

  it('bypasses the store with cache: false', async () => {
    const { gh, client } = harness();
    gh.on('GET', '/repos/acme/widgets/git/ref/heads/main', { status: 200, body: { object: { sha: 'x' } }, headers: { etag: '"e"' } });
    await client.get('/repos/acme/widgets/git/ref/heads/main', { cache: false });
    await client.get('/repos/acme/widgets/git/ref/heads/main', { cache: false });
    expect(gh.requests.every((r) => r.headers['if-none-match'] === undefined)).toBe(true);
  });

  it('sends the API version, user agent and bearer token', async () => {
    const { gh, client } = harness();
    gh.on('GET', '/meta', { status: 200, body: {} });
    await client.get('/meta');
    expect(gh.requests[0].headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'ifc-lite-queue-bot',
      accept: 'application/vnd.github+json',
    });
  });
});

describe('rate limits', () => {
  it('does not retry partial GraphQL mutations or treat REST response data as GraphQL errors (#13354)', async () => {
    const { gh, client, sleeps } = harness();
    const body = { data: { updated: true }, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] };
    gh.on('POST', '/graphql', { status: 200, body, headers: { 'x-ratelimit-remaining': '0' } });
    gh.on('GET', '/meta', { status: 200, body });
    expect((await client.get('/meta')).data).toEqual(body);
    await expect(client.graphql('mutation { updated }')).rejects.toMatchObject({
      name: RateLimitError.name, kind: 'primary', retryAfterMs: 60000,
    });
    expect(gh.calls('POST', '/graphql')).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('waits out a secondary rate limit given by retry-after, then succeeds', async () => {
    const { gh, client, sleeps } = harness();
    gh.on('POST', '/repos/acme/widgets/git/refs',
      { status: 403, body: { message: 'You have exceeded a secondary rate limit' }, headers: { 'retry-after': '7' } },
      { status: 201, body: { ref: 'refs/heads/x' } });
    const res = await client.post('/repos/acme/widgets/git/refs', { ref: 'refs/heads/x', sha: 'a' });
    expect(res.status).toBe(201);
    expect(sleeps).toEqual([7000]);
    expect(client.stats.rateLimitWaits).toBe(1);
  });

  it('waits one minute for a secondary rate limit without retry-after, and gives up when the next wait is too long', async () => {
    const { gh, client, sleeps } = harness();
    gh.on('GET', '/search/issues', { status: 403, body: { message: 'You have exceeded a secondary rate limit. Please wait a few minutes' } });
    const error = await client.get('/search/issues').catch((e: unknown) => e);
    expect(sleeps).toEqual([60_000]);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).kind).toBe('secondary');
    expect((error as RateLimitError).retryAfterMs).toBe(120_000);
  });

  it('waits for the primary reset when the quota is exhausted', async () => {
    const { gh, client, clock, sleeps } = harness();
    const reset = Math.floor(clock.now / 1000) + 30;
    gh.on('GET', '/user',
      { status: 403, body: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } },
      { status: 200, body: {} });
    await client.get('/user');
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(30_000);
  });

  it('holds the next request when a successful response reports zero quota left', async () => {
    const { gh, client, clock, sleeps } = harness();
    const reset = Math.floor(clock.now / 1000) + 10;
    gh.on('GET', '/a', { status: 200, body: {}, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } });
    gh.on('GET', '/b', { status: 200, body: {} });
    await client.get('/a');
    await client.get('/b');
    expect(sleeps).toEqual([11_000]);
  });

  it('refuses to wait past maxRateLimitWaitMs', async () => {
    const { gh, client, clock, sleeps } = harness({ maxRateLimitWaitMs: 5_000 });
    const reset = Math.floor(clock.now / 1000) + 3600;
    gh.on('GET', '/user', { status: 429, body: {}, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } });
    await expect(client.get('/user')).rejects.toBeInstanceOf(RateLimitError);
    expect(sleeps).toEqual([]);
    // The client now knows the quota is gone and does not send at all.
    await expect(client.get('/user')).rejects.toBeInstanceOf(RateLimitError);
    expect(gh.requests).toHaveLength(1);
  });

  it('never resends a request marked retry: false', async () => {
    const { gh, client, sleeps } = harness();
    gh.on('PUT', '/repos/acme/widgets/pulls/1/merge', { status: 403, body: { message: 'secondary rate limit' }, headers: { 'retry-after': '1' } });
    await expect(client.put('/repos/acme/widgets/pulls/1/merge', {}, { retry: false })).rejects.toBeInstanceOf(RateLimitError);
    expect(gh.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });
});

describe('retries and errors', () => {
  it('retries a GET on 5xx and on transport failure', async () => {
    const { gh, client, sleeps } = harness();
    gh.on('GET', '/x', { status: 502, body: { message: 'Bad gateway' } }, new TypeError('socket hang up'), { status: 200, body: { ok: 1 } });
    const res = await client.get<{ ok: number }>('/x');
    expect(res.data.ok).toBe(1);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('does not retry a write that failed with 5xx or in transport', async () => {
    const { gh, client } = harness();
    gh.on('POST', '/x', { status: 502, body: { message: 'Bad gateway' } });
    gh.on('PATCH', '/y', new TypeError('socket hang up'));
    await expect(client.post('/x', {})).rejects.toMatchObject({ status: 502 });
    await expect(client.patch('/y', {})).rejects.toBeInstanceOf(GitHubTransportError);
    expect(gh.requests).toHaveLength(2);
  });

  it('puts the method, path and GitHub message in errors, never the token', async () => {
    const { gh, client } = harness();
    gh.on('GET', '/repos/acme/widgets/pulls/9', { status: 404, body: { message: 'Not Found' } });
    const error = (await client.get('/repos/acme/widgets/pulls/9').catch((e: unknown) => e)) as GitHubApiError;
    expect(error.message).toBe('GitHub GET /repos/acme/widgets/pulls/9 failed with 404: Not Found');
    expect(error.message).not.toContain(TOKEN);
  });
});

describe('request budget', () => {
  it('stops sending once the tick budget is spent and resets on beginTick', async () => {
    const { gh, client } = harness({ requestBudget: 2 });
    gh.on('GET', '/x', { status: 200, body: {} });
    await client.get('/x', { cache: false });
    await client.get('/x', { cache: false });
    expect(client.remainingBudget).toBe(0);
    await expect(client.get('/x', { cache: false })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(gh.requests).toHaveLength(2);
    client.beginTick(3);
    expect(client.remainingBudget).toBe(3);
    await client.get('/x', { cache: false });
    expect(gh.requests).toHaveLength(3);
  });
});

describe('GraphQL and pagination', () => {
  it('returns data and throws on errors', async () => {
    const { gh, client } = harness();
    gh.on('POST', '/graphql',
      { status: 200, body: { data: { viewer: { login: 'queue-bot' } } } },
      { status: 200, body: { data: null, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve' }] } });
    expect(await client.graphql<{ viewer: { login: string } }>('query { viewer { login } }')).toEqual({ viewer: { login: 'queue-bot' } });
    expect(gh.requests[0].body).toEqual({ query: 'query { viewer { login } }', variables: {} });
    await expect(client.graphql('query { nope }')).rejects.toBeInstanceOf(GitHubGraphQLError);
  });

  it('follows Link rel="next"', async () => {
    const { gh, client } = harness();
    gh.on('GET', '/repos/acme/widgets/pulls/3/commits',
      { status: 200, body: [1, 2], headers: { link: '<https://api.github.com/repos/acme/widgets/pulls/3/commits?per_page=100&page=2>; rel="next"' } },
      { status: 200, body: [3] });
    expect(await client.paginate<number>('/repos/acme/widgets/pulls/3/commits')).toEqual([1, 2, 3]);
    expect(gh.requests.map((r) => new URL(r.url).search)).toEqual(['?per_page=100', '?per_page=100&page=2']);
  });
});
