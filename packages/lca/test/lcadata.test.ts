/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { DatasetError, kbobEditionLabel, lcadataSource, matchesEdition } from '../src/index.js';
import { BUDGET_MS, cpuMs, syntheticJson } from './helpers.js';

function fakeFetch(status: number, body: unknown) {
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    seen.push({ url: String(input), init });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return { fetch, seen };
}

/** The synthetic fixture as lcadata.ch serves it: under a KBOB edition key. */
function served(version = '2009-1-2022-v9.0'): Record<string, unknown> {
  return { ...syntheticJson(), version };
}

describe('lcadataSource', () => {
  it('puts the dataset path before a base URL\'s query or fragment (#13714)', async () => {
    for (const [baseUrl, expected] of [
      ['https://proxy.example/kbob?key=K', 'https://proxy.example/kbob/api/kbob/datasets/9.0?key=K'],
      ['https://proxy.example/kbob/?key=K#f', 'https://proxy.example/kbob/api/kbob/datasets/9.0?key=K#f'],
      ['/lca-proxy?key=K', '/lca-proxy/api/kbob/datasets/9.0?key=K'],
    ]) {
      const { fetch, seen } = fakeFetch(200, served());
      await lcadataSource({ baseUrl, version: '9.0', fetch }).load();
      expect(seen[0].url, baseUrl).toBe(expected);
    }
    // Errors still name the URL without its query.
    const missing = await lcadataSource({ baseUrl: 'https://proxy.example/kbob?key=q-secret', fetch: fakeFetch(404, {}).fetch })
      .load()
      .catch((err: Error) => err);
    expect((missing as Error).message).toContain('https://proxy.example/kbob/api/kbob/datasets/current');
    expect((missing as Error).message).not.toMatch(/secret/);
  });

  it('accepts only a KBOB edition key as the served version, even for current (#13728)', async () => {
    for (const version of ['q-secret', '9.0', 'current', '2009-1-2022-v9.0 q-secret']) {
      const error = await lcadataSource({ fetch: fakeFetch(200, served(version)).fetch }).load().catch((err: Error) => err);
      expect(error, version).toBeInstanceOf(DatasetError);
      expect((error as Error).message, version).toMatch(/got another edition/);
      expect((error as Error).message, version).not.toMatch(/secret/);
    }
    await expect(lcadataSource({ fetch: fakeFetch(200, served('2030-1-2030-v10.0')).fetch }).load()).resolves.toMatchObject({
      version: '2030-1-2030-v10.0',
    });
  });

  it('requests the pinned edition with a bearer key and validates the body', async () => {
    const { fetch, seen } = fakeFetch(200, served('2009-1-2022-v1.0'));
    const source = lcadataSource({ version: '1.0', apiKey: 'k', baseUrl: 'https://proxy.test/', fetch });
    const ds = await source.load();
    expect(ds.version).toBe('2009-1-2022-v1.0');
    expect(seen[0].url).toBe('https://proxy.test/api/kbob/datasets/1.0');
    expect((seen[0].init?.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer k');
  });

  it('asks for an edition by its full key or KBOB label and accepts the document under its full key', async () => {
    const body = { ...syntheticJson(), version: '2009-1-2022-v9.0' };
    for (const version of ['2009-1-2022-v9.0', '9.0']) {
      const { fetch, seen } = fakeFetch(200, body);
      const ds = await lcadataSource({ version, fetch }).load();
      expect(seen[0].url).toBe(`https://www.lcadata.ch/api/kbob/datasets/${version}`);
      expect(ds.version).toBe('2009-1-2022-v9.0');
    }
    // `latest` is the old name for `current`.
    const { fetch, seen } = fakeFetch(200, body);
    await lcadataSource({ version: 'latest', fetch }).load();
    expect(seen[0].url).toBe('https://www.lcadata.ch/api/kbob/datasets/current');
    expect([kbobEditionLabel('2009-1-2022-v8.02'), kbobEditionLabel('8.02'), kbobEditionLabel('CURRENT')]).toEqual(['8.02', '8.02', 'current']);
    // A full key pins the whole key, not just its label.
    const other = fakeFetch(200, { ...syntheticJson(), version: '2030-1-2030-v9.0' }).fetch;
    await expect(lcadataSource({ version: '2009-1-2022-v9.0', fetch: other }).load()).rejects.toThrow(/asked lcadata.ch for '2009-1-2022-v9.0'/);
    await expect(lcadataSource({ version: '9.0', fetch: other }).load()).resolves.toMatchObject({ version: '2030-1-2030-v9.0' });
  });

  it('refuses an edition that is not current, a KBOB label or a full key, before any request', async () => {
    for (const version of ['nonsense-v9.0', '../9.0', '9.0/x', '2009-1-2022-v']) {
      expect(() => lcadataSource({ version }), version).toThrow(/is not a KBOB edition/);
    }
    expect(matchesEdition('2009-1-2022-v9.0', '2030-1-2030-v9.0')).toBe(false);
    expect(matchesEdition('9.0', '2030-1-2030-v9.0')).toBe(true);
    expect(matchesEdition('current', '2030-1-2030-v10.0')).toBe(true);
    // `current` takes only a full key: callers print the edition (#13728).
    expect(matchesEdition('current', 'anything')).toBe(false);
    expect(matchesEdition('current', '9.0')).toBe(false);
  });

  it('refuses a base URL that URL parsing would rewrite, before any check or request (#13621)', () => {
    for (const baseUrl of [' http://remote.invalid/', 'http://remote.invalid/ ', '/\t/evil.example', 'https://mirror.example/a\nb', '\u0000/x']) {
      expect(() => lcadataSource({ baseUrl }), JSON.stringify(baseUrl)).toThrow(/spaces or control characters/);
    }
  });

  it('requires https, allowing plain http only on this machine', async () => {
    const { fetch } = fakeFetch(200, served());
    expect(() => lcadataSource({ baseUrl: 'http://mirror.example' })).toThrow(/must be https/);
    for (const baseUrl of ['http://localhost:8080', 'http://127.0.0.1:9', 'https://mirror.example']) {
      await expect(lcadataSource({ baseUrl, fetch }).load(), baseUrl).resolves.toBeDefined();
    }
  });

  it('follows no redirect, so no request reaches another host, and refuses a protocol-relative base', async () => {
    const { fetch, seen } = fakeFetch(200, served());
    await lcadataSource({ fetch }).load();
    expect(seen[0].init?.redirect).toBe('error');
    for (const baseUrl of ['//mirror.example', '/\\mirror.example', '\\\\mirror.example']) {
      expect(() => lcadataSource({ baseUrl }), baseUrl).toThrow(/https:\/\/ or a path/);
    }
  });

  it('rejects an aborted load with the caller\'s own reason (#13621)', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled by the user');
    controller.abort(reason);
    const fetch: typeof globalThis.fetch = (_url, init) => Promise.reject(init?.signal?.reason);
    await expect(lcadataSource({ fetch }).load(controller.signal)).rejects.toBe(reason);
  });

  it('redacts an error that races an abort, and a non-Error rejection (#13621)', async () => {
    const baseUrl = 'https://mirror.example/base?token=q-secret#f-secret';
    const controller = new AbortController();
    const reason = new Error('cancelled');
    controller.abort(reason);
    // The racing error quotes the URL; the caller gets its own reason instead.
    const racing: typeof fetch = (url) => Promise.reject(new TypeError(`bad request to ${String(url)}`));
    await expect(lcadataSource({ baseUrl, fetch: racing }).load(controller.signal)).rejects.toBe(reason);
    // A timeout keeps its name, but not a secret its message quotes.
    const timeout: typeof fetch = (url) => Promise.reject(Object.assign(new Error(`timed out on ${String(url)}`), { name: 'TimeoutError' }));
    const timedOut = await lcadataSource({ baseUrl, fetch: timeout }).load().catch((err: Error) => err);
    expect((timedOut as Error).name).toBe('TimeoutError');
    expect((timedOut as Error).message).not.toMatch(/secret/);
    const quietCause: typeof fetch = (url) =>
      Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError', cause: new TypeError(`on ${String(url)}`) }));
    const aborted = await lcadataSource({ baseUrl, fetch: quietCause }).load().catch((err: Error) => err);
    expect((aborted as Error).name).toBe('AbortError');
    expect(String((aborted as Error).cause ?? '')).not.toMatch(/secret/);
    const unprintable: typeof fetch = () => Promise.reject(Object.create(null));
    await expect(lcadataSource({ fetch: unprintable }).load()).rejects.toBeInstanceOf(DatasetError);
    const thrown: typeof fetch = (url) => Promise.reject(`refused ${String(url)}`);
    const plain = await lcadataSource({ baseUrl, fetch: thrown }).load().catch((err: Error) => err);
    expect(plain).toBeInstanceOf(DatasetError);
    expect((plain as Error).message).not.toMatch(/secret/);
  });

  it('refuses an apiKey with control characters, and never quotes the key (#13621)', () => {
    expect(() => lcadataSource({ apiKey: 'key-secret\nX-Injected: 1' })).toThrow(/control characters/);
    const refused = (() => {
      try {
        lcadataSource({ apiKey: 'key-secret\r' });
      } catch (err) {
        return err as Error;
      }
    })();
    expect(refused?.message).toMatch(/control characters/);
    expect(refused?.message).not.toMatch(/secret/);
  });

  it('keeps a base query out of a fetch error that quotes the path and query alone (#13785)', async () => {
    const quotes: typeof fetch = (url) => {
      const { pathname, search } = new URL(String(url), 'https://local.invalid');
      return Promise.reject(new TypeError(`fetch failed for ${pathname}${search}`, { cause: new Error(`bad request ${pathname}${search}`) }));
    };
    const error = await lcadataSource({ baseUrl: '/proxy?key=probe-secret#f', fetch: quotes }).load().catch((err: Error) => err);
    expect(error).toBeInstanceOf(DatasetError);
    expect((error as Error).message).toContain('could not reach /proxy/api/kbob/datasets/current');
    expect((error as Error).message).not.toMatch(/secret/);
    // Characters a URL scrub stops at, an encoded form, and text that is not a URL, which stays as is.
    for (const baseUrl of ['/proxy?key=ab(cd)secret', "/proxy?key=a'b<secret>", '/proxy?key=a%20secret', '/proxy#k=f-secret']) {
      const err = await lcadataSource({ baseUrl, fetch: quotes }).load().catch((e: Error) => e);
      expect((err as Error).message, baseUrl).not.toMatch(/secret/);
    }
    // Another path's query, such as a redirect target, which no tail of this request matches.
    const other: typeof fetch = () => Promise.reject(new TypeError('redirected to /login?next=/x&sid=sid-secret'));
    const redirected = await lcadataSource({ baseUrl: '/proxy?key=x', fetch: other }).load().catch((e: Error) => e);
    expect((redirected as Error).message).toContain('redirected to /login');
    expect((redirected as Error).message).not.toMatch(/secret/);
    const plain: typeof fetch = () => Promise.reject(new TypeError('socket error #104 ECONNRESET'));
    const kept = await lcadataSource({ baseUrl: '/proxy?key=x', fetch: plain }).load().catch((e: Error) => e);
    expect((kept as Error).message).toContain('socket error #104 ECONNRESET');
    // An absolute base, quoted as fetch normalizes it, so no exact match finds it.
    const href: typeof fetch = (url) => Promise.reject(new TypeError(`fetch failed for ${new URL(String(url)).href}`));
    for (const baseUrl of ["https://h.example/p?key=a'b(c)secret", 'https://h.example/p?token=KEY&sig=sig-secret']) {
      const err = await lcadataSource({ baseUrl, apiKey: 'KEY', fetch: href }).load().catch((e: Error) => e);
      expect((err as Error).message, baseUrl).toContain('https://h.example/p/api/kbob/datasets/current');
      expect((err as Error).message, baseUrl).not.toMatch(/secret|KEY/);
    }
  });

  it('keeps an apiKey with # or ? whole out of fetch errors (#13785)', async () => {
    // After a slash, so the path-query scrub would cut it short if it ran first.
    const apiKey = 'k/abc#def?ghi-secret';
    const echoes: typeof fetch = (_url, init) =>
      Promise.reject(new TypeError(`invalid header ${new Headers(init?.headers).get('Authorization') ?? ''}`));
    const error = await lcadataSource({ apiKey, fetch: echoes }).load().catch((err: Error) => err);
    expect((error as Error).message).toContain('<apiKey>');
    expect((error as Error).message).not.toMatch(/abc|secret/);
  });

  it('keeps the apiKey out of fetch errors and server diagnostics (#13621)', async () => {
    const apiKey = 'key-secret';
    const echoes: typeof fetch = (_url, init) =>
      Promise.reject(new TypeError(`invalid header ${new Headers(init?.headers).get('Authorization') ?? ''}`));
    const echoed = await lcadataSource({ apiKey, fetch: echoes }).load().catch((err: Error) => err);
    expect((echoed as Error).message).toMatch(/could not reach/);
    expect((echoed as Error).message).not.toMatch(/secret/);
    const answer = (body: string): typeof fetch => () => Promise.resolve(new Response(body, { status: 200 }));
    const bodies = { notJson: `not json ${apiKey}`, badSchema: JSON.stringify({ schema: `echo ${apiKey}` }), version: JSON.stringify({ ...syntheticJson(), version: apiKey }) };
    for (const [label, body] of Object.entries(bodies)) {
      const error = await lcadataSource({ apiKey, version: '9.0', fetch: answer(body) }).load().catch((err: Error) => err);
      expect(error, label).toBeInstanceOf(DatasetError);
      expect((error as Error).message, label).not.toMatch(/secret/);
    }
    // A server that echoes the request quotes the query's bare value, which no URL scrub can find:
    // no error quotes anything the server sent (#13621, Astra on a30ffdaab7).
    const baseUrl = 'https://mirror.example/base?token=q-secret';
    const material = (syntheticJson().materials as unknown[])[0];
    const serverEchoes = {
      notJson: 'q-secret',
      schema: JSON.stringify({ ...syntheticJson(), schema: 'q-secret' }),
      unit: JSON.stringify({ ...syntheticJson(), materials: [{ ...(material as object), unit: 'q-secret' }] }),
      duplicate: JSON.stringify({ ...syntheticJson(), materials: [{ ...(material as object), code: 'q-secret' }, { ...(material as object), code: 'q-secret' }] }),
      version: JSON.stringify({ ...syntheticJson(), version: 'q-secret' }),
    };
    for (const [label, body] of Object.entries(serverEchoes)) {
      const error = await lcadataSource({ baseUrl, version: '9.0', fetch: answer(body) }).load().catch((err: Error) => err);
      expect(error, label).toBeInstanceOf(DatasetError);
      expect((error as Error).message, label).not.toMatch(/secret/);
    }
    // Not JSON: nothing of the body is quoted, whatever the server echoed.
    const htmlEcho = await lcadataSource({ fetch: answer('<html>session=echoed-cookie</html>') }).load().catch((err: Error) => err);
    expect((htmlEcho as Error).message).toMatch(/not JSON/);
    expect((htmlEcho as Error).message).not.toMatch(/echoed-cookie/);
  });

  it('keeps user, password and query out of error messages (#13621)', async () => {
    const baseUrl = 'https://mirror.example/base?token=q-secret';
    const error = await lcadataSource({ baseUrl, fetch: fakeFetch(404, {}).fetch }).load().catch((err: Error) => err);
    expect((error as Error).message).toContain('https://mirror.example/base');
    expect((error as Error).message).not.toMatch(/secret/);
    expect(() => lcadataSource({ baseUrl: 'https://' })).toThrow(DatasetError);
    // A user or password is refused outright, in every spelling URL parsing accepts, and never echoed.
    for (const base of ['https://u:pw-secret@mirror.example', 'https://u:p@ss-secret@mirror.example', 'http:u:pw-secret@127.0.0.1:9', 'https:/\\u:pw-secret@mirror.example']) {
      expect(() => lcadataSource({ baseUrl: base }), base).toThrow(/must not carry a user or password/);
      expect(() => lcadataSource({ baseUrl: base }), base).not.toThrow(/secret/);
    }
  });

  it('says an edition is missing on 404, with the status, apart from other HTTP errors', async () => {
    const missing = lcadataSource({ version: '7.0', fetch: fakeFetch(404, { error: 'not found' }).fetch }).load();
    await expect(missing).rejects.toThrow(/has no KBOB edition '7.0'/);
    await expect(missing).rejects.toMatchObject({ status: 404 });
    await expect(lcadataSource({ fetch: fakeFetch(503, {}).fetch }).load()).rejects.toMatchObject({ status: 503 });
  });

  it('refuses a body past the size cap, declared or streamed, without reading it whole', async () => {
    const declared: typeof fetch = () =>
      Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Length': String(64 * 1024 * 1024) } }));
    await expect(lcadataSource({ fetch: declared }).load()).rejects.toThrow(/more than \d+ bytes/);
    let pulled = 0;
    // 17 MiB, then the end: past the cap, yet finite, so a missing check fails instead of hanging.
    const oversized = new ReadableStream<Uint8Array>({
      pull: (c) => {
        if (pulled++ === 17) c.close();
        else c.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const streamed: typeof fetch = () => Promise.resolve(new Response(oversized, { status: 200 }));
    await expect(lcadataSource({ fetch: streamed }).load()).rejects.toThrow(/more than \d+ bytes/);
    expect(pulled).toBeLessThan(20);
  });

  it('refuses an edition other than the one pinned', async () => {
    const source = lcadataSource({ version: '2009-1-2022-v8.02', fetch: fakeFetch(200, served()).fetch });
    await expect(source.load()).rejects.toThrow(/asked lcadata.ch for '2009-1-2022-v8.02', got another edition/);
  });

  it('surfaces HTTP errors and invalid bodies as DatasetError', async () => {
    await expect(lcadataSource({ fetch: fakeFetch(403, { error: 'Invalid API key' }).fetch }).load()).rejects.toThrow(/answered 403/);
    await expect(lcadataSource({ fetch: fakeFetch(200, { schema: 'other' }).fetch }).load()).rejects.toBeInstanceOf(DatasetError);
    const html: typeof fetch = () => Promise.resolve(new Response('<html>proxy error</html>', { status: 200 }));
    await expect(lcadataSource({ fetch: html }).load()).rejects.toThrow(/not JSON/);
    await expect(lcadataSource({ fetch: html }).load()).rejects.toBeInstanceOf(DatasetError);
  });

  it('reports the HTTP status even when the body cannot be cancelled (#13361 review)', async () => {
    const denied = (tamper: (body: ReadableStream<Uint8Array>) => void): typeof fetch => () => {
      const response = new Response('denied', { status: 403 });
      if (!response.body) throw new Error('test needs a body');
      tamper(response.body);
      return Promise.resolve(response);
    };
    // A locked stream rejects cancel(); a polyfill's cancel may throw synchronously.
    await expect(lcadataSource({ fetch: denied((body) => body.getReader()) }).load()).rejects.toThrow(/answered 403/);
    let cancelled = false;
    const throwing = denied((body) => {
      body.cancel = () => {
        cancelled = true;
        throw new Error('sync cancel');
      };
    });
    await expect(lcadataSource({ fetch: throwing }).load()).rejects.toThrow(/answered 403/);
    expect(cancelled).toBe(true);
  });

  it('keeps an abort during the body download as the abort, not bad data', async () => {
    const aborted = new DOMException('The operation was aborted.', 'AbortError');
    const body = new ReadableStream({ start: (c) => c.error(aborted) });
    const dropped: typeof fetch = () => Promise.resolve(new Response(body, { status: 200 }));
    await expect(lcadataSource({ fetch: dropped }).load()).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('builds the URL from a long base in linear time (Astra round 2 on #13361)', async () => {
    const ms = await cpuMs(async () => {
      const { fetch, seen } = fakeFetch(200, served());
      await lcadataSource({ fetch, baseUrl: `https://x${'/'.repeat(40_000)}x/` }).load();
      expect(seen[0].url.endsWith('x/api/kbob/datasets/current')).toBe(true);
    });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it('keeps a same-origin proxy base relative to the root (/code-review on #13361)', async () => {
    const { fetch, seen } = fakeFetch(200, served());
    await lcadataSource({ fetch, baseUrl: '/lca-proxy/' }).load();
    expect(seen[0].url).toBe('/lca-proxy/api/kbob/datasets/current');
  });

  it('sends no Authorization header without a key', async () => {
    const { fetch, seen } = fakeFetch(200, served());
    await lcadataSource({ fetch }).load();
    expect(seen[0].url).toBe('https://www.lcadata.ch/api/kbob/datasets/current');
    expect(seen[0].init?.headers).not.toHaveProperty('Authorization');
  });
});
