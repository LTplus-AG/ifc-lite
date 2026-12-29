/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { HttpClient } from '../src/http.js';

const URL_A = 'https://api.test/a';

/** A browser's `fetch` throws this for any receiver but the global object or none; Node's does not. */
function browserFetch(this: unknown): Promise<Response> {
  if (this !== undefined && this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
  return Promise.resolve(new Response('ok'));
}

describe('HttpClient calls fetch without a receiver', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reads through the global fetch when none is passed', async () => {
    vi.stubGlobal('fetch', browserFetch);
    expect((await new HttpClient({ maxRetries: 0 }).get(URL_A)).status).toBe(200);
  });

  it('reads through a browser fetch passed as an option', async () => {
    expect((await new HttpClient({ fetch: browserFetch, maxRetries: 0 }).get(URL_A)).status).toBe(200);
  });
});
