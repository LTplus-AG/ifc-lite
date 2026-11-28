/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The header budget must not cut a ready body short. In a federation the data
// model of one slot arrived in 0.5 s, then waited behind another slot's 30 s
// main-thread finalize; the per-request 30 s timer fired mid-read and the slot
// failed as "could not be loaded from the server".

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IfcServerClient } from './client.js';
import { HEADER_TIMEOUT_MS } from './poll-cached-data.js';

beforeEach(() => {
  vi.useFakeTimers();
  // Native AbortSignal.timeout ignores fake timers; drive it from them so a header-clock read would fire here.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

/** A 200 whose body takes `bodyMs` to read, or rejects with the request signal's reason when it aborts first. */
function slowBody(bodyMs: number) {
  return vi.fn(async (_url: string, init: RequestInit) => {
    const response = new Response(null, { status: 200 });
    const signal = init.signal!;
    vi.spyOn(response, 'arrayBuffer').mockImplementation(() => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(new ArrayBuffer(8)), bodyMs);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    }));
    return response;
  });
}

it('reads a ready body that takes longer than the header budget', async () => {
  const fetcher = slowBody(HEADER_TIMEOUT_MS + 15_000);
  vi.stubGlobal('fetch', fetcher);
  const pending = new IfcServerClient({ baseUrl: 'https://example.invalid' }).fetchDataModel('key');
  await vi.advanceTimersByTimeAsync(HEADER_TIMEOUT_MS + 15_000);
  expect((await pending)?.byteLength).toBe(8);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('still ends a body that outlasts the client timeout, without a retry', async () => {
  const fetcher = slowBody(10 * 60_000);
  vi.stubGlobal('fetch', fetcher);
  const pending = new IfcServerClient({ baseUrl: 'https://example.invalid', timeout: 60_000 }).fetchDataModel('key');
  const settled = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(60_000);
  await settled;
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('retries a request whose headers do not arrive within the header budget', async () => {
  let calls = 0;
  const fetcher = vi.fn((_url: string, init: RequestInit) => {
    calls++;
    if (calls === 1) {
      return new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    }
    return Promise.resolve(new Response(new ArrayBuffer(4), { status: 200 }));
  });
  vi.stubGlobal('fetch', fetcher);
  const pending = new IfcServerClient({ baseUrl: 'https://example.invalid' }).fetchDataModel('key', 3);
  await vi.advanceTimersByTimeAsync(HEADER_TIMEOUT_MS + 1_000);
  expect((await pending)?.byteLength).toBe(4);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
