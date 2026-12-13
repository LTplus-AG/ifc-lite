/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { DatasetError, lcadataSource } from '../src/index.js';
import { syntheticJson } from './helpers.js';

function fakeFetch(status: number, body: unknown, seen: Array<{ url: string; init?: RequestInit }>): typeof fetch {
  return (input, init) => {
    seen.push({ url: String(input), init });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
}

describe('lcadataSource', () => {
  it('requests the pinned edition with a bearer key and validates the body', async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const source = lcadataSource({ version: 'synthetic-test-1', apiKey: 'k', baseUrl: 'https://proxy.test/', fetch: fakeFetch(200, syntheticJson(), seen) });
    const ds = await source.load();
    expect(ds.version).toBe('synthetic-test-1');
    expect(seen[0].url).toBe('https://proxy.test/api/v1/datasets/kbob/synthetic-test-1');
    expect((seen[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer k');
  });

  it('refuses an edition other than the one pinned', async () => {
    const source = lcadataSource({ version: '2009-1-2022-v8.02', fetch: fakeFetch(200, syntheticJson(), []) });
    await expect(source.load()).rejects.toThrow(/asked lcadata.ch for '2009-1-2022-v8.02', got 'synthetic-test-1'/);
  });

  it('surfaces HTTP errors and invalid bodies as DatasetError', async () => {
    await expect(lcadataSource({ fetch: fakeFetch(403, { error: 'Invalid API key' }, []) }).load()).rejects.toThrow(/answered 403/);
    await expect(lcadataSource({ fetch: fakeFetch(200, { schema: 'other' }, []) }).load()).rejects.toBeInstanceOf(DatasetError);
  });

  it('sends no Authorization header without a key', async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    await lcadataSource({ fetch: fakeFetch(200, syntheticJson(), seen) }).load();
    expect(seen[0].url).toBe('https://www.lcadata.ch/api/v1/datasets/kbob/latest');
    expect(seen[0].init?.headers).not.toHaveProperty('Authorization');
  });
});
