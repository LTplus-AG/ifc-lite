/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The header budget must not cut a body short. In a federation the data model
// of one slot arrived in 0.5 s, then waited behind another slot's 30 s
// main-thread finalize; the per-request 30 s timer fired mid-read and the slot
// failed as "could not be loaded from the server".

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IfcServerClient } from './client.js';
import { IfcServerError } from './server-error.js';

// The header budgets of `pollCachedData` and `getMetadata`, as the client documents them.
const HEADER_TIMEOUT_MS = 30_000;
const METADATA_HEADER_TIMEOUT_MS = 30_000;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

const client = (timeout?: number) => new IfcServerClient({ baseUrl: 'https://example.invalid', timeout });

/** Settles after `ms`, or rejects with `signal`'s reason when it aborts first. */
const afterUnlessAborted = <T>(ms: number, signal: AbortSignal, value: () => T) => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => resolve(value()), ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

/** A `status` response whose body (`arrayBuffer`, `json` and `text`) takes `bodyMs` to read. */
function slowBody(bodyMs: number, status = 200) {
  return vi.fn(async (_url: string, init: RequestInit) => {
    const response = new Response(null, { status });
    const signal = init.signal!;
    vi.spyOn(response, 'arrayBuffer').mockImplementation(() => afterUnlessAborted(bodyMs, signal, () => new ArrayBuffer(8)));
    vi.spyOn(response, 'json').mockImplementation(() => afterUnlessAborted(bodyMs, signal, () => ({ entity_count: 3 })));
    vi.spyOn(response, 'text').mockImplementation(() => afterUnlessAborted(bodyMs, signal, () => '{"error":"busy","code":"BUSY"}'));
    return response;
  });
}

/** A request whose headers never arrive; it rejects when its signal aborts. */
const stalledHeaders = (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
});

it('reads a ready body that takes longer than the header budget', async () => {
  const fetcher = slowBody(HEADER_TIMEOUT_MS + 15_000);
  vi.stubGlobal('fetch', fetcher);
  const pending = client().fetchDataModel('key');
  await vi.advanceTimersByTimeAsync(HEADER_TIMEOUT_MS + 15_000);
  expect((await pending)?.byteLength).toBe(8);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('still ends a body that outlasts the client timeout, without a retry', async () => {
  const fetcher = slowBody(10 * 60_000);
  vi.stubGlobal('fetch', fetcher);
  const settled = expect(client(60_000).fetchDataModel('key')).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(60_000);
  await settled;
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each(['fetchDataModel', 'getMetadata'] as const)('%s with a short client timeout still gets at least the old 30 s for a body', async method => {
  const fetcher = slowBody(15_000);
  vi.stubGlobal('fetch', fetcher);
  const c = client(10_000);
  const pending = method === 'fetchDataModel' ? c.fetchDataModel('key') : c.getMetadata(new ArrayBuffer(4));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await pending).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('ends a stalled error body at the client timeout with the status, without a retry', async () => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  const fetcher = slowBody(10 * 60_000, 503);
  vi.stubGlobal('fetch', fetcher);
  const pending = client(60_000).fetchDataModel('key');
  const settled = expect(pending).rejects.toBeInstanceOf(IfcServerError);
  await vi.advanceTimersByTimeAsync(60_000);
  await settled;
  await expect(pending).rejects.toMatchObject({ status: 503 });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('gives the caller its own reason when it leaves during an error body', async () => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  const fetcher = slowBody(10 * 60_000, 503);
  vi.stubGlobal('fetch', fetcher);
  const controller = new AbortController();
  const settled = expect(client().fetchDataModel('key', { signal: controller.signal })).rejects.toThrow('caller-left');
  await vi.advanceTimersByTimeAsync(1_000);
  controller.abort(new Error('caller-left'));
  await settled;
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('gives the caller its own reason when it leaves during the body', async () => {
  const fetcher = slowBody(10 * 60_000);
  vi.stubGlobal('fetch', fetcher);
  const controller = new AbortController();
  const pending = client().fetchDataModel('key', { signal: controller.signal });
  const settled = expect(pending).rejects.toThrow('caller-left');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  controller.abort(new Error('caller-left'));
  await settled;
  await vi.runAllTimersAsync();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

/** A `status` response whose body cancel never settles. */
const neverCancelling = (status: number) => {
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  return { cancel, fetcher: vi.fn(async () => new Response(new ReadableStream({ cancel }), { status })) };
};

it('does not wait on a 404 body cancel that never settles', async () => {
  const { cancel, fetcher } = neverCancelling(404);
  vi.stubGlobal('fetch', fetcher);
  expect(await client().fetchDataModel('key', 3)).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('keeps polling past a 202 body cancel that never settles', async () => {
  const { cancel, fetcher } = neverCancelling(202);
  vi.stubGlobal('fetch', fetcher);
  const pending = client().fetchDataModel('key', 3);
  await vi.runAllTimersAsync();
  expect(await pending).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(cancel).toHaveBeenCalledTimes(3);
});

it('gives the caller its own reason when it leaves while a 202 body cancel is pending', async () => {
  const { fetcher } = neverCancelling(202);
  vi.stubGlobal('fetch', fetcher);
  const controller = new AbortController();
  const settled = expect(client().fetchDataModel('key', { signal: controller.signal })).rejects.toThrow('caller-left');
  await vi.advanceTimersByTimeAsync(0);
  controller.abort(new Error('caller-left'));
  await settled;
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('gives the caller its own reason when the native read rejects with its own AbortError', async () => {
  const controller = new AbortController();
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const response = new Response(null, { status: 200 });
    const signal = init.signal!;
    // A native body read rejects with a fresh AbortError, not with signal.reason.
    vi.spyOn(response, 'arrayBuffer').mockImplementation(() => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }));
    return response;
  });
  vi.stubGlobal('fetch', fetcher);
  const settled = expect(client().fetchDataModel('key', { signal: controller.signal })).rejects.toThrow('caller-left');
  await vi.advanceTimersByTimeAsync(1_000);
  controller.abort(new Error('caller-left'));
  await settled;
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('gives the caller its own reason when a body read settles after it left', async () => {
  const controller = new AbortController();
  const fetcher = vi.fn(async () => {
    const response = new Response(null, { status: 200 });
    // A decode that ignores the abort and still resolves.
    vi.spyOn(response, 'arrayBuffer').mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(new ArrayBuffer(8)), 5_000)));
    return response;
  });
  vi.stubGlobal('fetch', fetcher);
  const settled = expect(client().fetchDataModel('key', { signal: controller.signal })).rejects.toThrow('caller-left');
  await vi.advanceTimersByTimeAsync(1_000);
  controller.abort(new Error('caller-left'));
  await vi.advanceTimersByTimeAsync(5_000);
  await settled;
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('retries a request whose headers do not arrive within the header budget', async () => {
  const fetcher = vi.fn()
    .mockImplementationOnce(stalledHeaders)
    .mockImplementation(async () => new Response(new ArrayBuffer(4), { status: 200 }));
  vi.stubGlobal('fetch', fetcher);
  const pending = client().fetchDataModel('key', 3);
  await vi.advanceTimersByTimeAsync(HEADER_TIMEOUT_MS + 1_000);
  expect((await pending)?.byteLength).toBe(4);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([404, 202])('releases the ignored body of a %s', async status => {
  const cancel = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ cancel }), { status })));
  expect(await client().fetchDataModel('key', 1)).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('getMetadata reads a body that takes longer than its header budget', async () => {
  const fetcher = slowBody(METADATA_HEADER_TIMEOUT_MS + 15_000);
  vi.stubGlobal('fetch', fetcher);
  const pending = client().getMetadata(new ArrayBuffer(4));
  await vi.advanceTimersByTimeAsync(METADATA_HEADER_TIMEOUT_MS + 15_000);
  expect(await pending).toEqual({ entity_count: 3 });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('getMetadata still ends when the server does not answer within its header budget', async () => {
  vi.stubGlobal('fetch', vi.fn(stalledHeaders));
  const settled = expect(client().getMetadata(new ArrayBuffer(4))).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(METADATA_HEADER_TIMEOUT_MS);
  await settled;
});

it('getMetadata ends a body that outlasts the client timeout', async () => {
  vi.stubGlobal('fetch', slowBody(10 * 60_000));
  const settled = expect(client(60_000).getMetadata(new ArrayBuffer(4))).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(60_000);
  await settled;
});
