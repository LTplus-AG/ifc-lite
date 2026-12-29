/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { BudgetedFetcher } from './fetcher.js';

const URL_A = 'https://example.org/a.bin';

/** A browser's `fetch` throws this for any receiver but the global object or none; Node's does not. */
function browserFetch(this: unknown): Promise<Response> {
  if (this !== undefined && this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
  return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
}

describe('BudgetedFetcher calls fetch without a receiver', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reads through the global fetch when none is passed', async () => {
    vi.stubGlobal('fetch', browserFetch);
    expect([...await new BudgetedFetcher({}).get(URL_A)]).toEqual([1, 2, 3]);
  });

  it('reads through a browser fetch passed as an option', async () => {
    expect([...await new BudgetedFetcher({ fetch: browserFetch }).get(URL_A)]).toEqual([1, 2, 3]);
  });
});
