/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { DatasetError, lcadataSource } from '../src/index.js';
import { syntheticJson } from './helpers.js';

function fakeFetch(status: number, body: unknown) {
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    seen.push({ url: String(input), init });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return { fetch, seen };
}

describe('lcadataSource', () => {
  it('requests the pinned edition with a bearer key and validates the body', async () => {
    const { fetch, seen } = fakeFetch(200, syntheticJson());
    const source = lcadataSource({ version: 'synthetic-test-1', apiKey: 'k', baseUrl: 'https://proxy.test/', fetch });
    const ds = await source.load();
    expect(ds.version).toBe('synthetic-test-1');
    expect(seen[0].url).toBe('https://proxy.test/api/v1/datasets/kbob/synthetic-test-1');
    expect((seen[0].init?.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer k');
  });

  it('refuses an edition other than the one pinned', async () => {
    const source = lcadataSource({ version: '2009-1-2022-v8.02', fetch: fakeFetch(200, syntheticJson()).fetch });
    await expect(source.load()).rejects.toThrow(/asked lcadata.ch for '2009-1-2022-v8.02', got 'synthetic-test-1'/);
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
    // CPU time, least of three, as match.test.ts cpuMs (forks pool): a loaded runner's scheduling delay and a cold first run are not work.
    let least = Infinity;
    for (let i = 0; i < 3; i++) {
      const { fetch, seen } = fakeFetch(200, syntheticJson());
      const start = process.cpuUsage();
      await lcadataSource({ fetch, baseUrl: `https://x${'/'.repeat(40_000)}x/` }).load();
      const { user, system } = process.cpuUsage(start);
      least = Math.min(least, (user + system) / 1000);
      expect(seen[0].url.endsWith('x/api/v1/datasets/kbob/latest')).toBe(true);
    }
    expect(least).toBeLessThan(500);
  });

  it('keeps a same-origin proxy base relative to the root (/code-review on #13361)', async () => {
    const { fetch, seen } = fakeFetch(200, syntheticJson());
    await lcadataSource({ fetch, baseUrl: '/lca-proxy/' }).load();
    expect(seen[0].url).toBe('/lca-proxy/api/v1/datasets/kbob/latest');
  });

  it('sends no Authorization header without a key', async () => {
    const { fetch, seen } = fakeFetch(200, syntheticJson());
    await lcadataSource({ fetch }).load();
    expect(seen[0].url).toBe('https://www.lcadata.ch/api/v1/datasets/kbob/latest');
    expect(seen[0].init?.headers).not.toHaveProperty('Authorization');
  });
});
